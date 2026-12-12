import { lookup } from 'node:dns/promises'
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP, type LookupFunction } from 'node:net'

import { addressScope, type AddressScope } from '../../infrastructure/network-address.ts'

/**
 * MCP 员工个人授权方案 5.3“服务端请求的地址限制”：授权服务器的地址由对方返回，发现、注册、换取、刷新与撤销请求
 * 都经这里发出：只走 HTTPS、不跟随重定向，先解析域名并检查全部地址，再按检查过的地址连接（避免校验后再被改指）。
 * 登记地址本身在内网或回环时才允许对应的地址，只在登记时判断一次并随客户端保存；回环可用 HTTP。
 * 链路本地等保留地址一律拒绝。
 */
export type McpOAuthNetworkScope = 'public' | 'internal' | 'loopback'
export type McpOAuthNetworkPolicy = ReadonlySet<AddressScope>

export function oauthNetworkPolicy(scope: McpOAuthNetworkScope): McpOAuthNetworkPolicy {
  return new Set<AddressScope>(['public', scope])
}

export interface McpOAuthRequest {
  url: string
  method: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
}

export interface McpOAuthResponse {
  status: number
  headers: IncomingHttpHeaders
  body: string
}

/** `blocked`：地址不允许访问；`unreachable`：解析失败、连不上、超时或响应过大。 */
export class McpOAuthTransportError extends Error {
  readonly kind: 'blocked' | 'unreachable'

  constructor(kind: 'blocked' | 'unreachable', message: string) {
    super(message)
    this.kind = kind
  }
}

const MAX_RESPONSE_BYTES = 256 * 1024

type ResolveAddresses = (hostname: string) => Promise<Array<{ address: string; family: number }>>

const resolveHost: ResolveAddresses = hostname => lookup(hostname, { all: true, verbatim: true })

/**
 * 登记地址所在的范围，只在检查授权方式与登记时调用。全部地址同在内网或同在回环时才算；
 * 公网与内网混合、解析不了或超时的都按公网，不放宽。
 */
export async function detectOAuthNetworkScope(
  endpoint: string, options: { timeoutMs: number; resolve?: ResolveAddresses },
): Promise<McpOAuthNetworkScope> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<[]>(resolve => { timer = setTimeout(() => resolve([]), options.timeoutMs) })
  const addresses = await Promise.race([
    timeout, resolveAddresses(new URL(endpoint), options.resolve ?? resolveHost).catch(() => []),
  ]).finally(() => clearTimeout(timer))
  const scopes = new Set(addresses.map(item => addressScope(item.address)))
  const [scope] = scopes
  return scopes.size === 1 && (scope === 'internal' || scope === 'loopback') ? scope : 'public'
}

/** 不发请求时的检查（授权地址由浏览器打开）：HTTPS，或允许回环时的本机 HTTP；不带账号密码与片段。 */
export function isAllowedOAuthUrl(value: unknown, policy: McpOAuthNetworkPolicy): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false
  let url: URL
  try { url = new URL(value) } catch { return false }
  if (url.username || url.password || url.hash) return false
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host) && !policy.has(addressScope(host))) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && policy.has('loopback')
    && (host === 'localhost' || (isIP(host) > 0 && addressScope(host) === 'loopback'))
}

export async function sendMcpOAuthRequest(
  input: McpOAuthRequest,
  options: { policy: McpOAuthNetworkPolicy; timeoutMs: number; resolve?: ResolveAddresses },
): Promise<McpOAuthResponse> {
  if (!isAllowedOAuthUrl(input.url, options.policy)) {
    throw new McpOAuthTransportError('blocked', 'OAuth 地址必须是 HTTPS，且不能指向不允许访问的地址')
  }
  const url = new URL(input.url)
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  // 域名解析不支持取消，与计时竞争：整次请求（含解析）不超过时限。
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new McpOAuthTransportError('unreachable', 'OAuth 请求超时'))
    }, options.timeoutMs)
  })
  try {
    return await Promise.race([timeout, (async () => {
      const addresses = await resolveAddresses(url, options.resolve ?? resolveHost)
        .catch(() => { throw new McpOAuthTransportError('unreachable', `无法解析 ${url.hostname}`) })
      if (!addresses.length) throw new McpOAuthTransportError('unreachable', `无法解析 ${url.hostname}`)
      const scopes = addresses.map(item => addressScope(item.address))
      if (scopes.some(scope => !options.policy.has(scope) || (url.protocol === 'http:' && scope !== 'loopback'))) {
        throw new McpOAuthTransportError('blocked', `${url.hostname} 指向内网、回环或保留地址，不允许访问`)
      }
      return send(url, input, addresses, controller.signal)
    })()])
  } finally {
    clearTimeout(timer)
  }
}

async function resolveAddresses(url: URL, resolve: ResolveAddresses) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const family = isIP(host)
  return family ? [{ address: host, family }] : resolve(host)
}

function send(
  url: URL,
  input: McpOAuthRequest,
  addresses: Array<{ address: string; family: number }>,
  signal: AbortSignal,
): Promise<McpOAuthResponse> {
  const pinned: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, addresses)
    else callback(null, addresses[0]!.address, addresses[0]!.family)
  }
  return new Promise((resolve, reject) => {
    const unreachable = (message: string) => reject(new McpOAuthTransportError('unreachable', message))
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: input.method,
      // 不复用连接：复用的连接可能是按另一个 Connector 的地址范围建立的。
      agent: false,
      lookup: pinned,
      signal,
      headers: {
        'User-Agent': 'dsh-work',
        ...input.headers,
        ...(input.body === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(input.body)) }),
      },
    }, response => {
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_RESPONSE_BYTES) {
          unreachable('OAuth 响应过大')
          request.destroy()
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }))
      response.on('error', () => unreachable(`${url.hostname} 连接中断`))
    })
    request.on('error', () => unreachable(`${url.hostname} 连不上`))
    request.end(input.body)
  })
}
