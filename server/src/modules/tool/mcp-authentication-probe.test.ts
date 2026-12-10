import assert from 'node:assert/strict'
import { test } from 'node:test'

import { classifyMcpProbeStatus, probeMcpAuthentication, type McpProbeFetch } from './mcp-authentication-probe.ts'

test('认证判定：401/403 无效；无响应、3xx、404、5xx 连不上；400 等其余响应通过（UA-S1 5.4）', () => {
  assert.equal(classifyMcpProbeStatus(401), 'invalid')
  assert.equal(classifyMcpProbeStatus(403), 'invalid')
  for (const status of [0, 301, 302, 307, 404, 500, 502, 503]) assert.equal(classifyMcpProbeStatus(status), 'unreachable', String(status))
  // 有状态的 MCP 服务对不带会话号的 ping 返回 400：凭据已通过认证。
  for (const status of [200, 202, 400, 405, 406, 415, 422]) assert.equal(classifyMcpProbeStatus(status), 'valid', String(status))
})

test('认证判定发一次带员工凭据的 ping，不跟随重定向；请求失败或超时视为连不上', async () => {
  const requests: Array<{ url: string; init: RequestInit }> = []
  const fetchOk: McpProbeFetch = async (url, init) => {
    requests.push({ url, init })
    return new Response('{"jsonrpc":"2.0","id":"x","error":{"code":-32600,"message":"Bad Request: No valid session ID"}}', { status: 400 })
  }
  assert.equal(await probeMcpAuthentication('https://mcp.example.test/', { Authorization: 'Bearer t' }, { fetch: fetchOk }), 'valid')
  const [request] = requests
  assert.equal(request?.url, 'https://mcp.example.test/')
  assert.equal(request?.init.method, 'POST')
  assert.equal(request?.init.redirect, 'manual')
  assert.equal((request?.init.headers as Record<string, string>)['Authorization'], 'Bearer t')
  assert.deepEqual(JSON.parse(String(request?.init.body)), { jsonrpc: '2.0', id: 'dsh-work-auth-probe', method: 'ping' })

  const failing: McpProbeFetch = async () => { throw new TypeError('fetch failed') }
  assert.equal(await probeMcpAuthentication('https://mcp.example.test/', {}, { fetch: failing }), 'unreachable')

  const hanging: McpProbeFetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
  })
  assert.equal(await probeMcpAuthentication('https://mcp.example.test/', {}, { fetch: hanging, timeoutMs: 20 }), 'unreachable')
})
