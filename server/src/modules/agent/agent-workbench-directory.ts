import { tenantId } from '../../domain/tenant.ts'
import type { DatabaseClient } from '../../infrastructure/postgres/database.ts'
import type { AgentSpec } from './agent-spec.ts'
import type { PublishStatus } from '../../domain/types.ts'
import { unique } from './agent-rows.ts'

/**
 * 员工侧的 Agent 目录：工作台可用 Agent、项目空间「添加 Agent」候选。两者共用同一可见口径：
 * Agent 已发布、当前版本已发布、执行身份有效、请求人有效且持有至少一个可见角色。
 */

/** Platform-seeded default assistant (0003 seed): ordered first and auto-joined by new team workspaces. */
export const DEFAULT_WORKBENCH_AGENT_ID = 'agent-dsh-work-assistant'

export interface WorkbenchAgentDefinition {
  id: string
  name: string
  description: string
  welcomeMessage: string
  version: string
  examplePrompts: string[]
  /** 当前启用版本开启了“可创建 Skill”：Skill 广场的“创建 Skill”入口据此找到 Skill 创建专家（功能规则 5.6）。 */
  canCreateSkills: boolean
}

/** 工作台 Agent 加上解析运行版本需要的当前版本信息（不对外返回）。 */
export interface WorkbenchAgentEntry extends WorkbenchAgentDefinition {
  activeVersionId: string
  /** 当前版本的能力部分（Skill 引用与开关）；不取指令正文，列表不需要。 */
  capabilities: AgentSpec['capabilities']
}

export interface WorkspaceAgentCandidate {
  id: string
  name: string
  description: string
  activeVersion: {
    id: string
    version: string
    status: PublishStatus
  }
}

/** 请求人当前的角色：会话已带角色时直接使用，否则读取有效期内的授予。 */
async function requesterRoleIds(database: DatabaseClient, userId: string, sessionRoleIds?: string[]): Promise<string[]> {
  if (sessionRoleIds !== undefined) return unique(sessionRoleIds)
  const rows = await database<{ roleId: string }[]>`
    select role_id as "roleId" from user_roles
     where tenant_id = ${tenantId} and user_id = ${userId}
       and (valid_until is null or valid_until > now())
  `
  return rows.map(row => row.roleId)
}

/** 员工可用 Agent 的公共条件（别名 a = agents、av = 当前版本）。 */
function availableToRoles(database: DatabaseClient, userId: string, roleIds: string[]) {
  return database`
    join execution_principals ep on ep.tenant_id = a.tenant_id and ep.agent_id = a.id
      and ep.kind = 'agent' and ep.status = 'active'
    join users u on u.tenant_id = a.tenant_id and u.id = ${userId} and u.status = 'active'
   where a.tenant_id = ${tenantId} and a.status = 'published'
     and av.status = 'published'
     and exists (
       select 1 from roles r
        where r.tenant_id = a.tenant_id and r.id in ${database(roleIds)}
          and a.visible_role_ids ? r.id
     )
  `
}

export async function listWorkbenchAgentEntries(
  database: DatabaseClient,
  userId: string,
  sessionRoleIds?: string[],
): Promise<WorkbenchAgentEntry[]> {
  const roleIds = await requesterRoleIds(database, userId, sessionRoleIds)
  if (roleIds.length === 0) return []
  return database<WorkbenchAgentEntry[]>`
    select a.id, av.agent_spec #>> '{metadata,name}' as name, av.agent_spec #>> '{metadata,description}' as description,
           av.agent_spec #>> '{catalog,welcomeMessage}' as "welcomeMessage",
           av.version, av.agent_spec #> '{catalog,examplePrompts}' as "examplePrompts",
           coalesce((av.agent_spec #>> '{capabilities,skillCreation}')::boolean, false) as "canCreateSkills",
           av.id as "activeVersionId", av.agent_spec -> 'capabilities' as "capabilities"
      from agents a
      join agent_versions av on av.tenant_id = a.tenant_id and av.id = a.active_version_id
      ${availableToRoles(database, userId, roleIds)}
     order by case when a.id = ${DEFAULT_WORKBENCH_AGENT_ID} then 0 else 1 end,
              a.updated_at desc, a.id
  `
}

export function toWorkbenchAgent(entry: WorkbenchAgentEntry): WorkbenchAgentDefinition {
  const { activeVersionId: _activeVersionId, capabilities: _capabilities, ...agent } = entry
  return agent
}

export async function listWorkspaceAgentCandidates(
  database: DatabaseClient,
  workspaceId: string,
  requesterUserId: string,
  sessionRoleIds?: string[],
): Promise<WorkspaceAgentCandidate[]> {
  const roleIds = await requesterRoleIds(database, requesterUserId, sessionRoleIds)
  if (roleIds.length === 0) return []
  const rows = await database<{
    id: string
    name: string
    description: string
    versionId: string
    version: string
    versionStatus: PublishStatus
  }[]>`
    select a.id, av.agent_spec #>> '{metadata,name}' as name, av.agent_spec #>> '{metadata,description}' as description,
           av.id as "versionId", av.version, av.status as "versionStatus"
      from agents a
      join agent_versions av on av.tenant_id = a.tenant_id and av.id = a.active_version_id
      ${availableToRoles(database, requesterUserId, roleIds)}
       and a.allow_workspace_join = true
       and not exists (
         select 1 from workspace_agent_members wam
          where wam.tenant_id = a.tenant_id and wam.workspace_id = ${workspaceId}
            and wam.agent_id = a.id and wam.status <> 'removed'
       )
     order by a.updated_at desc
  `
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    description: row.description,
    activeVersion: { id: row.versionId, version: row.version, status: row.versionStatus },
  }))
}
