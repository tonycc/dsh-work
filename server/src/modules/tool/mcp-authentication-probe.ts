/**
 * MCP 员工个人授权方案 5.4“认证判定”：平台不与服务建立 MCP 会话（成功的 MCP 通信仍归 DSH），
 * 只用该员工的凭据发一次无副作用的 `ping`，看 HTTP 结果：
 *
 * - 401、403：凭据无效；
 * - 没有响应、超时、3xx、404、5xx：连不上（3xx 不跟随，避免把凭据带到别处，也说明地址不是 MCP 服务本身）；
 * - 其他响应（包括有状态服务对不带会话号的请求返回的 400）：凭据已通过认证。
 *
 * 保存个人 Token 时的校验（UA11）与 Worker 启动前检查共用这一判定。
 */
export type McpAuthenticationProbeResult = 'valid' | 'invalid' | 'unreachable'

export type McpProbeFetch = (input: string, init: RequestInit) => Promise<Response>

export const MCP_AUTHENTICATION_PROBE_TIMEOUT_MS = 10_000

export async function probeMcpAuthentication(
  endpoint: string,
  headers: Record<string, string>,
  options: { fetch?: McpProbeFetch; timeoutMs?: number } = {},
): Promise<McpAuthenticationProbeResult> {
  const fetchImpl = options.fetch ?? fetch
  // 自己计时而不用 AbortSignal.timeout：后者的计时器不占住事件循环，没有其他活动时超时永远不会触发。
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException('MCP 认证探测超时', 'TimeoutError')),
    options.timeoutMs ?? MCP_AUTHENTICATION_PROBE_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        ...headers,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'dsh-work-auth-probe', method: 'ping' }),
      signal: controller.signal,
    })
  } catch {
    return 'unreachable'
  } finally {
    clearTimeout(timer)
  }
  await response.body?.cancel().catch(() => undefined)
  return classifyMcpProbeStatus(response.status)
}

export function classifyMcpProbeStatus(status: number): McpAuthenticationProbeResult {
  if (status === 401 || status === 403) return 'invalid'
  if (status === 0 || (status >= 300 && status < 400) || status === 404 || status >= 500) return 'unreachable'
  return 'valid'
}
