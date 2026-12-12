import type { McpUserConnectionStore } from '../../modules/tool/mcp-user-connection-service.ts'
import { envelope, readJsonBody, requireRequestIdentity, type Router } from '../router.ts'

const basePath = '/api/workbench/v1/me/mcp-connections'

/** 用户中心 › 已连接的应用（MCP 员工个人授权方案 5.2）。只操作当前登录账号；响应不含 Token。 */
export function registerMcpConnectionRoutes(
  router: Router,
  connections: McpUserConnectionStore,
  adapter: 'postgres' | 'prototype-memory' = 'postgres',
) {
  router.get(basePath, async (_request, context) =>
    envelope('workbench', await connections.list(requireRequestIdentity(context, 'workbench').userId), adapter))
  router.put(`${basePath}/:connectorId`, async (request, context) => {
    const { userId } = requireRequestIdentity(context, 'workbench')
    const body = await readJsonBody<{ token?: unknown } | null>(request)
    return envelope('workbench', await connections.save(userId, context.params.connectorId ?? '', body?.token), adapter)
  })
  router.delete(`${basePath}/:connectorId`, async (_request, context) =>
    envelope('workbench', await connections.disconnect(requireRequestIdentity(context, 'workbench').userId, context.params.connectorId ?? ''), adapter))
}
