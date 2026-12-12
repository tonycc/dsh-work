/**
 * MCP 员工个人授权方案 UA-S2a、S2b：员工 OAuth 的数据、运行时与授权流程。假授权服务器轮换刷新令牌，重复使用旧的即撤销整个授权，
 * 与真实提供方相同；MCP 服务只认它签发且仍有效的访问令牌。登记（S2c）的接口尚未实现，直接写表构造；UA-S2a 的用例也直接写入授权。
 */
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, test } from 'node:test'

import { loadIdentityConfiguration } from '../../modules/identity/config.ts'
import { LocalAuthService } from '../../modules/identity/local-auth-service.ts'
import type { McpConnectionSnapshot, RuntimeManifest } from '../../modules/runtime/runtime-types.ts'
import { PostgresMcpOAuthAuthorizationService, mcpOAuthCallbackUrl } from '../../modules/tool/mcp-oauth-authorization-service.ts'
import { PostgresMcpOAuthService, type McpOAuthFailure } from '../../modules/tool/mcp-oauth-service.ts'
import { PostgresMcpUserConnectionService } from '../../modules/tool/mcp-user-connection-service.ts'
import { PostgresEncryptedCredentialStore } from '../../modules/tool/postgres-encrypted-credential-store.ts'
import { PostgresMcpConnectorService } from '../../modules/tool/postgres-mcp-connector-service.ts'
import type { DatabaseTransaction } from './database.ts'
import { createThrowawayDatabase, type ThrowawayDatabase } from './test-database.ts'

const tenantId = 'tenant-dsh-work'
const password = 'Initial12345'
const HOUR = 3_600_000
const workbenchOrigin = 'http://localhost:4174'
const callbackUrl = mcpOAuthCallbackUrl(workbenchOrigin)

interface Grant { access: string; refresh: string | null; alive: boolean }

/** 假提供方：`mode` 决定令牌端点的行为，`gate` 存在时请求先等它放行。 */
const provider = {
  grants: [] as Grant[],
  mode: 'ok' as 'ok' | 'invalid_client' | 'down',
  revokeStatus: 200,
  gate: undefined as Promise<void> | undefined,
  refreshes: [] as Array<{ token: string; authorization: string | undefined; resource: string | null }>,
  revoked: [] as string[],
  probes: [] as string[],
  insufficient: new Set<string>(),
  /** 授权页签发的授权码及其 PKCE 质询；用一次即失效。 */
  codes: new Map<string, string>(),
  /** 换取得到的令牌权限不足或不被 MCP 服务接受。 */
  issues: 'good' as 'good' | 'insufficient' | 'dead' | 'oversized' | 'unsupported',
  exchanges: [] as URLSearchParams[],
}
/** 员工可用的 Agent 用到的 Connector。 */
const usedConnectors: string[] = []

let throwaway: ThrowawayDatabase
let credentialSecrets: PostgresEncryptedCredentialStore
let oauth: PostgresMcpOAuthService
let service: PostgresMcpConnectorService
let connections: PostgresMcpUserConnectionService
let authorizations: PostgresMcpOAuthAuthorizationService
let auth: LocalAuthService
let adminId = ''
let server: Server
let base = ''
const failures: McpOAuthFailure[] = []
const audits: Array<{ action: string; objectId: string; result: string }> = []
const auditDetails: string[] = []
const audit = { appendAudit: async (_actor: string, action: string, objectId: string, result: string, _trace: string, detail: string) => { audits.push({ action, objectId, result }); auditDetails.push(detail) } }

function issue(withRefresh = true): Grant {
  const id = randomUUID().slice(0, 8)
  const grant = { access: `access-${id}`, refresh: withRefresh ? `refresh-${id}` : null, alive: true }
  provider.grants.push(grant)
  return grant
}

