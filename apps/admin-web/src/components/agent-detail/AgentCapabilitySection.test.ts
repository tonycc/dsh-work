import ElementPlus from 'element-plus'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { adminApi } from '@/api/client'
import { provideAgentDraftEditor, type AgentDraftEditor } from '@/composables/use-agent-draft'
import AgentCapabilitySection from './AgentCapabilitySection.vue'

// RP-E2E-06（e2e/catalog/admin-platform.md）：Agent 运行超时大于接受调度的 Runtime 中最短的单次执行超时时提示实际生效值。
beforeEach(() => {
  setActivePinia(createPinia())
  vi.spyOn(adminApi, 'getAgentCapabilities').mockResolvedValue([])
})
afterEach(() => vi.restoreAllMocks())

function mountSection(canEdit = false) {
  let editor!: AgentDraftEditor
  const Host = defineComponent({
    setup() {
      editor = provideAgentDraftEditor(ref(undefined), { canEdit: ref(canEdit) })
      return () => h(AgentCapabilitySection)
    },
  })
  const wrapper = mount(Host, { global: { plugins: [ElementPlus], stubs: { teleport: true, ElSelect: true, ElOption: true } } })
  return { wrapper, editor: () => editor }
}

it('提示实际生效的运行超时：大于 Runtime 单次执行超时时提示，不大于时不提示', async () => {
  const limits = vi.spyOn(adminApi, 'getRuntimeLimits').mockResolvedValue([
    // 运行可能落到任一接受调度的 Runtime：按最短的提示。
    { id: 'runtime-02', name: '备用 Runtime', timeoutSeconds: 900 },
    { id: 'runtime-local-01', name: '本地 Runtime', timeoutSeconds: 180 },
  ])
  const { wrapper, editor } = mountSection()
  try {
    await flushPromises()
    expect(limits).toHaveBeenCalledOnce()
    const hint = wrapper.get('[data-testid="agent-effective-timeout"]')
    expect(hint.text()).toContain('实际生效 180 秒')
    expect(hint.text()).toContain('本地 Runtime')
    editor().form.timeoutSeconds = 180
    await nextTick()
    expect(wrapper.find('[data-testid="agent-effective-timeout"]').exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})

it('读不到 Runtime 超时（例如没有权限）时不提示，也不报错', async () => {
  vi.spyOn(adminApi, 'getRuntimeLimits').mockRejectedValue(new Error('forbidden'))
  const { wrapper } = mountSection()
  try {
    await flushPromises()
    expect(wrapper.find('[data-testid="agent-effective-timeout"]').exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})

// 能力开关注册表（重构方案第 2 项）：能力页按服务端注册表渲染，新增开关（这里用一个假开关）不改组件。
it('按注册表渲染能力开关，切换后写入草稿的 capabilities', async () => {
  vi.spyOn(adminApi, 'getRuntimeLimits').mockResolvedValue([])
  vi.spyOn(adminApi, 'getAgentCapabilities').mockResolvedValue([
    { key: 'webSearch', apiField: 'webSearchEnabled', label: '联网搜索', switchLabel: '允许联网搜索', description: '联网搜索说明' },
    { key: 'fakeCapability', apiField: 'fakeCapabilityEnabled', label: '假开关', switchLabel: '允许假开关', description: '只用于测试的开关' },
  ])
  const { wrapper, editor } = mountSection(true)
  try {
    await flushPromises()
    expect(wrapper.text()).toContain('假开关')
    expect(wrapper.text()).toContain('只用于测试的开关')
    const fake = wrapper.get('[data-testid="agent-capability-fake-capability-switch"]')
    await fake.trigger('click')
    expect(editor().form.capabilities).toMatchObject({ fakeCapabilityEnabled: true })
    expect(editor().form.capabilities.webSearchEnabled).not.toBe(true)
  } finally {
    wrapper.unmount()
  }
})

it('读不到能力开关注册表时提示，可以重试', async () => {
  vi.spyOn(adminApi, 'getRuntimeLimits').mockResolvedValue([])
  const load = vi.spyOn(adminApi, 'getAgentCapabilities').mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce([
    { key: 'webSearch', apiField: 'webSearchEnabled', label: '联网搜索', switchLabel: '允许联网搜索', description: '联网搜索说明' },
  ])
  const { wrapper } = mountSection()
  try {
    await flushPromises()
    expect(wrapper.find('[data-testid="agent-capabilities-error"]').exists()).toBe(true)
    await wrapper.get('[data-testid="agent-capabilities-retry"]').trigger('click')
    await flushPromises()
    expect(load).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="agent-capabilities-error"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="agent-capability-web-search-switch"]').exists()).toBe(true)
  } finally {
    wrapper.unmount()
  }
})
