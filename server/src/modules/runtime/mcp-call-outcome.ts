/**
 * 失败的 MCP 调用是否“没等到响应”：请求可能已经执行，不能记为失败，否则员工或模型会重复执行写操作
 * （DSH 0.4 升级适配方案 4.5）。会话日志与实时步骤共用，保证口径一致。
 *
 * - 旧版 DSH 只有文字：MCP SDK 的 RequestTimeout（`MCP error -32001`），超时和取消都走这个错误；
 * - 0.4 在会话日志中带错误码，实时步骤只有文字。文字规则要求 DSH 自己的固定句式从头匹配：
 *   MCP 服务返回的错误正文里可能出现相同字样，那是明确的失败。
 */
export function isMcpCallUnanswered(text: string, errorCode?: string): boolean {
  if (errorCode?.startsWith('MCP_')) {
    if (errorCode === 'MCP_TIMEOUT' || errorCode === 'MCP_CONNECTION_CLOSED') return true
    return errorCode === 'MCP_REQUEST_FAILED' && isTransportInterrupted(text)
  }
  return UNANSWERED_TEXT.test(text) || isTransportInterrupted(text)
}

const UNANSWERED_TEXT = new RegExp('^(?:Error: )?(?:'
  + 'MCP error -32001\\b'
  + '|MCP tool "[^"]+" failed: (?:REQUEST_TIMEOUT|CONNECTION_CLOSED):'
  + '|MCP (?:connection|transport) closed$'
  + '|MCP server session expired; this call returned no result\\b)')

const TRANSPORT_FAILURE = /^(?:Error: )?MCP tool "[^"]+" failed: TypeError: (?:fetch failed|terminated)\b/

/** 连接没有建立，请求确定没有送达。多地址都连不上时 DSH 只写出 `AggregateError`。 */
const NEVER_CONNECTED = /\b(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|connect ETIMEDOUT|ConnectTimeoutError|AggregateError|certificate)\b/

function isTransportInterrupted(text: string): boolean {
  const failure = TRANSPORT_FAILURE.exec(text)
  return failure !== null && !NEVER_CONNECTED.test(text.slice(failure[0].length))
}
