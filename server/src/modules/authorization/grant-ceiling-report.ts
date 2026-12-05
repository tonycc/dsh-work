import { tenantId } from '../../domain/tenant.ts'
import type { DatabaseClient, DatabaseTransaction } from '../../infrastructure/postgres/database.ts'
import { missingDataScopes, missingPermissions } from '../../domain/admin-permissions.ts'
import { loadGrantCeiling, loadRoleGrants } from './admin-actor.ts'


export interface GrantCeilingException {
  kind: 'department-grant'
  objectId: string
  objectName: string
  grantedBy: string
  grantedByName: string
  missingPermissions: string[]
  missingDataScopes: string[]
}

/**
 * 存量清单（功能规则第 13 节）：上线“授出不超过自身”之前，由非平台管理员授出、
 * 且超出其**当前**权限的部门授权。只读，供平台管理员复核，不自动回收。
 */
export async function listGrantCeilingExceptions(sql: DatabaseClient | DatabaseTransaction): Promise<GrantCeilingException[]> {
  const exceptions: GrantCeilingException[] = []
  const ceilings = new Map<string, Awaited<ReturnType<typeof loadGrantCeiling>>>()
  const ceilingOf = async (userId: string) => {
    if (!ceilings.has(userId)) ceilings.set(userId, await loadGrantCeiling(sql, userId))
    return ceilings.get(userId)!
  }

  const departmentGrants = await sql<{ id: string; departmentName: string; roleId: string; grantedBy: string | null; grantedByName: string | null }[]>`
    select g.id, d.name as "departmentName", g.role_id as "roleId", g.granted_by as "grantedBy", u.display_name as "grantedByName"
      from org_department_grants g
      join org_departments d on d.tenant_id = g.tenant_id and d.id = g.department_id
      left join users u on u.tenant_id = g.tenant_id and u.id = g.granted_by
     where g.tenant_id = ${tenantId} and g.status = 'active'
     order by g.created_at, g.id
  `
  for (const grant of departmentGrants) {
    if (!grant.grantedBy) continue
    const ceiling = await ceilingOf(grant.grantedBy)
    if (ceiling.platformAdmin) continue
    const role = await loadRoleGrants(sql, [grant.roleId])
    const missing = missingPermissions(role.permissions, ceiling.permissions)
    const scopes = missingDataScopes(role.dataScopes, ceiling.dataScopes)
    if (!missing.length && !scopes.length) continue
    exceptions.push({
      kind: 'department-grant', objectId: grant.id, objectName: `${grant.departmentName} · ${grant.roleId}`,
      grantedBy: grant.grantedBy, grantedByName: grant.grantedByName ?? grant.grantedBy,
      missingPermissions: missing, missingDataScopes: scopes,
    })
  }

  // Agent 不再持有岗位角色（RO-S3），不进入本清单。
  return exceptions
}
