import { expect, test } from '@playwright/test'

type Access = {
  agentId: string
  revision: number
  principalId: string
  principalStatus: 'active' | 'disabled'
  visibility: { all: boolean; departments: Array<{ id: string; includeDescendants: boolean }>; users: Array<{ id: string }> }
  capabilities: Array<{ key: string; label: string; approved: boolean; platformDefault: boolean }>
  dataScopes: string[]
}

const accessPath = (agentId: string) => `/api/admin/v1/agents/${agentId}/access`

test('AE-02 administrator governs an independent Agent executor without changing the human requester', async ({ page }) => {
  const agentId = 'agent-dsh-work-assistant'
  await page.goto('/agents')
  await page.getByRole('row').filter({ hasText: 'dsh-work' }).first().click()
  await page.getByRole('tab', { name: '权限' }).click()
  await expect(page).toHaveURL(/section=access/)
  const access = page.getByRole('tabpanel', { name: '权限' }).getByRole('region', { name: '权限' })
  await expect(access.getByTestId('agent-access-overview')).toContainText('全体员工可以使用它')
  await expect(access).not.toContainText('岗位角色')

  const evidence = async () => {
    const response = await page.request.get(`/api/admin/v1/test/agent-principal/evidence?agent_id=${agentId}`)
    expect(response.ok()).toBeTruthy()
    return (await response.json()).data as { allowed: boolean; executorPrincipalId?: string; dataScopes?: string[]; roleIds?: string[] }
  }
  // 升级迁移批准了既有声明的能力；执行授权不再携带岗位角色。
  expect(await evidence()).toMatchObject({ allowed: true, executorPrincipalId: `principal-agent-${agentId}`, roleIds: [] })

  await access.locator('.el-switch').click()
  await access.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByRole('button', { name: '确认更新' }).click()
  await expect.poll(async () => (await evidence()).allowed).toBe(false)
  await expect(access.getByTestId('agent-access-overview')).toContainText('执行身份已停用')

  await access.locator('.el-switch').click()
  await access.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByRole('button', { name: '确认更新' }).click()
  await expect.poll(async () => (await evidence()).allowed).toBe(true)

  // 撤销一项声明的能力：员工执行被拒绝；「全部批准」后恢复。
  const recommendation = access.getByTestId('agent-capability').filter({ hasText: '推荐其他 AI 同事' })
  await expect(recommendation).toContainText('已批准')
  await recommendation.getByRole('checkbox').uncheck({ force: true })
  await expect(recommendation).toContainText('待批准，暂不可用')
  await access.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByRole('button', { name: '确认更新' }).click()
  await expect.poll(async () => (await evidence()).allowed).toBe(false)
  await expect(access.getByTestId('agent-access-overview')).toContainText('1 项能力待批准')
  await access.getByRole('button', { name: '全部批准' }).click()
  await access.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByRole('button', { name: '确认更新' }).click()
  await expect.poll(async () => (await evidence()).allowed).toBe(true)

  const currentResponse = await page.request.get(accessPath(agentId))
  expect(currentResponse.ok()).toBeTruthy()
  const current = (await currentResponse.json()).data as Access
  expect(current.capabilities.every(item => item.approved)).toBe(true)
  const visibility = {
    all: current.visibility.all,
    departments: current.visibility.departments.map(item => ({ id: item.id, includeDescendants: item.includeDescendants })),
    userIds: current.visibility.users.map(item => item.id),
  }
  const approvedCapabilities = current.capabilities.map(item => item.key)
  // 旧客户端仍传 roleIds 与 dataScopes：服务端忽略。
  const legacy = await page.request.patch(accessPath(agentId), {
    data: { expectedRevision: current.revision, visibility, roleIds: ['role-employee'], dataScopes: ['region:east'] },
  })
  expect(legacy.ok(), await legacy.text()).toBeTruthy()
  await expect.poll(evidence).toMatchObject({ allowed: true, roleIds: [], dataScopes: [] })
  const latest = (await legacy.json()).data as Access
  expect(latest.dataScopes).toEqual([])
  const stale = await page.request.patch(accessPath(agentId), {
    data: { expectedRevision: current.revision, visibility, approvedCapabilities },
  })
  expect(stale.status()).toBe(409)
  const unknown = await page.request.patch(accessPath(agentId), {
    data: { expectedRevision: latest.revision, visibility, approvedCapabilities: [...approvedCapabilities, 'skill:not-declared'] },
  })
  expect(unknown.status()).toBe(400)
})

test('AE-02 access panel reports a read failure and recovers on retry', async ({ page }) => {
  let failing = true
  await page.route('**/api/admin/v1/agents/agent-dsh-work-assistant/access', async route => {
    if (failing && route.request().method() === 'GET') {
      await route.fulfill({ status: 503, contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'unavailable', message: '权限暂不可用' } }) })
      return
    }
    await route.continue()
  })
  await page.goto('/agents/agent-dsh-work-assistant?section=access')
  const access = page.getByRole('tabpanel', { name: '权限' }).getByRole('region', { name: '权限' })
  await expect(access).toContainText('权限暂不可用')
  failing = false
  await access.getByRole('button', { name: '重新读取' }).click()
  await expect(access.getByTestId('agent-access-overview')).toContainText('全体员工可以使用它')
})

