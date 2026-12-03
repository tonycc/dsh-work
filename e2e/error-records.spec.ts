import { expect, test } from '@playwright/test'

// EL-E2E-01、EL-E2E-02、EL-E2E-03（e2e/catalog/admin-platform.md）：错误记录逐条列表、两端合并、筛选、详情、只看同类、
// 搜索与 Session 定位、浏览器上报带接口；运行问题仍为 OBS-E2E-01 第 4 步（EL-S2 前不变）。
// P0 冒烟数据为确定性内存数据（server/src/testing/p0-smoke/error-records-service.ts），合并与分页口径由 PostgreSQL 集成测试覆盖。
const adminUrl = `http://localhost:${process.env.DSH_WORK_ADMIN_PORT ?? 4180}`
const workbenchUrl = `http://localhost:${process.env.DSH_WORK_WORKBENCH_PORT ?? 4174}`
const traceId = 'trace-http-7c1e9d20-0f3b-4a8e-9b61-5d2c88e4b42a'
const runId = 'run-260828-002'
const mergedTitle = '运行进度实时流 · 503 EXECUTION_CONTAINER_UNAVAILABLE'

test('administrator reviews each failure once, with filters, details and same-type records', async ({ page }) => {
  await page.goto(`${adminUrl}/overview`)
  await page.getByRole('navigation', { name: '管理后台主导航' }).getByRole('button', { name: '错误记录' }).click()
  await expect(page).toHaveURL(`${adminUrl}/error-records`)

  const panel = page.getByRole('region', { name: '错误记录' })
  await expect(panel.getByRole('tab', { name: '错误' })).toHaveAttribute('aria-selected', 'true')
  const network = panel.getByRole('row').filter({ has: page.getByRole('button', { name: '查看错误详情：发起运行 · 网络失败' }) })
  await expect(network.getByText('POST /api/workbench/v1/sessions/:sessionId/runs', { exact: false })).toBeVisible()
  await expect(network.getByText('页面在后台')).toBeVisible()
  await expect(network.getByText('1 分钟内重复 3 次', { exact: false })).toBeVisible()
  // 没有次数、影响人数等汇总列。
  await expect(panel.getByRole('columnheader', { name: /次数|影响人数/ })).toHaveCount(0)

  // 员工端与服务端同一链路编号的失败只出现一条，同时标两端。
  const merged = panel.getByRole('row').filter({ has: page.getByRole('button', { name: `查看错误详情：${mergedTitle}` }) })
  await expect(merged).toHaveCount(2) // 另一条是不同链路编号的同类服务端失败。
  const first = merged.filter({ hasText: '员工端' })
  await expect(first).toHaveCount(1)
  await expect(first.getByText('服务端', { exact: true })).toBeVisible()
  await expect(first.getByText('失败提示', { exact: true })).toBeVisible()

  // 设备离线与只有失败提示的记录默认隐藏，并提示隐藏条数。
  await expect(panel.getByRole('status')).toHaveText('已隐藏设备离线 1 条、只有失败提示的 1 条')
  await expect(panel.getByText('失败提示 打开项目（forbidden）')).toHaveCount(0)
  await panel.getByText('显示“设备离线”').click()
  await panel.getByText('显示员工看到的失败提示').click()
  await expect(panel.getByText('失败提示 打开项目（forbidden）')).toBeVisible()
  await expect(panel.getByText('设备离线', { exact: true })).toBeVisible()
  await expect(panel.getByRole('status')).toHaveCount(0)

  // 来源筛选“服务端”：合并的那条仍在，纯浏览器记录不在。
  await panel.getByRole('radio', { name: '服务端' }).check({ force: true })
  await expect(first).toBeVisible()
  await expect(panel.getByRole('button', { name: '查看错误详情：发起运行 · 网络失败' })).toHaveCount(0)
  await panel.getByRole('radio', { name: '全部' }).check({ force: true })

  await first.getByRole('button', { name: `查看错误详情：${mergedTitle}` }).click()
  const drawer = page.getByRole('dialog', { name: '错误详情' })
  await expect(drawer.getByText(traceId)).toBeVisible()
  await expect(drawer.getByText(runId)).toBeVisible()
  const ends = drawer.getByRole('region', { name: '同一次失败的两端' })
  await expect(ends.getByText('服务端记录')).toBeVisible()
  await expect(ends.getByText('员工端看到的接口失败')).toBeVisible()
  await expect(drawer.getByText('同类记录 2 条（近 7 天）')).toBeVisible()
  await drawer.getByRole('button', { name: '在列表中只看同类' }).click()
  await expect(drawer).toBeHidden()
  await expect(panel.getByText(`只看同类：${mergedTitle}`)).toBeVisible()
  await expect(panel.getByRole('button', { name: /^查看错误详情：/ })).toHaveCount(2)
  await panel.getByRole('button', { name: '清除同类筛选' }).click()
  await expect(panel.getByRole('button', { name: '查看错误详情：发起运行 · 网络失败' })).toBeVisible()

  // 服务端未预期异常显示相对路径的堆栈。
  await panel.getByRole('button', { name: '查看错误详情：上传对话文件 · 500 operation_failed' }).click()
  await expect(drawer.getByRole('region', { name: '堆栈' }).getByText(/src\/modules\/workbench\/files\.ts:212:18/)).toBeVisible()
  await drawer.getByRole('button', { name: /Close|关闭/ }).click()

  // 运行问题标签（OBS-E2E-01 第 4 步，EL-S2 前不变）。
  await panel.getByRole('tab', { name: '运行问题' }).click()
  await expect(page.getByRole('region', { name: '运行问题概况' }).getByText('成功但没有回答')).toBeVisible()
  await expect(page.getByRole('region', { name: '按原因' }).getByText('RUN_TIMEOUT')).toBeVisible()
})

