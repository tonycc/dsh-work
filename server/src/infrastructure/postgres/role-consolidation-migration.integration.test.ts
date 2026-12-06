import assert from 'node:assert/strict'
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { runMigrations } from './migration-runner.ts'
import { createThrowawayDatabase, type ThrowawayDatabase } from './test-database.ts'

// 迁移 0159（RO-S4，验收 ORG-06）：先迁到 0158，写入自定义角色、部门授权与部门负责人的旧数据，再执行 0159。
const migrations = resolve(import.meta.dirname, '../../../migrations')
const tenantId = 'tenant-dsh-work', actor = 'U00008'
const root = `dept-root-${tenantId}`
let database: ThrowawayDatabase | undefined
let baseline: string | undefined
after(async () => {
  await database?.dispose()
  if (baseline) await rm(baseline, { recursive: true, force: true })
})

test('0159 收敛角色、把部门授权换算为直接授予、推导部门负责人，并写出迁移报告', async () => {
  baseline = await mkdtemp(join(tmpdir(), 'dsh-0159-baseline-'))
  for (const file of await readdir(migrations)) {
    if (file.endsWith('.sql') && file < '0159') await cp(join(migrations, file), join(baseline, file))
  }
  database = await createThrowawayDatabase({ namePrefix: 'dsh_0159', migrationsDirectory: baseline })
  const sql = database.client

  await sql`
    insert into roles (id, tenant_id, code, name, permissions, status) values
      ('role-rc-sales', ${tenantId}, 'rc-sales', '销售', '["workbench:use"]', 'active'),
      ('role-rc-docs', ${tenantId}, 'rc-docs', '文档员', '["workbench:use", "knowledge:docs"]', 'active'),
      ('role-rc-model', ${tenantId}, 'rc-model', '模型查看', '["admin:model:read", "workbench:use"]', 'active')
  `
  await sql`
    insert into org_departments (id, tenant_id, parent_id, name, path) values
      ('dept-rc-sales', ${tenantId}, ${root}, '销售部', ${`/${root}/dept-rc-sales/`})
  `
  await sql`
    insert into org_department_grants (id, tenant_id, department_id, role_id, include_descendants, granted_by) values
      ('grant-rc-sales', ${tenantId}, 'dept-rc-sales', 'role-rc-sales', true, ${actor}),
      ('grant-rc-docs', ${tenantId}, 'dept-rc-sales', 'role-rc-docs', true, ${actor})
  `
  const user = async (id: string) => sql`
    insert into users (id, tenant_id, external_subject, display_name, status, identity_provider, business_user)
    values (${id}, ${tenantId}, ${`local:${id}`}, ${id}, 'active', 'local', true)
  `
  for (const id of ['U-rc-dept', 'U-rc-manager', 'U-rc-orphan', 'U-rc-none']) await user(id)
  await sql`
    insert into org_department_members (tenant_id, department_id, user_id, is_primary) values
      (${tenantId}, 'dept-rc-sales', 'U-rc-dept', true),
      (${tenantId}, 'dept-rc-sales', 'U-rc-manager', true)
  `
  await sql`
    insert into user_roles (tenant_id, user_id, role_id, source_key) values
      (${tenantId}, 'U-rc-dept', 'role-rc-sales', 'department:grant-rc-sales'),
      (${tenantId}, 'U-rc-dept', 'role-rc-docs', 'department:grant-rc-docs'),
      (${tenantId}, 'U-rc-manager', 'role-department-manager', 'local'),
      (${tenantId}, 'U-rc-orphan', 'role-department-manager', 'local'),
      (${tenantId}, 'U-rc-orphan', 'role-rc-model', 'local')
  `

  await runMigrations(sql, migrations)

  const roles = await sql<{ id: string; permissions: string[] }[]>`
    select id, permissions from roles where tenant_id = ${tenantId} and id in ('role-rc-sales', 'role-rc-docs', 'role-rc-model', 'role-department-manager', 'role-employee')
     order by id
  `
  assert.deepEqual(roles.map(role => `${role.id} ${role.permissions.join(',')}`), [
    'role-employee knowledge:view,workbench:use',
    'role-rc-docs knowledge:docs',
    'role-rc-model admin:model:read',
  ])

  const held = await sql<{ userId: string; roleId: string; sourceKey: string }[]>`
    select user_id as "userId", role_id as "roleId", source_key as "sourceKey" from user_roles
     where tenant_id = ${tenantId} and user_id like 'U-rc-%' order by user_id, role_id
  `
  assert.deepEqual(held.map(row => `${row.userId} ${row.roleId} ${row.sourceKey}`), [
    'U-rc-dept role-employee local',
    'U-rc-dept role-rc-docs local',
    'U-rc-manager role-employee local',
    'U-rc-none role-employee local',
    'U-rc-orphan role-employee local',
    'U-rc-orphan role-rc-model local',
  ])
  const [grants] = await sql<{ count: number }[]>`select count(*)::integer as count from org_department_grants`
  assert.equal(grants!.count, 0)

  const managers = await sql<{ userId: string; departmentId: string }[]>`
    select user_id as "userId", department_id as "departmentId" from org_department_managers where tenant_id = ${tenantId}
  `
  assert.deepEqual(managers.map(row => `${row.userId} ${row.departmentId}`), ['U-rc-manager dept-rc-sales'])

  const report = await sql<{ kind: string; subjectId: string; detail: Record<string, unknown> }[]>`
    select kind, subject_id as "subjectId", detail from role_consolidation_report where tenant_id = ${tenantId}
  `
  const has = (kind: string, subjectId: string) => report.some(row => row.kind === kind && row.subjectId === subjectId)
  assert.ok(has('role_removed', 'role-rc-sales'))
  assert.ok(has('role_removed', 'role-department-manager'))
  assert.ok(has('role_trimmed', 'role-rc-docs'))
  assert.ok(has('department_grant_converted', 'grant-rc-docs'))
  assert.ok(!has('department_grant_converted', 'grant-rc-sales'), '被删角色的部门授权不换算')
  assert.ok(has('department_manager_assigned', 'U-rc-manager'))
  assert.ok(has('department_manager_unassigned', 'U-rc-orphan'))
  const permissionChanges = report.filter(row => row.kind.startsWith('permission_'))
    .map(row => `${row.subjectId} ${row.kind} ${String(row.detail.permission)}`).filter(line => line.includes('U-rc-')).sort()
  assert.deepEqual(permissionChanges, [
    'U-rc-dept permission_gained knowledge:view',
    'U-rc-manager permission_lost workbench:manage',
    'U-rc-none permission_gained knowledge:view',
    'U-rc-none permission_gained workbench:use',
    'U-rc-orphan permission_lost workbench:manage',
  ])

  // 之后新建的业务员工自动持有“员工”。
  await user('U-rc-later')
  const [later] = await sql`select 1 from user_roles where tenant_id = ${tenantId} and user_id = 'U-rc-later' and role_id = 'role-employee'`
  assert.ok(later)
})
