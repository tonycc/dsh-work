import { expect, test } from '@playwright/test'

// P2-28：每个 P0 用例从同一份内存夹具开始，避免可变状态跨用例泄漏。
test.beforeEach(async ({ page }) => {
  await page.request.post('/api/testing/p0/reset')
})

test('DT-EMP-P0: 用户中心有“钉钉”分区，未绑定时说明如何绑定', async ({ page }) => {
  await page.goto('/settings?section=dingtalk')
  const section = page.getByRole('region', { name: '钉钉' })
  await expect(section).toBeVisible()
  await expect(section).toContainText('未绑定')
  await expect(section.getByRole('heading', { name: '如何绑定' })).toBeVisible()
  await expect(section).toContainText('用你的 dsh-work 账号和密码登录一次')
  await expect(section.getByRole('button', { name: '解除绑定' })).toHaveCount(0)
})

test('NC-03: the bell lists notifications newest first, filters unread and jumps to the group', async ({ page }) => {
  await page.goto('/c/chats')
  const bell = page.getByRole('button', { name: '通知，2 条未读' })
  await expect(bell).toBeVisible()

  await bell.click()
  const panel = page.getByRole('dialog', { name: '通知' })
  await expect(panel).toBeVisible()
  const list = panel.getByRole('list', { name: '通知列表' })
  // 按时间倒序：最新的 @ 我在最前，已不可见的最早一条在最后。
  const items = list.getByRole('button')
  await expect(items).toHaveCount(4)
  await expect(items.nth(0)).toHaveAccessibleName(/^未读：周敏 在 「供应链经营分析」 中 @ 了你，/)
  await expect(items.nth(1)).toHaveAccessibleName(/^未读：周敏 把你加入了项目/)
  await expect(items.nth(2)).toHaveAccessibleName(/^周敏 把任务 「核对华东安全库存」 指派给你/)
  await expect(items.nth(3)).toHaveAccessibleName(/^一条通知（该内容已不可见）/)
  await panel.getByRole('tab', { name: '未读 2' }).click()
  await expect(list.getByRole('button')).toHaveCount(2)
  await panel.getByRole('tab', { name: '全部' }).click()

  // 已不可见的通知点了不跳转，就地提示。
  await list.getByRole('button', { name: '一条通知（该内容已不可见）' }).click()
  await expect(page.getByText('该内容已不可见', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/c\/chats$/)

  await list.getByRole('button', { name: /把你加入了项目/ }).click()
  await expect(panel).toBeHidden()
  await expect(page).toHaveURL(/\/c\/chats\/group\/ws-supply$/)
  await expect(page.getByRole('button', { name: '通知，1 条未读' })).toBeVisible()

  await page.getByRole('button', { name: '通知，1 条未读' }).click()
  await panel.getByRole('button', { name: '全部标为已读' }).click()
  await expect(page.getByRole('button', { name: '通知', exact: true })).toBeVisible()
  await panel.getByRole('tab', { name: '未读' }).click()
  await expect(panel.getByText('暂时没有未读通知')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
})

test('P0: legacy personal links redirect after the server authorizes the workspace', async ({ page }) => {
  const spaces = await page.request.get('/api/workbench/v1/workspaces')
  const personal = (await spaces.json()).data.find((row: { type: string }) => row.type === 'personal')
  expect(personal).toBeTruthy()
  await page.goto(`/workspaces/${personal.id}?tab=files`)
  await expect(page).toHaveURL(/\/files\?source=material$/)
  await expect(page.getByRole('heading', { name: '我的文件', exact: true })).toBeVisible()
  // P0 has no persistence; a clear capability error is intentional, never a fake successful file list.
  await expect(page.getByRole('alert').filter({ hasText: '不可用' })).toBeVisible()
  await page.goto('/workspaces/ws-personal-nonexistent')
  await expect(page.getByText('工作空间不存在或你没有访问权限', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/c\/chats\/group\/ws-personal-nonexistent$/)
})
