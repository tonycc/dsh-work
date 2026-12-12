import ElementPlus from 'element-plus'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { workbenchApi } from '@/api/client'
import type { McpUserConnection } from '@/types/domain'
import McpConnectionsSection from './McpConnectionsSection.vue'

function connection(overrides: Partial<McpUserConnection> = {}): McpUserConnection {
  return {
    connectorId: 'jira', name: 'Jira', agents: ['代码助手', '项目助手'], status: 'not_authorized', enabled: true,
    authorizedAt: null, lastUsedAt: null, tokenInstructions: '在 Jira 个人设置中创建', ...overrides,
  }
}

async function mountSection(connections: McpUserConnection[]) {
  vi.spyOn(workbenchApi, 'listMcpConnections').mockResolvedValue(connections)
  const wrapper = mount(McpConnectionsSection, { global: { plugins: [ElementPlus], stubs: { teleport: true } } })
  await flushPromises()
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof mountSection>>
const button = (wrapper: Wrapper, text: string) => wrapper.findAll('button').find(item => item.text() === text)

afterEach(() => vi.restoreAllMocks())

describe('用户中心 › 已连接的应用 (UA-S1c)', () => {
  it('shows each status with its actions', async () => {
    const wrapper = await mountSection([
      connection(),
      connection({ connectorId: 'github', name: 'GitHub', status: 'active', authorizedAt: '2026-12-10T02:00:00.000Z', lastUsedAt: '2026-12-11T02:00:00.000Z' }),
      connection({ connectorId: 'wiki', name: 'Wiki', status: 'needs_reauth' }),
      connection({ connectorId: 'off', name: '停用的', status: 'active', enabled: false }),
      connection({ connectorId: 'orphan', name: '没人用的', status: 'active', agents: [] }),
    ])
    const rows = wrapper.findAll('li')
    expect(rows.map(row => row.findAll('button').map(item => item.text()))).toEqual([
      ['授权'], ['更换 Token', '断开'], ['重新授权', '断开'], ['断开'], ['断开'],
    ])
    expect(rows[0]!.text()).toContain('代码助手、项目助手 使用')
    expect(rows[1]!.text()).toMatch(/授权 · 最近使用/)
    expect(rows[2]!.text()).toContain('Token 已失效')
    expect(rows[3]!.text()).toContain('管理员已停用')
    expect(rows[4]!.text()).toContain('没有你能用的 AI 同事在使用')
  })

  it('stays hidden without personal apps, and offers a retry when loading fails', async () => {
    expect((await mountSection([])).find('section').exists()).toBe(false)
    vi.spyOn(workbenchApi, 'listMcpConnections').mockRejectedValueOnce(new Error('网络异常')).mockResolvedValueOnce([connection()])
    const wrapper = mount(McpConnectionsSection, { global: { plugins: [ElementPlus], stubs: { teleport: true } } })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('网络异常')
    await button(wrapper, '重试')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Jira')
  })

  it('authorizes in a dialog; a rejected Token keeps the dialog open with the reason', async () => {
    const wrapper = await mountSection([connection()])
    const save = vi.spyOn(workbenchApi, 'saveMcpConnection')
      .mockRejectedValueOnce(new Error('Jira 拒绝了这个 Token，请确认后重新粘贴。'))
      .mockResolvedValueOnce([connection({ status: 'active', authorizedAt: '2026-12-12T02:00:00.000Z' })])
    await button(wrapper, '授权')!.trigger('click')
    await flushPromises()
    const form = () => wrapper.get('form.mcp-authorize')
    expect(form().text()).toContain('在 Jira 个人设置中创建')
    expect(form().text()).toContain('代码助手、项目助手 能以你的身份做你在 Jira 中能做的事')
    const input = () => form().get('input')
    expect(input().attributes('type')).toBe('password')
    await form().trigger('submit')
    expect(save).not.toHaveBeenCalled()
    await input().setValue('bad')
    await form().trigger('submit')
    await flushPromises()
    expect(form().get('[role="alert"]').text()).toContain('拒绝了这个 Token')
    await input().setValue('good')
    expect(form().find('[role="alert"]').exists()).toBe(false)
    await form().trigger('submit')
    await flushPromises()
    expect(save).toHaveBeenLastCalledWith('jira', 'good')
    expect(wrapper.get('li').text()).toContain('已授权')
  })

  it('disconnects after confirmation', async () => {
    const wrapper = await mountSection([connection({ status: 'active' })])
    const disconnect = vi.spyOn(workbenchApi, 'disconnectMcpConnection').mockResolvedValue([connection()])
    await button(wrapper, '断开')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('平台删除你保存的 Token，之后的对话不再使用 Jira。')
    expect(disconnect).not.toHaveBeenCalled()
    await wrapper.findAll('button').filter(item => item.text() === '断开').at(-1)!.trigger('click')
    await flushPromises()
    expect(disconnect).toHaveBeenCalledWith('jira')
    expect(wrapper.get('li').text()).toContain('未授权')
  })
})