test('administrator searches a trace id and a run id, then locates the run in the session list', async ({ page }) => {
  await page.goto(`${adminUrl}/error-records`)
  const panel = page.getByRole('region', { name: '错误记录' })
  const search = panel.getByRole('textbox', { name: '搜索链路编号、运行编号、员工或接口' })
  await search.fill(traceId)
  await search.press('Enter')
  await expect(panel.getByRole('button', { name: /^查看错误详情：/ })).toHaveCount(1)
  await expect(panel.getByRole('button', { name: `查看错误详情：${mergedTitle}` })).toBeVisible()

  await search.fill(runId)
  await search.press('Enter')
  await expect(panel.getByRole('button', { name: /^查看错误详情：/ })).toHaveCount(1)
  const related = panel.getByRole('region', { name: '关联运行' })
  await expect(related.getByText(/RUN_TIMEOUT/)).toBeVisible()
  await related.getByRole('link', { name: '在 Session 列表中打开该运行' }).click()

  await expect(page).toHaveURL(new RegExp(`/sessions\\?runId=${runId}&from=error-records$`))
  const located = page.getByRole('status', { name: '定位结果' })
  await expect(located.getByText('已按运行编号定位')).toBeVisible()
  await expect(page.getByText('1 个 Session')).toBeVisible()
  const detail = page.getByRole('dialog', { name: 'Session 治理详情' })
  await expect(detail.getByText(runId)).toBeVisible()
  // 按钮条数与点开后的列表同一口径（近 90 天，含离线与只有失败提示的记录）。
  await detail.getByRole('button', { name: '查看该运行的错误记录（1 条）' }).click()
  await expect(page).toHaveURL(/\/error-records\?.*range=90d/)
  await expect(panel.getByRole('radio', { name: '近 90 天' })).toBeChecked()
  await expect(panel.getByRole('button', { name: /^查看错误详情：/ })).toHaveCount(1)
  await page.goBack()
  await detail.getByRole('button', { name: /Close|关闭/ }).click()
  await located.getByRole('button', { name: '返回错误记录' }).click()
  await expect(page).toHaveURL(new RegExp('/error-records'))

  // 从“运行问题”入口（地址带 view=runs）搜索，留在“错误”标签看结果。
  await page.goto(`${adminUrl}/error-records?view=runs&range=30d`)
  await expect(panel.getByRole('tab', { name: '运行问题' })).toHaveAttribute('aria-selected', 'true')
  await search.fill(traceId)
  await search.press('Enter')
  await expect(panel.getByRole('tab', { name: '错误' })).toHaveAttribute('aria-selected', 'true')
  await expect(panel.getByRole('button', { name: `查看错误详情：${mergedTitle}` })).toBeVisible()
  await expect(page).not.toHaveURL(/view=runs/)

  // 定位时忽略 Session 列表的其余筛选。
  await page.goto(`${adminUrl}/sessions?user=user-not-here&runId=${runId}`)
  await expect(page.getByRole('status', { name: '定位结果' }).getByText('已按运行编号定位')).toBeVisible()
  await expect(page.getByText('1 个 Session')).toBeVisible()
  await page.getByRole('dialog', { name: 'Session 治理详情' }).getByRole('button', { name: /Close|关闭/ }).click()

  await page.goto(`${adminUrl}/sessions?runId=run-not-here`)
  await expect(page.getByRole('status', { name: '定位结果' }).getByText('未找到该运行')).toBeVisible()
  await page.getByRole('status', { name: '定位结果' }).getByRole('button', { name: '清除定位' }).click()
  await expect(page.getByRole('status', { name: '定位结果' })).toHaveCount(0)
  await expect(page).toHaveURL(`${adminUrl}/sessions`)
})

test('workbench reports script errors and api failures with the endpoint and failure type', async ({ page }) => {
  const bodies: string[] = []
  await page.route('**/auth/workbench/client-errors', async route => {
    bodies.push(route.request().postDataBuffer()?.toString('utf8') ?? '')
    await route.continue()
  })
  // 让 AI 同事列表请求网络失败（EL1）：上报带方法、不含基础地址与查询参数的路径、失败类型与耗时。
  await page.route(url => url.pathname === '/api/workbench/v1/agents', route => route.request().method() === 'GET' ? route.abort('connectionfailed') : route.continue())
  await page.goto(`${workbenchUrl}/workbench`)
  await expect(page.getByRole('navigation').first()).toBeVisible()
  await page.evaluate(() => { setTimeout(() => { throw new Error('e2e-probe') }, 0) })
  await expect.poll(() => bodies.some(body => body.includes('e2e-probe')), { timeout: 15_000 }).toBe(true)
  const reports = bodies.flatMap(body => (JSON.parse(body) as { app: string; reports: Array<Record<string, unknown>> }).reports)
  expect(reports).toContainEqual(expect.objectContaining({ kind: 'script', message: expect.stringContaining('e2e-probe'), occurredAt: expect.any(Number) }))
  const failure = reports.find(report => report.kind === 'api' && report.failure === 'network')
  expect(failure).toMatchObject({ endpoint: { method: 'GET', path: '/agents' }, message: '网络请求失败' })
  expect(typeof failure!.elapsedMs).toBe('number')
  expect(JSON.stringify(reports)).not.toContain('/api/workbench/v1')
})
