import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isMcpCallUnanswered } from './mcp-call-outcome.ts'

// DSH 0.4 升级适配方案 4.5 的归类表：[说明, 错误码, 文字, 是否未知]。
const rows: Array<[string, string | undefined, string, boolean]> = [
  ['超时', 'MCP_TIMEOUT', 'Error: MCP tool "hang" failed: REQUEST_TIMEOUT: Request timed out', true],
  ['在途连接关闭', 'MCP_CONNECTION_CLOSED', 'Error: MCP tool "put" failed: CONNECTION_CLOSED: Connection closed', true],
  ['连接关闭', 'MCP_CONNECTION_CLOSED', 'Error: MCP connection closed', true],
  ['传输关闭', 'MCP_CONNECTION_CLOSED', 'Error: MCP transport closed', true],
  ['HTTP 中断', 'MCP_REQUEST_FAILED', 'Error: MCP tool "drop" failed: TypeError: fetch failed, cause: SocketError: other side closed', true],
  ['HTTP 响应中断', 'MCP_REQUEST_FAILED', 'Error: MCP tool "drop" failed: TypeError: terminated', true],
  ['工具名与连接错误同名', 'MCP_REQUEST_FAILED', 'Error: MCP tool "certificate" failed: TypeError: fetch failed, cause: SocketError: other side closed', true],
  ['拒绝连接', 'MCP_REQUEST_FAILED', 'Error: MCP tool "put" failed: TypeError: fetch failed, cause: Error: connect ECONNREFUSED 127.0.0.1:1', false],
  ['域名不存在', 'MCP_REQUEST_FAILED', 'Error: MCP tool "put" failed: TypeError: fetch failed, cause: Error: getaddrinfo ENOTFOUND crm.test', false],
  ['多地址都连不上', 'MCP_REQUEST_FAILED', 'Error: MCP tool "put" failed: TypeError: fetch failed, cause: AggregateError', false],
  ['会话过期未执行', 'MCP_SERVER_UNAVAILABLE', 'Error: MCP server session expired; this call was not run', false],
  ['服务返回错误', 'MCP_TOOL_ERROR', 'Error: business failure', false],
  ['业务错误正文含超时字样', 'MCP_TOOL_ERROR', 'Error: upstream said REQUEST_TIMEOUT: retry; MCP connection closed', false],
]

test('日志（有错误码）与实时步骤（只有文字）的归类一致', () => {
  for (const [label, code, text, unanswered] of rows) {
    assert.equal(isMcpCallUnanswered(text, code), unanswered, `${label}：错误码`)
    assert.equal(isMcpCallUnanswered(text), unanswered, `${label}：文字`)
  }
  assert.equal(isMcpCallUnanswered('Error: MCP server session expired; this call returned no result'), true)
})

test('旧版 DSH 只按 MCP error -32001 归类', () => {
  assert.equal(isMcpCallUnanswered('Error: MCP error -32001: Request timed out'), true)
  assert.equal(isMcpCallUnanswered('Error: fetch failed'), false)
  assert.equal(isMcpCallUnanswered('Error: forbidden'), false)
})