before(async () => {
  throwaway = await createThrowawayDatabase({ namePrefix: 'dsh_work_mcp_oauth', maxConnections: 8 })
  credentialSecrets = new PostgresEncryptedCredentialStore(throwaway.client, { masterKeyBase64: Buffer.alloc(32, 7).toString('base64') })
  oauth = createOAuth()
  service = new PostgresMcpConnectorService(throwaway.client, undefined, audit, credentialSecrets, { timeoutMs: 2_000 }, oauth)
  connections = new PostgresMcpUserConnectionService(throwaway.client, async () => [{ name: '知识助手', connectorIds: usedConnectors }], credentialSecrets, audit, {}, oauth)
  authorizations = new PostgresMcpOAuthAuthorizationService(throwaway.client, connections, { workbenchOrigin, credentialSecrets, oauth, operations: audit })
  auth = new LocalAuthService(loadIdentityConfiguration({
    DSH_WORK_AUTH_MODE: 'local', DSH_WORK_SESSION_SECRET: 'mcp-oauth-integration-secret-32-characters',
    DSH_WORK_WORKBENCH_ORIGINS: 'http://localhost:4174', DSH_WORK_ADMIN_ORIGINS: 'http://localhost:4180',
  }), throwaway.client, null, {
    collectGrantRevocation: async (transaction, userId, actorId) => {
      const grants = await oauth.collectGrants(transaction, { userId })
      return () => void oauth.revokeGrants(grants, actorId)
    },
  })
  adminId = (await auth.bootstrap({ username: 'oauth.admin@example.invalid', name: 'OAuth 管理员', password })).userId

  server = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += String(chunk) })
    request.on('end', () => void (async () => {
      const send = (status: number, value: unknown, headers: Record<string, string> = {}) =>
        response.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(value))
      const form = new URLSearchParams(body)
      if (request.url === '/mcp') {
        const token = request.headers.authorization?.replace(/^Bearer /, '') ?? ''
        provider.probes.push(token)
        if (provider.insufficient.has(token)) return send(403, {}, { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' })
        return send(provider.grants.some(grant => grant.alive && grant.access === token) ? 200 : 401, {})
      }
      if (request.url === '/revoke') {
        provider.revoked.push(form.get('token') ?? '')
        return send(provider.revokeStatus, {})
      }
      if (form.get('grant_type') === 'authorization_code') {
        provider.exchanges.push(form)
        await provider.gate
        if (provider.mode === 'down') return send(503, {})
        if (provider.mode === 'invalid_client') return send(401, { error: 'invalid_client' })
        const code = form.get('code') ?? ''
        const challenge = provider.codes.get(code)
        provider.codes.delete(code)
        const verifier = form.get('code_verifier') ?? ''
        if (!challenge || challenge !== createHash('sha256').update(verifier).digest('base64url')
          || form.get('redirect_uri') !== callbackUrl) return send(400, { error: 'invalid_grant' })
        const granted = issue()
        if (provider.issues === 'insufficient') provider.insufficient.add(granted.access)
        if (provider.issues === 'dead') granted.alive = false
        if (provider.issues === 'oversized') granted.refresh = 'r'.repeat(8193)
        return send(200, { access_token: granted.access, refresh_token: granted.refresh, token_type: provider.issues === 'unsupported' ? 'DPoP' : 'Bearer', expires_in: 3600 })
      }
      const refresh = form.get('refresh_token') ?? ''
      provider.refreshes.push({ token: refresh, authorization: request.headers.authorization, resource: form.get('resource') })
      await provider.gate
      if (provider.mode === 'down') return send(503, {})
      if (provider.mode === 'invalid_client') return send(401, { error: 'invalid_client' })
      const grant = provider.grants.find(item => item.refresh === refresh && item.alive)
      if (!grant) {
        // 重复使用已轮换的刷新令牌：撤销全部令牌。
        for (const item of provider.grants) item.alive = false
        return send(400, { error: 'invalid_grant' })
      }
      grant.alive = false
      const next = issue()
      return send(200, { access_token: next.access, refresh_token: next.refresh, token_type: 'Bearer', expires_in: 3600 })
    })())
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(async () => {
  if (server) {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  await throwaway?.dispose()
})

beforeEach(() => {
  Object.assign(provider, { grants: [], mode: 'ok', revokeStatus: 200, gate: undefined, refreshes: [], revoked: [], probes: [], insufficient: new Set(), codes: new Map(), issues: 'good', exchanges: [] })
  failures.length = 0
  audits.length = 0
  auditDetails.length = 0
})

function createOAuth(refreshWaitMs?: number, secrets = credentialSecrets) {
  return new PostgresMcpOAuthService(throwaway.client, secrets, {
    audit, reportFailure: failure => failures.push(failure), probe: { timeoutMs: 2_000 }, ...(refreshWaitMs ? { refreshWaitMs } : {}),
  })
}

async function createEmployee() {
  return (await auth.createAccount({ username: `oauth.${randomUUID().slice(0, 8)}@example.invalid`, password, name: '员工' }, adminId)).userId
}

async function insertCredential(write: (transaction: Parameters<Parameters<typeof throwaway.client.begin>[1]>[0], id: string) => Promise<void>, actorId: string) {
  const id = `credential-oauth-${randomUUID()}`
  await throwaway.client.begin(async transaction => {
    await transaction`
      insert into credential_refs (id, tenant_id, backend, external_ref, status, last_verified_at, updated_by)
      values (${id}, ${tenantId}, 'postgres-encrypted', ${id}, 'configured', now(), ${actorId})
    `
    await write(transaction, id)
  })
  return id
}

async function seedConnector() {
  const suffix = randomUUID().replace(/-/g, '').slice(0, 8)
  const id = `connector-oauth-${suffix}`
  const secretRef = await insertCredential((transaction, credentialRefId) =>
    credentialSecrets.create(transaction, { tenantId, credentialRefId, bearerToken: 'client-secret', actorId: adminId }), adminId)
  await throwaway.client`
    insert into connectors (id, tenant_id, key, name, connector_type, status, created_by, system, protocol, endpoint, auth_type, scope_description, updated_at)
    values (${id}, ${tenantId}, ${id}, 'Notion', 'mcp', 'healthy', ${adminId}, 'MCP', 'mcp', ${`${base}/mcp`}, 'user_oauth', '按员工本人', now())
  `
  await throwaway.client`
    insert into mcp_connector_profiles (tenant_id, connector_id, server_name, approval_status) values (${tenantId}, ${id}, ${`oauth_${suffix}`}, 'approved')
  `
  await throwaway.client`
    insert into mcp_oauth_clients (
      tenant_id, connector_id, registration, client_id, client_secret_ref_id, token_auth_method, redirect_uri, resource, issuer, network_scope,
      authorization_endpoint, token_endpoint, revocation_endpoint, scopes, created_by, updated_by
    ) values (
      ${tenantId}, ${id}, 'manual', 'client-1', ${secretRef}, 'client_secret_basic', ${callbackUrl}, ${`${base}/mcp`}, ${base}, 'loopback',
      ${`${base}/authorize`}, ${`${base}/token`}, ${`${base}/revoke`}, ${['read']}, ${adminId}, ${adminId}
    )
  `
  const [pin] = await service.resolveConnections({ mode: 'selected', connectorIds: [id] }, { personal: true })
  assert.equal(pin?.auth_type, 'user_oauth')
  usedConnectors.push(id)
  return { id, secretRef, pin: pin! }
}

/** 员工已授权；`expiresInMs` 为空表示提供方没有给有效期。 */
async function authorize(connectorId: string, userId: string, grant: Grant, expiresInMs: number | null) {
  const ref = await insertCredential((transaction, credentialRefId) => credentialSecrets.createOAuthTokens(transaction, {
    tenantId, credentialRefId, tokens: { accessToken: grant.access, refreshToken: grant.refresh }, actorId: userId,
  }), userId)
  await throwaway.client`
    insert into mcp_user_authorizations (tenant_id, connector_id, user_id, status, credential_ref_id, authorized_at, token_expires_at)
    values (${tenantId}, ${connectorId}, ${userId}, 'active', ${ref}, now() - interval '1 day', ${expiresInMs === null ? null : new Date(Date.now() + expiresInMs)})
  `
  return ref
}

async function authorizationOf(connectorId: string, userId: string) {
  const [row] = await throwaway.client<{ status: string; ref: string; authorizedAt: Date; expiresAt: Date | null; claim: string | null }[]>`
    select status, credential_ref_id as ref, authorized_at as "authorizedAt", token_expires_at as "expiresAt", refresh_claim_id as claim
      from mcp_user_authorizations where tenant_id = ${tenantId} and connector_id = ${connectorId} and user_id = ${userId}
  `
  return row
}

async function attemptFor(userId: string, pin: McpConnectionSnapshot): Promise<RuntimeManifest> {
  const suffix = randomUUID().slice(0, 8)
  const [task, run, attempt] = [`task-oa-${suffix}`, `run-oa-${suffix}`, `attempt-oa-${suffix}`]
  await throwaway.client`
    insert into tasks (id, tenant_id, requested_by, source_type, correlation_key, budget_scope_task_id, status)
    values (${task}, ${tenantId}, ${userId}, 'api', ${suffix}, ${task}, 'running')
  `
  await throwaway.client`
    insert into runs (id, tenant_id, task_id, requested_by, idempotency_key, status) values (${run}, ${tenantId}, ${task}, ${userId}, ${suffix}, 'running')
  `
  await throwaway.client`
    insert into run_attempts (id, tenant_id, run_id, attempt_no, runtime_id, manifest, manifest_sha256, model_route_snapshot, status)
    values (${attempt}, ${tenantId}, ${run}, 1, 'runtime-local-01', '{}'::jsonb, ${'a'.repeat(64)}, '{}'::jsonb, 'running')
  `
  return { run_id: run, attempt_id: attempt, user_context: { user_id: userId, tenant_id: tenantId, role_ids: [] }, mcp_connections: [pin] } as unknown as RuntimeManifest
}

/** 启动一次运行：返回加载所用的访问令牌，或跳过原因。 */
async function start(userId: string, pin: McpConnectionSnapshot, target = service) {
  const manifest = await attemptFor(userId, pin)
  const [connection] = await target.resolveRuntimeConnections(manifest)
  if (connection) return connection.headers['Authorization']
  const [skip] = await throwaway.client<{ reason: string }[]>`select reason from mcp_attempt_skips where tenant_id = ${tenantId} and attempt_id = ${manifest.attempt_id}`
  return skip?.reason
}

function hold() {
  let release = () => {}
  provider.gate = new Promise(resolve => { release = resolve })
  return release
}

async function until(condition: () => boolean | Promise<boolean>, message: string) {
  const deadline = Date.now() + 5_000
  while (!await condition()) {
    if (Date.now() > deadline) assert.fail(`等待超时：${message}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

async function setup(expiresInMs: number | null, withRefresh = true) {
  const connector = await seedConnector()
  const userId = await createEmployee()
  const grant = issue(withRefresh)
  const ref = await authorize(connector.id, userId, grant, expiresInMs)
  return { ...connector, userId, grant, ref }
}

test('UA-S2a 有效期充足时直接使用；不足 15 分钟先刷新，写入新凭据、授权时间不变；审计记员工 OAuth', async () => {
  const { id, pin, userId, grant, ref } = await setup(HOUR)
  assert.equal(await start(userId, pin), `Bearer ${grant.access}`)
  assert.equal(provider.refreshes.length, 0)

  await throwaway.client`update mcp_user_authorizations set token_expires_at = now() + interval '10 minutes' where connector_id = ${id}`
  const before = await authorizationOf(id, userId)
  const header = await start(userId, pin)
  const current = provider.grants.find(item => item.alive)!
  assert.equal(header, `Bearer ${current.access}`)
  assert.deepEqual(provider.refreshes, [{
    token: grant.refresh, authorization: `Basic ${Buffer.from('client-1:client-secret').toString('base64')}`, resource: `${base}/mcp`,
  }])
  const after = await authorizationOf(id, userId)
  assert.notEqual(after?.ref, ref)
  assert.equal(after?.claim, null)
  assert.deepEqual(after?.authorizedAt, before?.authorizedAt)
  assert.ok(after!.expiresAt!.getTime() > Date.now() + 50 * 60_000)
  assert.deepEqual(await credentialSecrets.readOAuthTokens(tenantId, after!.ref), { accessToken: current.access, refreshToken: current.refresh })
  // 按 Bearer 读取 OAuth 的内容会失败，不会把整份内容当作 Token。
  await assert.rejects(credentialSecrets.readBearerToken(tenantId, after!.ref), /完整性校验/)
  assert.equal((await throwaway.client`select 1 from credential_refs where id = ${ref}`).length, 0)

  const manifest = await attemptFor(userId, pin)
  await service.recordMcpInvocation(manifest, { serverName: pin.server_name, callId: 'c1', capabilityName: 'search', parameterDigest: 'c'.repeat(64), result: 'success' })
  const [row] = await throwaway.client<{ authType: string }[]>`select auth_type as "authType" from mcp_invocation_audits where attempt_id = ${manifest.attempt_id}`
  assert.equal(row?.authType, 'user_oauth')
  await assert.rejects(service.checkMcpConnector({ connectorId: id, actor: adminId }), /不做检查/)
})

test('UA-S2a 两次运行同时启动时只刷新一次，另一次等待并使用新令牌', async () => {
  const { pin, userId } = await setup(-1)
  const release = hold()
  const first = start(userId, pin)
  await until(() => provider.refreshes.length === 1, '第一次刷新到达提供方')
  const second = start(userId, pin)
  // 没有占用时，第二次运行会在这段时间内用同一个刷新令牌再请求一次。
  await new Promise(resolve => setTimeout(resolve, 400))
  release()
  const headers = await Promise.all([first, second])
  const current = provider.grants.find(item => item.alive)
  assert.ok(current, '授权没有因重复使用刷新令牌被撤销')
  assert.deepEqual(headers, [`Bearer ${current.access}`, `Bearer ${current.access}`])
  assert.equal(provider.refreshes.length, 1)
})

test('UA-S2a 读到授权后凭据刚被另一次运行刷新：用新令牌，不误判为需要重新授权', async () => {
  const { id, pin, userId, ref } = await setup(-1)
  await start(userId, pin)
  const current = provider.grants.find(item => item.alive)!
  const context = { connectorId: id, endpoint: pin.endpoint, userId, runId: 'run-stale' }
  assert.deepEqual(await oauth.checkAuthorization(context, { credentialRefId: ref, tokenExpiresAt: new Date(0) }), { token: current.access })
  assert.equal(provider.refreshes.length, 1)
  assert.equal((await authorizationOf(id, userId))?.status, 'active')
})

test('UA-S2a 没有有效期的令牌收到 401 后刷新一次再判定；刷新令牌已撤销或没有刷新令牌的标为需要重新授权', async () => {
  const unknownExpiry = await setup(null)
  // 访问令牌失效、刷新令牌仍有效。
  unknownExpiry.grant.access = 'expired-at-provider'
  const header = await start(unknownExpiry.userId, unknownExpiry.pin)
  assert.equal(header, `Bearer ${provider.grants.at(-1)!.access}`)
  assert.equal(provider.refreshes.length, 1)

  const revoked = await setup(HOUR)
  revoked.grant.alive = false
  assert.equal(await start(revoked.userId, revoked.pin), 'needs_reauth')
  assert.deepEqual(await authorizationOf(revoked.id, revoked.userId).then(row => [row?.status, row?.claim]), ['needs_reauth', null])

  const noRefresh = await setup(-1, false)
  provider.probes.length = 0
  assert.equal(await start(noRefresh.userId, noRefresh.pin), 'needs_reauth')
  assert.equal(provider.probes.length, 0, '已过期且不能刷新的不再探测')
  assert.deepEqual(failures, [])
})

test('UA-S2a 提供方不可用或客户端被拒：仍有效的照常使用，已过期的跳过为连不上，不标需要重新授权', async () => {
  for (const mode of ['down', 'invalid_client'] as const) {
    const valid = await setup(5 * 60_000)
    const expired = await setup(-1)
    provider.mode = mode
    failures.length = 0
    assert.equal(await start(valid.userId, valid.pin), `Bearer ${valid.grant.access}`, mode)
    assert.equal(await start(expired.userId, expired.pin), 'unavailable', mode)
    assert.deepEqual(failures.map(failure => failure.code), mode === 'down' ? [] : ['MCP_OAUTH_CLIENT_REJECTED', 'MCP_OAUTH_CLIENT_REJECTED'])
    assert.deepEqual(await authorizationOf(expired.id, expired.userId).then(row => [row?.status, row?.claim, row?.ref]), ['active', null, expired.ref])
    // 恢复（更换密钥或提供方恢复）后，下一次运行自动刷新。
    provider.mode = 'ok'
    assert.match(String(await start(expired.userId, expired.pin)), /^Bearer access-/)
  }
  // 快到期时刷新连不上，原访问令牌又被服务拒绝：不知道授权是否还有效，跳过为连不上，不再刷新一次。
  const rejected = await setup(5 * 60_000)
  provider.mode = 'down'
  rejected.grant.access = 'rejected-by-service'
  provider.refreshes = []
  assert.equal(await start(rejected.userId, rejected.pin), 'unavailable')
  assert.equal(provider.refreshes.length, 1)
  assert.equal((await authorizationOf(rejected.id, rejected.userId))?.status, 'active')
})

test('UA-S2a 权限不足：跳过为连不上并记入错误记录，不标需要重新授权、不刷新', async () => {
  const { id, pin, userId, grant } = await setup(HOUR)
  provider.insufficient.add(grant.access)
  assert.equal(await start(userId, pin), 'unavailable')
  assert.deepEqual(failures.map(failure => failure.code), ['MCP_OAUTH_INSUFFICIENT_SCOPE'])
  assert.equal(provider.refreshes.length, 0)
  assert.equal((await authorizationOf(id, userId))?.status, 'active')
})

test('UA-S2a 刷新比运行愿意等的久：本次跳过，请求继续并写回新令牌，下次运行直接使用', async () => {
  const { id, pin, userId, ref } = await setup(-1)
  const impatient = new PostgresMcpConnectorService(throwaway.client, undefined, undefined, credentialSecrets, {}, createOAuth(200))
  const release = hold()
  assert.equal(await start(userId, pin, impatient), 'unavailable')
  release()
  await until(async () => (await authorizationOf(id, userId))?.ref !== ref, '写回新令牌')
  assert.match(String(await start(userId, pin)), /^Bearer access-/)
  assert.equal(provider.refreshes.length, 1)
})

/** 保存新令牌时前 `times` 次报数据库错误。 */
function failingWrites(times: number, options: { refreshWaitMs?: number } = {}) {
  let failuresLeft = times
  const secrets = new PostgresEncryptedCredentialStore(throwaway.client, { masterKeyBase64: Buffer.alloc(32, 7).toString('base64') })
  const write = secrets.createOAuthTokens.bind(secrets)
  secrets.createOAuthTokens = async (transaction, input) => {
    if (failuresLeft-- > 0) throw new Error('canceling statement due to lock timeout')
    await write(transaction, input)
  }
  return new PostgresMcpConnectorService(throwaway.client, undefined, undefined, credentialSecrets, {}, createOAuth(options.refreshWaitMs, secrets))
}

test('UA-S2a 写回新令牌遇到数据库错误：占用期内重试，不丢失新令牌、不让运行失败；一直失败时撤销新令牌并跳过', async () => {
  const transient = await setup(-1)
  assert.equal(await start(transient.userId, transient.pin, failingWrites(1)), `Bearer ${provider.grants.at(-1)!.access}`)
  assert.equal(provider.refreshes.length, 1)
  assert.deepEqual(provider.revoked, [])

  const persistent = await setup(-1)
  assert.equal(await start(persistent.userId, persistent.pin, failingWrites(99, { refreshWaitMs: 10_000 })), 'unavailable')
  const issued = provider.grants.at(-1)!
  await until(() => provider.revoked.includes(issued.refresh!) && provider.revoked.includes(issued.access), '撤销没能保存的令牌')
  assert.deepEqual(await authorizationOf(persistent.id, persistent.userId).then(row => [row?.ref, row?.claim]), [persistent.ref, null])
})

test('UA-S2a 写回已提交但连接中断：重试时认出已写入，不撤销正在使用的新令牌', async () => {
  const { id, pin, userId, ref } = await setup(-1)
  let dropped = false
  // 只有写回使用事务：第一次提交成功后报连接中断。
  const flaky = new Proxy(throwaway.client, {
    get: (target, property, receiver) => property !== 'begin' ? Reflect.get(target, property, receiver) as unknown
      : async (run: Parameters<typeof target.begin>[1]) => {
        const result: unknown = await target.begin(run)
        if (!dropped) {
          dropped = true
          throw new Error('CONNECTION_CLOSED')
        }
        return result
      },
  })
  const service = new PostgresMcpOAuthService(flaky, credentialSecrets, { probe: { timeoutMs: 2_000 } })
  const result = await service.checkAuthorization({ connectorId: id, endpoint: pin.endpoint, userId, runId: 'run-dropped' },
    { credentialRefId: ref, tokenExpiresAt: new Date(0) })
  assert.equal(dropped, true)
  assert.deepEqual(result, { token: provider.grants.at(-1)!.access })
  assert.notEqual((await authorizationOf(id, userId))?.ref, ref)
  assert.deepEqual(provider.revoked, [])
})

test('UA-S2a 等待刷新超时后才写回新令牌：原令牌被拒时改用新令牌，不误判为连不上', async () => {
  const { id, pin, userId, grant, ref } = await setup(5 * 60_000)
  const release = hold()
  // 探测原令牌时，刷新恰好完成：提供方作废原令牌，新令牌已写回。
  const probe = async (url: string, init: RequestInit) => {
    if ((init.headers as Record<string, string>)['Authorization'] === `Bearer ${grant.access}`) {
      release()
      await until(async () => (await authorizationOf(id, userId))?.ref !== ref, '写回新令牌')
    }
    return fetch(url, init)
  }
  const late = new PostgresMcpOAuthService(throwaway.client, credentialSecrets, { refreshWaitMs: 200, probe: { fetch: probe } })
  const header = await start(userId, pin, new PostgresMcpConnectorService(throwaway.client, undefined, undefined, credentialSecrets, {}, late))
  assert.equal(header, `Bearer ${provider.grants.at(-1)!.access}`)
  assert.equal(provider.refreshes.length, 1)
})

test('UA-S2a 可访问的地址范围以登记时保存的为准：登记为公网的，不因域名解析到本机而放行', async () => {
  const { id, pin, userId } = await setup(-1)
  await throwaway.client`update mcp_oauth_clients set network_scope = 'public' where connector_id = ${id}`
  assert.equal(await start(userId, pin), 'unavailable')
  assert.equal(provider.refreshes.length, 0)
  await connections.disconnect(userId, id)
  await until(() => audits.some(entry => entry.action === 'connector.mcp.oauth_revoke'), '撤销被拒的审计')
  assert.deepEqual(provider.revoked, [])
})

test('UA-S2a 刷新期间断开、停用账号、停用 Connector 或重新授权：不写回，撤销刚取得的令牌', async () => {
  const cases: Array<[string, (context: Awaited<ReturnType<typeof setup>>) => Promise<unknown>, (header: unknown) => void]> = [
    ['断开', ({ id, userId }) => connections.disconnect(userId, id), header => assert.equal(header, 'not_authorized')],
    ['停用账号', ({ userId }) => auth.setStatus(userId, 'disabled', adminId), header => assert.equal(header, 'not_authorized')],
    ['停用 Connector', ({ id }) => throwaway.client`update connectors set status = 'disabled' where id = ${id}`, header => assert.equal(header, 'unavailable')],
    ['重新授权', async ({ id, userId, ref }) => {
      await throwaway.client`delete from credential_refs where id = ${ref}`
      await authorize(id, userId, issue(), HOUR)
    }, header => assert.match(String(header), /^Bearer access-/)],
  ]
  for (const [name, interrupt, check] of cases) {
    provider.refreshes = []
    provider.revoked = []
    const context = await setup(-1)
    const release = hold()
    const running = start(context.userId, context.pin)
    await until(() => provider.refreshes.length === 1, `${name}：刷新到达提供方`)
    await interrupt(context)
    const before = await authorizationOf(context.id, context.userId)
    release()
    provider.gate = undefined
    check(await running)
    const issued = provider.grants.at(-1)!
    await until(() => provider.revoked.includes(issued.access) && provider.revoked.includes(issued.refresh!), `${name}：撤销刚取得的令牌`)
    assert.equal((await authorizationOf(context.id, context.userId))?.ref, before?.ref, `${name}：不写回`)
  }
})

test('UA-S2a 断开、删除 Connector 与停用员工都在提供方撤销令牌；撤销失败写审计，不影响结果', async () => {
  const revokes = async (grant: Grant, name: string) =>
    until(() => provider.revoked.includes(grant.refresh!) && provider.revoked.includes(grant.access), name)

  const disconnected = await setup(HOUR)
  await connections.disconnect(disconnected.userId, disconnected.id)
  await revokes(disconnected.grant, '断开')
  assert.equal(await authorizationOf(disconnected.id, disconnected.userId), undefined)

  const disabled = await setup(HOUR)
  await auth.setStatus(disabled.userId, 'disabled', adminId)
  await revokes(disabled.grant, '停用员工')
  assert.equal(await authorizationOf(disabled.id, disabled.userId), undefined)

  const deleted = await setup(HOUR)
  const colleague = await createEmployee()
  const colleagueGrant = issue()
  await authorize(deleted.id, colleague, colleagueGrant, HOUR)
  // 另一名员工的凭据用当前主密钥解不开：照样删除，只是不撤销。
  const unreadable = await createEmployee()
  const unreadableRef = await authorize(deleted.id, unreadable, issue(), HOUR)
  await throwaway.client`update credential_secrets set key_id = 'retired' where credential_ref_id = ${unreadableRef}`
  await throwaway.client`
    insert into mcp_oauth_authorization_requests (id, tenant_id, connector_id, user_id, client_id, expires_at)
    values (${`request-${randomUUID()}`}, ${tenantId}, ${deleted.id}, ${colleague}, 'client-1', now() + interval '10 minutes')
  `
  provider.revokeStatus = 503
  await service.deleteMcpConnector({ connectorId: deleted.id, actor: adminId })
  await revokes(deleted.grant, '删除 Connector')
  await revokes(colleagueGrant, '删除 Connector（同事）')
  assert.equal(provider.revoked.length, 8)
  await until(() => audits.some(entry => entry.action === 'connector.mcp.oauth_revoke'), '撤销失败的审计')
  assert.deepEqual(audits.filter(entry => entry.action === 'connector.mcp.oauth_revoke'), [{ action: 'connector.mcp.oauth_revoke', objectId: deleted.id, result: 'failed' }])
  for (const table of ['mcp_user_authorizations', 'mcp_oauth_clients', 'mcp_oauth_authorization_requests']) {
    assert.equal((await throwaway.client`select 1 from ${throwaway.client(table)} where connector_id = ${deleted.id}`).length, 0, table)
  }
  assert.equal((await throwaway.client`select 1 from credential_refs where id = any(${[deleted.ref, deleted.secretRef, unreadableRef]})`).length, 0)
})

/** 员工点“前往 X 授权”直到提供方的授权页；`approve` 模拟在授权页同意，得到回调参数。 */
async function beginAuthorization(connectorId: string, userId: string) {
  const request = await authorizations.create(userId, connectorId)
  const started = await authorizations.start(userId, request.id)
  assert.equal(started.status, 'redirect')
  const url = new URL(started.url!)
  const code = `code-${randomUUID()}`
  provider.codes.set(code, url.searchParams.get('code_challenge')!)
  return { id: request.id, startUrl: request.startUrl, url, approve: { state: url.searchParams.get('state')!, code } }
}

async function requestOf(id: string) {
  const [row] = await throwaway.client<{ digest: string | null; verifier: string | null; result: string | null }[]>`
    select state_digest as digest, code_verifier as verifier, result from mcp_oauth_authorization_requests where id = ${id}
  `
  return row
}

async function newEmployeeAndConnector() {
  const connector = await seedConnector()
  return { ...connector, userId: await createEmployee() }
}

test('UA-S2b 授权：带 PKCE、资源标识与权限前往提供方，回调校验后保存，原页面查到已授权，之后的运行使用各自的令牌', async () => {
  const { id, pin, userId } = await newEmployeeAndConnector()
  const listed = (await connections.list(userId)).find(item => item.connectorId === id)
  assert.equal(listed?.authType, 'user_oauth')
  assert.equal(listed?.status, 'not_authorized')

  const flow = await beginAuthorization(id, userId)
  assert.equal(flow.startUrl, `${workbenchOrigin}/oauth/mcp/start?request=${flow.id}`)
  assert.equal(`${flow.url.origin}${flow.url.pathname}`, `${base}/authorize`)
  const query = Object.fromEntries(flow.url.searchParams)
  assert.deepEqual({ ...query, state: '', code_challenge: '' }, {
    response_type: 'code', client_id: 'client-1', redirect_uri: callbackUrl, state: '', code_challenge: '',
    code_challenge_method: 'S256', resource: `${base}/mcp`, scope: 'read',
  })
  // state 只存摘要。
  assert.equal((await requestOf(flow.id))?.digest, createHash('sha256').update(flow.approve.state).digest('hex'))
  assert.deepEqual(await authorizations.status(userId, flow.id), { status: 'pending' })

  assert.deepEqual(await authorizations.callback(userId, flow.approve), { status: 'authorized', name: 'Notion' })
  assert.equal(provider.exchanges[0]?.get('resource'), `${base}/mcp`)
  assert.deepEqual(await authorizations.status(userId, flow.id), { status: 'authorized' })
  assert.equal((await requestOf(flow.id))?.verifier, null)
  assert.equal(await start(userId, pin), `Bearer ${provider.grants[0]!.access}`)
  assert.ok((await authorizationOf(id, userId))!.expiresAt!.getTime() > Date.now() + 50 * 60_000)
  assert.deepEqual(audits.filter(entry => entry.objectId === id), [{ action: 'connector.mcp.user_authorize', objectId: id, result: 'success' }])

  const colleague = await createEmployee()
  const second = await beginAuthorization(id, colleague)
  await authorizations.callback(colleague, second.approve)
  assert.equal(await start(colleague, pin), `Bearer ${provider.grants[1]!.access}`)
  assert.equal(await start(userId, pin), `Bearer ${provider.grants[0]!.access}`)
  // 只有创建请求的员工能查。
  await assert.rejects(authorizations.status(colleague, flow.id), /不存在/)
  assert.deepEqual(provider.revoked, [])
})

test('UA-S2b state 只能用一次、过期或换成其他员工都不保存；发起时登录另一个账号即停止', async () => {
  const { id, userId } = await newEmployeeAndConnector()
  const colleague = await createEmployee()

  const used = await beginAuthorization(id, userId)
  provider.mode = 'down'
  assert.equal((await authorizations.callback(userId, used.approve)).status, 'unreachable')
  provider.mode = 'ok'
  assert.deepEqual(await authorizations.callback(userId, used.approve), { status: 'invalid', name: null })
  assert.equal(provider.exchanges.length, 1)
  assert.deepEqual(await authorizations.status(userId, used.id), { status: 'unreachable' })

  // 同时到达的两次回调只换取一次。
  const twice = await beginAuthorization(id, colleague)
  const outcomes = await Promise.all([authorizations.callback(colleague, twice.approve), authorizations.callback(colleague, twice.approve)])
  assert.deepEqual(outcomes.map(item => item.status).sort(), ['authorized', 'invalid'])
  assert.equal(provider.exchanges.length, 2)

  const expired = await beginAuthorization(id, userId)
  await throwaway.client`update mcp_oauth_authorization_requests set expires_at = now() - interval '1 second' where id = ${expired.id}`
  assert.deepEqual(await authorizations.callback(userId, expired.approve), { status: 'expired', name: 'Notion' })
  assert.deepEqual(await authorizations.start(userId, expired.id), { status: 'expired', name: 'Notion' })
  assert.deepEqual(await authorizations.status(userId, expired.id), { status: 'expired' })

  // 重新打开发起页后，之前的 state 失效。
  const restarted = await beginAuthorization(id, userId)
  await authorizations.start(userId, restarted.id)
  assert.equal((await authorizations.callback(userId, restarted.approve)).status, 'invalid')

  const otherCallback = await beginAuthorization(id, userId)
  assert.deepEqual(await authorizations.callback(colleague, otherCallback.approve), { status: 'wrong_account', name: null })
  assert.deepEqual(await authorizations.status(userId, otherCallback.id), { status: 'wrong_account' })
  assert.equal((await authorizations.callback(userId, otherCallback.approve)).status, 'invalid')

  const otherStart = await authorizations.create(userId, id)
  assert.deepEqual(await authorizations.start(colleague, otherStart.id), { status: 'wrong_account', name: null })
  assert.deepEqual(await authorizations.status(userId, otherStart.id), { status: 'wrong_account' })
  // 已经有结果的不因别的账号打开而改变。
  assert.equal((await authorizations.start(colleague, used.id)).status, 'wrong_account')
  assert.deepEqual(await authorizations.status(userId, used.id), { status: 'unreachable' })

  assert.equal(provider.exchanges.length, 2)
  assert.equal(await authorizationOf(id, userId), undefined)
  assert.equal((await authorizations.callback(userId, {})).status, 'invalid')
  assert.equal((await authorizations.callback(userId, { state: 'unknown', code: 'x' })).status, 'invalid')
})

test('UA-S2b 提供方拒绝、签发者不符与校验不通过都不保存，说明原因并撤销已签发的令牌', async () => {
  const { id, userId } = await newEmployeeAndConnector()
  const attempt = async (parameters: Record<string, unknown>) => {
    const flow = await beginAuthorization(id, userId)
    const outcome = await authorizations.callback(userId, { ...flow.approve, ...parameters })
    assert.deepEqual(await authorizations.status(userId, flow.id), { status: outcome.status })
    return outcome.status
  }
  assert.equal(await attempt({ code: undefined, error: 'access_denied' }), 'denied')
  assert.equal(await attempt({ code: undefined, error: 'invalid_scope' }), 'rejected')
  assert.equal(await attempt({ code: undefined, error: 'temporarily_unavailable' }), 'unreachable')
  assert.equal(await attempt({ code: undefined }), 'rejected')
  assert.equal(await attempt({ iss: 'https://attacker.example' }), 'rejected')
  // 签发者不符时不相信返回的错误。
  assert.equal(await attempt({ iss: 'https://attacker.example', code: undefined, error: 'access_denied' }), 'rejected')
  await throwaway.client`update mcp_oauth_clients set iss_parameter_supported = true where connector_id = ${id}`
  assert.equal(await attempt({}), 'rejected')
  assert.equal(provider.exchanges.length, 0)

  const iss = { iss: base }
  assert.equal(await attempt({ ...iss, code: 'forged' }), 'rejected')
  provider.mode = 'invalid_client'
  assert.equal(await attempt(iss), 'client_rejected')
  provider.mode = 'ok'
  for (const [issues, expected] of [['dead', 'rejected'], ['insufficient', 'insufficient_scope'], ['oversized', 'token_too_large'], ['unsupported', 'rejected']] as const) {
    provider.issues = issues
    assert.equal(await attempt(iss), expected)
    await until(() => provider.revoked.includes(provider.grants.at(-1)!.refresh!), `撤销（${issues}）`)
  }
  assert.equal(await authorizationOf(id, userId), undefined)
  assert.ok(audits.length > 0 && audits.every(entry => entry.result === 'failed'))
  provider.issues = 'good'
  assert.equal(await attempt(iss), 'authorized')
})

test('UA-S2b 换取期间停用 Connector、改地址、重新注册或停用员工：不保存并撤销新令牌；跨过过期时间仍显示进行中', async () => {
  const cases: Array<[string, (target: { id: string; userId: string }) => Promise<unknown>]> = [
    ['停用 Connector', ({ id }) => throwaway.client`update connectors set status = 'disabled' where id = ${id}`],
    ['改地址', ({ id }) => throwaway.client`update connectors set endpoint = ${`${base}/other`} where id = ${id}`],
    ['重新注册', ({ id }) => throwaway.client`update mcp_oauth_clients set client_id = 'client-2' where connector_id = ${id}`],
    ['停用员工', ({ userId }) => auth.setStatus(userId, 'disabled', adminId)],
    ['删除 Connector', ({ id }) => service.deleteMcpConnector({ connectorId: id, actor: adminId })],
  ]
  for (const [name, change] of cases) {
    const target = await newEmployeeAndConnector()
    const flow = await beginAuthorization(target.id, target.userId)
    const release = hold()
    const exchanges = provider.exchanges.length
    const pending = authorizations.callback(target.userId, flow.approve)
    await until(() => provider.exchanges.length > exchanges, `${name}：换取请求到达提供方`)
    await throwaway.client`update mcp_oauth_authorization_requests set expires_at = now() - interval '1 second' where id = ${flow.id}`
    assert.deepEqual(await authorizations.status(target.userId, flow.id), { status: 'pending' }, name)
    await change(target)
    release()
    provider.gate = undefined
    assert.equal((await pending).status, 'connector_changed', name)
    assert.match(auditDetails.filter(detail => detail.includes('授权期间')).at(-1) ?? '', name === '停用员工' ? /员工账号/ : /Connector/, name)
    const issued = provider.grants.at(-1)!
    await until(() => provider.revoked.includes(issued.refresh!) && provider.revoked.includes(issued.access), `${name}：撤销`)
    assert.equal(await authorizationOf(target.id, target.userId), undefined, name)
  }
})

test('UA-S2b 保存失败时撤销新令牌并结束请求；提交后连接中断仍按已授权处理', async () => {
  const { id, userId } = await newEmployeeAndConnector()
  const failing = (onCommit: boolean) => {
    const client = new Proxy(throwaway.client, {
      get(target, property, receiver) {
        if (property !== 'begin') return Reflect.get(target, property, receiver) as unknown
        return async (work: Parameters<typeof target.begin>[1]) => {
          // 只在换取令牌之后的那次事务（保存）出错。
          const saving = provider.exchanges.length > 0
          if (saving && !onCommit) throw new Error('connection lost')
          const value: unknown = await target.begin(work)
          if (saving) throw new Error('connection lost')
          return value
        }
      },
    })
    return new PostgresMcpOAuthAuthorizationService(client, connections, { workbenchOrigin, credentialSecrets, oauth, operations: audit })
  }
  const lost = await beginAuthorization(id, userId)
  await assert.rejects(failing(false).callback(userId, lost.approve), /connection lost/)
  assert.deepEqual(await authorizations.status(userId, lost.id), { status: 'unreachable' })
  await until(() => provider.revoked.includes(provider.grants.at(-1)!.refresh!), '撤销')
  assert.equal(await authorizationOf(id, userId), undefined)

  provider.exchanges = []
  const committed = await beginAuthorization(id, userId)
  assert.equal((await failing(true).callback(userId, committed.approve)).status, 'authorized')
  assert.equal((await authorizationOf(id, userId))?.status, 'active')
  assert.ok(!provider.revoked.includes(provider.grants.at(-1)!.refresh!))
})

test('UA-S2b 连接中断时提交还在进行：等它结束再定，不撤销已保存的令牌；查不到结果时也不撤销', async () => {
  const { id, userId } = await newEmployeeAndConnector()
  const flow = await beginAuthorization(id, userId)
  let commit = () => {}
  const committing = new Promise<void>(resolve => { commit = resolve })
  let saved: Promise<unknown> | undefined
  const build = (get: (property: string | symbol) => unknown, apply?: () => unknown) => new PostgresMcpOAuthAuthorizationService(
    new Proxy(throwaway.client, {
      get: (target, property, receiver) => get(property) ?? (Reflect.get(target, property, receiver) as unknown),
      apply: (target, self, args) => apply?.() ?? (Reflect.apply(target, self, args) as unknown),
    }), connections, { workbenchOrigin, credentialSecrets, oauth, operations: audit })
  const dropped = build(property => property !== 'begin' || provider.exchanges.length === 0 ? undefined
    : (work: (transaction: DatabaseTransaction) => Promise<unknown>) => new Promise((_, reject) => {
        saved = throwaway.client.begin(async transaction => {
          await work(transaction)
          reject(new Error('connection lost'))
          await committing
        })
      }))
  const outcome = dropped.callback(userId, flow.approve)
  outcome.catch(() => undefined)
  try {
    await until(async () => (await throwaway.client`
      select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%update mcp_oauth_authorization_requests%'
    `).length > 0, '写入失败结果时等待提交')
    assert.deepEqual(provider.revoked, [])
  } finally {
    commit()
    await saved
  }
  assert.deepEqual(await outcome, { status: 'authorized', name: 'Notion' })
  assert.deepEqual(await authorizations.status(userId, flow.id), { status: 'authorized' })
  assert.deepEqual(provider.revoked, [])

  provider.exchanges = []
  const colleague = await createEmployee()
  const unknown = await beginAuthorization(id, colleague)
  const offline = build(
    property => property === 'begin' && provider.exchanges.length > 0 ? () => Promise.reject(new Error('connection lost')) : undefined,
    () => provider.exchanges.length > 0 ? Promise.reject(new Error('still offline')) : undefined)
  await assert.rejects(offline.callback(colleague, unknown.approve), /connection lost/)
  assert.deepEqual(provider.revoked, [])
})

test('UA-S2b 发起条件：回调地址与平台入口不一致、已停用、没有可用 Agent 或不是 OAuth 时不创建请求；粘贴 Token 被拒', async () => {
  const { id, userId, pin } = await newEmployeeAndConnector()
  const moved = new PostgresMcpOAuthAuthorizationService(throwaway.client, connections, { workbenchOrigin: 'https://new.example', credentialSecrets, oauth })
  await assert.rejects(moved.create(userId, id), /联系管理员更新回调地址/)
  // 创建之后才改的，在发起页停下。
  const request = await authorizations.create(userId, id)
  assert.deepEqual(await moved.start(userId, request.id), { status: 'connector_changed', name: 'Notion' })
  await assert.rejects(connections.save(userId, id, 'pasted'), /不使用 Token 授权/)
  const withoutStore = new PostgresMcpOAuthAuthorizationService(throwaway.client, connections, { workbenchOrigin })
  await assert.rejects(withoutStore.create(userId, id), (error: { status?: number }) => error.status === 503)

  // 需要重新授权的：换成新凭据，旧凭据删除但不在提供方撤销。
  const stale = issue()
  const ref = await authorize(id, userId, stale, HOUR)
  await throwaway.client`update mcp_user_authorizations set status = 'needs_reauth' where connector_id = ${id}`
  const flow = await beginAuthorization(id, userId)
  assert.equal((await authorizations.callback(userId, flow.approve)).status, 'authorized')
  assert.equal(await start(userId, pin), `Bearer ${provider.grants.at(-1)!.access}`)
  assert.equal((await throwaway.client`select 1 from credential_refs where id = ${ref}`).length, 0)
  assert.deepEqual(provider.revoked, [])

  await throwaway.client`update connectors set status = 'disabled' where id = ${id}`
  await assert.rejects(authorizations.create(userId, id), /停用/)
  const other = await newEmployeeAndConnector()
  usedConnectors.splice(usedConnectors.indexOf(other.id), 1)
  await assert.rejects(authorizations.create(other.userId, other.id), /没有你能用的 AI 同事/)
})
