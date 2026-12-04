import { agentCapabilityDescriptors } from '../../domain/agent-capabilities.ts'
import type { PostgresAgentService } from '../../modules/agent/postgres-agent-service.ts'
import type { PostgresAgentAccessService, UpdateAgentAccessInput } from '../../modules/agent/agent-access-service.ts'
import { envelope, httpResult, readJsonBody, requireRequestIdentity, routeValidationFailed, type Router } from '../router.ts'
import { notFound } from '../../domain/request-errors.ts'
import type { CreateAgentDraftInput, PublishStatus, UpdateAgentDraftInput } from '../../domain/types.ts'

const basePath = '/api/admin/v1'

export function registerAgentRoutes(router: Router, service: PostgresAgentService, access: PostgresAgentAccessService) {
  router.get(`${basePath}/agents`, async () => envelope('admin', await service.getAgents(), 'postgres'))
  // 能力开关注册表（agent-capabilities.ts）：管理端能力页按此渲染开关列表。
  router.get(`${basePath}/agent-capabilities`, async () => envelope('admin', agentCapabilityDescriptors(), 'postgres'))
  // 兼容旧客户端：全部 Agent 的全部版本。管理端已改为按 Agent 读取，下一个版本周期删除。
  router.get(`${basePath}/agent-versions`, async () => envelope('admin', await service.getAgentVersions(), 'postgres'))
  router.get(`${basePath}/agents/:agentId/versions/:version`, async (_request, context) => {
    const record = await service.getAgentVersionByNumber(context.params.agentId!, context.params.version!)
    if (!record) throw notFound(`Agent Version 不存在：${context.params.agentId}@${context.params.version}`)
    return envelope('admin', record, 'postgres')
  })
  router.post(`${basePath}/agents`, async (request, context) => {
    const input = await readJsonBody<Omit<CreateAgentDraftInput, 'actor'>>(request)
    return httpResult(201, envelope('admin', await service.createAgent({
      ...input,
      actor: requireRequestIdentity(context, 'admin').userId,
    }), 'postgres'))
  })
  router.patch(`${basePath}/agents/:agentId/draft`, async (request, context) => {
    const { expectedRevision, ...input } = await readJsonBody<Omit<UpdateAgentDraftInput, 'actor' | 'agentId'>>(request)
    if (typeof expectedRevision !== 'string' || !expectedRevision.trim()) {
      throw routeValidationFailed('缺少草稿修订，请刷新 Agent 后重新编辑')
    }
    // 访问授权（可见角色、执行角色、数据范围）不属于草稿，只能经 /agents/:agentId/access 修改。
    return envelope('admin', await service.updateAgent({
      ...input,
      agentId: context.params.agentId ?? '',
      actor: requireRequestIdentity(context, 'admin').userId,
    }, expectedRevision), 'postgres')
  })
  router.patch(`${basePath}/agents/:agentId/status`, async (request, context) => {
    const input = await readJsonBody<{ status: Extract<PublishStatus, 'published' | 'disabled'> }>(request)
    return envelope('admin', await service.setStatus({
      status: input.status,
      agentId: context.params.agentId ?? '',
      actor: requireRequestIdentity(context, 'admin').userId,
    }), 'postgres')
  })
  // 回滚只移动当前版本指针到任一曾发布的版本。
  router.post(`${basePath}/agents/:agentId/rollback`, async (request, context) => {
    const input = await readJsonBody<{ version: string }>(request)
    return envelope('admin', await service.rollback({
      version: input.version,
      agentId: context.params.agentId ?? '',
      actor: requireRequestIdentity(context, 'admin').userId,
    }), 'postgres')
  })
  // 平台治理开关（convergence §1）。
  router.patch(`${basePath}/agents/:agentId`, async (request, context) => {
    const input = await readJsonBody<{ allowWorkspaceJoin: boolean }>(request)
    return envelope('admin', {
      agent: await service.setAgentWorkspaceJoin({
        agentId: context.params.agentId ?? '',
        allowWorkspaceJoin: input.allowWorkspaceJoin,
        actor: requireRequestIdentity(context, 'admin').userId,
      }),
    }, 'postgres')
  })
  router.get(`${basePath}/agents/:agentId/workspaces`, async (_request, context) =>
    envelope('admin', {
      items: await service.listAgentJoinedWorkspaces(context.params.agentId ?? ''),
    }, 'postgres'))
  // S2 岗位权限：可见角色、岗位角色、数据范围属于 Agent，修改立即生效并记审计。
  router.get(`${basePath}/agents/:agentId/access`, async (_request, context) =>
    envelope('admin', await access.getAccess(context.params.agentId ?? ''), 'postgres'))
  router.patch(`${basePath}/agents/:agentId/access`, async (request, context) => {
    const input = await readJsonBody<Omit<UpdateAgentAccessInput, 'agentId' | 'actor'>>(request)
    if (typeof input?.expectedRevision !== 'number') {
      throw routeValidationFailed('缺少岗位权限修订号，请刷新后重试')
    }
    return envelope('admin', await access.updateAccess({
      ...input,
      agentId: context.params.agentId ?? '',
      actor: requireRequestIdentity(context, 'admin').userId,
    }), 'postgres')
  })
}
