import { randomUUID } from 'node:crypto'

import { RequestError, notFound } from '../../domain/request-errors.ts'
import type { ConnectorDefinition, McpOAuthInspection, RegisterMcpOAuthConnectorInput } from '../../domain/types.ts'
import type { McpOAuthClientStore } from '../../http/admin/mcp-oauth-client-routes.ts'
import type { SmokeRepository } from './smoke-repository.ts'

const CALLBACK_URL = 'https://work.example.invalid/oauth/mcp/callback'

/** P0 冒烟：按地址决定检查结果（含 `no-oauth` 的没有授权信息，含 `manual` 的不支持自动注册）；不连接任何服务，不保留密钥。 */
export class MemoryMcpOAuthClientStore implements McpOAuthClientStore {
  private readonly repository: SmokeRepository
  private registrations = 0

  constructor(repository: SmokeRepository) {
    this.repository = repository
  }

  async inspect(input: { endpoint: unknown }): Promise<McpOAuthInspection> {
    const endpoint = String(input.endpoint)
    if (endpoint.includes('no-oauth')) throw new RequestError(422, 'MCP_OAUTH_UNSUPPORTED', '服务没有提供 OAuth 授权信息')
    return {
      registration: endpoint.includes('manual') ? 'manual' : 'dynamic',
      scopes: ['content:read', 'content:write', 'comments:write'], callbackUrl: CALLBACK_URL,
    }
  }

  async register(input: RegisterMcpOAuthConnectorInput): Promise<ConnectorDefinition> {
    const now = new Date().toISOString()
    const id = `connector-mcp-${randomUUID()}`
    return this.repository.addConnector({
      id, name: input.name, system: 'MCP', status: 'healthy', toolCount: 0, protocol: 'mcp', endpoint: input.endpoint,
      authType: 'user_oauth', credentialRef: '员工各自授权', scopeDescription: input.scopeDescription, latency: '未检查', lastCheckedAt: '未检查',
      createdAt: now, createdBy: input.actor, updatedAt: now,
      mcp: {
        serverName: `oauth_${id.slice(-8)}`, transport: 'streamable-http', approvalStatus: 'approved', capabilityDigest: null, approvedDigest: null,
        capabilityCount: 0, capabilities: [], pendingCapabilities: [], discoveredAt: null, reviewedAt: now, reviewedBy: input.actor,
        authorizedUserCount: 0,
        oauth: {
          registration: input.registration, clientId: input.clientId ?? this.nextClientId(), scopes: input.scopes, redirectUri: CALLBACK_URL,
        },
      },
    })
  }

  async replaceClientSecret(input: { connectorId: string }) {
    return this.change(input.connectorId, {})
  }

  async reregister(input: { connectorId: string }) {
    return this.change(input.connectorId, { clientId: this.nextClientId(), redirectUri: CALLBACK_URL }, 0)
  }

  async updateRedirectUri(input: { connectorId: string }) {
    return this.change(input.connectorId, { redirectUri: CALLBACK_URL })
  }

  private nextClientId() {
    this.registrations += 1
    return `auto-client-${this.registrations}`
  }

  private async change(
    connectorId: string, patch: Partial<NonNullable<NonNullable<ConnectorDefinition['mcp']>['oauth']>>, authorizedUserCount?: number,
  ): Promise<ConnectorDefinition> {
    const mcp = (await this.repository.read('connectors')).find(item => item.id === connectorId)?.mcp
    if (!mcp?.oauth) throw notFound('目标不是员工 OAuth 的 MCP Connector')
    const { nextRedirectUri, ...oauth } = { ...mcp.oauth, ...patch }
    return this.repository.updateConnector(connectorId, {
      mcp: {
        ...mcp,
        ...(authorizedUserCount === undefined ? {} : { authorizedUserCount }),
        oauth: { ...oauth, ...(nextRedirectUri && !patch.redirectUri ? { nextRedirectUri } : {}) },
      },
    })
  }
}