test('AE-02 a basic Agent gets an independent executor without inheriting creator permissions', async ({ page }) => {
  await page.goto('/agents')
  await page.getByRole('button', { name: '创建 Agent' }).click()
  const dialog = page.getByRole('dialog', { name: '创建 Agent' })
  await dialog.getByLabel('Agent 名称').fill('无默认执行授权测试')
  await dialog.getByLabel('Agent 说明').fill('验证员工可见范围不会自动变成 AI 员工的执行授权。')
  await dialog.getByLabel('SOUL.md（人格与工作原则）').fill('你是测试 Agent，只处理本次明确提供的输入；需要业务系统数据时先要求授权。')
  await expect(dialog.getByText('可见性与定义范围')).toHaveCount(0)
  await expect(dialog.getByText('AI 员工执行授权')).toHaveCount(0)
  await dialog.getByRole('button', { name: '创建并继续配置' }).click()
  await expect(page.getByRole('heading', { name: '无默认执行授权测试' })).toBeVisible()
  await expect(page).toHaveURL(/\/draft\?step=profile$/)
  const steps = page.getByRole('navigation', { name: '编辑步骤' })
  await expect(steps.getByRole('button', { name: /职责与人格/ })).toHaveAttribute('aria-current', 'step')
  const agents = await page.request.get('/api/admin/v1/agents')
  expect(agents.ok()).toBeTruthy()
  const created = ((await agents.json()).data as Array<{ id: string; name: string }>).find(item => item.name === '无默认执行授权测试')
  expect(created).toBeTruthy()
  const response = await page.request.get(accessPath(created!.id))
  expect(response.ok()).toBeTruthy()
  expect((await response.json()).data).toMatchObject({
    principalStatus: 'active', visibility: { all: false, departments: [], users: [] }, dataScopes: [],
    capabilities: [{ key: 'knowledge', approved: false, platformDefault: true }],
  })

  // 可见范围由管理员手动选择，不预填、不自动批准；未设置可见范围不能进入验证与发布。
  await expect(steps.getByRole('button', { name: /权限/ })).toHaveAccessibleName('3. 权限，待设置')
  await steps.getByRole('button', { name: /验证与发布/ }).click()
  await expect(page.getByText('请先在「权限」中选择谁能用它')).toBeVisible()
  await expect(page).toHaveURL(/\/draft\?step=audience$/)
  const untouched = await page.request.get(accessPath(created!.id))
  expect((await untouched.json()).data).toMatchObject({
    visibility: { all: false, departments: [], users: [] }, dataScopes: [],
    capabilities: [{ key: 'knowledge', approved: false }],
  })
})

test('AE-02 the draft flow requires visibility, approves capabilities by hand and saves them when leaving the step', async ({ page }) => {
  await page.goto('/agents')
  await page.getByRole('button', { name: '创建 Agent' }).click()
  const dialog = page.getByRole('dialog', { name: '创建 Agent' })
  await dialog.getByLabel('Agent 名称').fill('权限步骤测试')
  await dialog.getByLabel('Agent 说明').fill('验证草稿流程中可见范围必填、能力手动批准，并随下一步保存。')
  await dialog.getByLabel('SOUL.md（人格与工作原则）').fill('你是测试 Agent，只处理本次明确提供的输入；需要业务系统数据时先要求授权。')
  await dialog.getByRole('button', { name: '创建并继续配置' }).click()
  await expect(page).toHaveURL(/\/draft\?step=profile$/)
  const created = ((await (await page.request.get('/api/admin/v1/agents')).json()).data as Array<{ id: string; name: string }>)
    .find(item => item.name === '权限步骤测试')

  const steps = page.getByRole('navigation', { name: '编辑步骤' })
  await steps.getByRole('button', { name: /权限/ }).click()
  const section = page.getByRole('region', { name: '权限' }).first()
  await expect(section.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
  await expect(section).not.toContainText('岗位角色')

  // 必填未完成时停留在本步并标出字段。
  await page.getByRole('button', { name: '下一步：验证与发布' }).click()
  await expect(section.getByText('请选择谁能用它')).toBeVisible()
  await expect(page).toHaveURL(/\/draft\?step=audience$/)

  await section.getByTestId('visibility-all').click()
  const knowledge = section.getByTestId('agent-capability').filter({ hasText: '检索企业知识库' })
  await expect(knowledge).toContainText('未批准')
  await knowledge.getByRole('checkbox').check({ force: true })
  await expect(section.getByText('数据范围')).toHaveCount(0)

  await page.getByRole('button', { name: '下一步：验证与发布' }).click()
  await expect(page).toHaveURL(/\/draft\?step=release$/)
  await expect(page.getByRole('region', { name: '权限摘要' })).toContainText('全体员工 · 1 项能力已批准')
  await expect(page.getByRole('region', { name: '验证前检查' })).toContainText('声明的能力都已批准')
  await expect(steps.getByRole('button', { name: /权限/ })).toHaveAccessibleName('3. 权限，已完成')
  const saved = (await (await page.request.get(accessPath(created!.id))).json()).data as Access
  expect(saved).toMatchObject({ visibility: { all: true }, dataScopes: [], capabilities: [{ key: 'knowledge', approved: true }] })
})
