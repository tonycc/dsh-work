import { RequestError, notFound } from '../../domain/request-errors.ts'
import type { McpUserConnection } from '../../domain/types.ts'
import { normalizePersonalToken, type McpUserConnectionStore } from '../../modules/tool/mcp-user-connection-service.ts'

/** P0 冒烟：一个未授权的 Jira。`rejected-` 开头的 Token 视为被服务拒绝，其余通过；不连接任何服务，也不保留 Token。 */
export class MemoryMcpConnectionStore implements McpUserConnectionStore {
  private connection: McpUserConnection = {
    connectorId: 'connector-mcp-jira',
    name: 'Jira',
    agents: ['dsh-work 通用助手'],
    status: 'not_authorized',
    enabled: true,
    authorizedAt: null,
    lastUsedAt: null,
    tokenInstructions: '在 Jira 打开 个人设置 › 安全 › 个人访问令牌，\n新建一个令牌后复制到这里。',
  }

  async list(): Promise<McpUserConnection[]> {
    return [{ ...this.connection }]
  }

  async save(_userId: string, connectorId: string, value: unknown): Promise<McpUserConnection[]> {
    const token = normalizePersonalToken(value)
    if (connectorId !== this.connection.connectorId) throw notFound('这个应用不存在，或没有你能用的 AI 同事在使用它')
    if (token.startsWith('rejected-')) throw new RequestError(422, 'MCP_TOKEN_REJECTED', 'Jira 拒绝了这个 Token，请确认后重新粘贴。')
    this.connection = { ...this.connection, status: 'active', authorizedAt: new Date().toISOString() }
    return this.list()
  }

  async disconnect(): Promise<McpUserConnection[]> {
    this.connection = { ...this.connection, status: 'not_authorized', authorizedAt: null, lastUsedAt: null }
    return this.list()
  }
}
