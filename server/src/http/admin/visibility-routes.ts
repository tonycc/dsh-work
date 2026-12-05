import type { VisibilityOptions } from '../../modules/authorization/visibility-options.ts'
import { envelope, type Router } from '../router.ts'

/**
 * 可见范围选择器的候选（角色与组织架构方案 RO5，RO-S2）。Agent、Skill、知识库共用；
 * 任一模块管理员可读，只返回部门名与员工姓名，不需另授组织架构的查看权限。
 */
export function registerVisibilityRoutes(
  router: Router,
  options: { list(): Promise<VisibilityOptions> },
  adapter: 'postgres' | 'prototype-memory' = 'postgres',
) {
  router.get('/api/admin/v1/visibility-options', async () => envelope('admin', await options.list(), adapter))
}
