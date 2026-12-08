import ElementPlus, { ElMessageBox } from 'element-plus'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import AgentAccessPanel from './AgentAccessPanel.vue'
import { adminApi } from '../api/client'
import { useAuthStore } from '../stores/auth'
import type { AgentAccess } from '../types/domain'

beforeEach(() => {
  vi.spyOn(adminApi, 'previewVisibilityAudience').mockResolvedValue({ userCount: 12, includesActor: true })
})

const wrappers: VueWrapper[] = []

afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  vi.restoreAllMocks()
})

function accessFixture(): AgentAccess {
  return {
    agentId: 'purchase-analyst', revision: 3, principalId: 'principal-agent-purchase-analyst',
    principalStatus: 'active',
    visibility: {
      all: false,
      departments: [
        { id: 'dept-finance', name: '财务部', includeDescendants: true, active: true },
        { id: 'dept-purchase', name: '采购部', includeDescendants: false, active: true },
      ],
      users: [],
    },
    capabilities: [
      { key: 'skill:supplier-report', kind: 'skill', label: '供应商报表（Skill）', approved: true, platformDefault: false },
      { key: 'switch:webSearch', kind: 'switch', label: '联网搜索', approved: false, platformDefault: false },
      { key: 'knowledge', kind: 'knowledge', label: '检索企业知识库', approved: false, platformDefault: true },
    ],
    routines: [{
      id: 'routine-1', name: '异常汇总', status: 'active',
      schedule: { kind: 'daily', timezone: 'Asia/Shanghai', timeOfDay: '08:00' },
      recipientUserId: 'U00002', recipientName: '采购主管',
    }],
  }
}

function mountPanel(embedded = false) {
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().$patch({ initialized: true })
  vi.spyOn(adminApi, 'getVisibilityOptions').mockResolvedValue({ departments: [], employees: [] })
  const wrapper = mount(AgentAccessPanel, {
    props: { agentId: 'purchase-analyst', canManage: true, embedded },
    global: {
      plugins: [ElementPlus, pinia],
      stubs: {
        teleport: true,
        ElSelect: { template: '<div class="el-select-stub"><slot /></div>' },
        ElTreeSelect: { template: '<div class="el-tree-select-stub" />' },
        ElOption: { props: ['value', 'label'], template: '<div class="option-stub" :data-value="value"><slot /></div>' },
      },
    },
  })
  wrappers.push(wrapper)
  return wrapper
}

describe('AgentAccessPanel', () => {
  it('summarizes who may ask, pending capabilities and what it does on its own', async () => {
    vi.spyOn(adminApi, 'getAgentAccess').mockResolvedValue(accessFixture())
    const wrapper = mountPanel()
    await flushPromises()
    const overview = wrapper.get('[data-testid="agent-access-overview"]').text()
    expect(overview).toContain('财务部（含下级）、采购部可以使用它')
    expect(overview).toContain('1 项能力待批准，批准前不能执行')
    expect(overview).toContain('每天 08:00，向采购主管交付「异常汇总」')
    expect(wrapper.text()).not.toContain('岗位角色')
    expect(wrapper.text()).not.toContain('数据范围')
    const rows = wrapper.findAll('[data-testid="agent-capability"]').map(row => row.text())
    expect(rows[0]).toContain('供应商报表（Skill）已批准')
    expect(rows[1]).toContain('联网搜索待批准，暂不可用')
    expect(rows[2]).toContain('检索企业知识库未批准')
  })

  it('approves all capabilities and saves them with the read revision', async () => {
    vi.spyOn(adminApi, 'getAgentAccess').mockResolvedValue(accessFixture())
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue({} as never)
    const update = vi.spyOn(adminApi, 'updateAgentAccess').mockImplementation(async () => ({
      ...accessFixture(), revision: 4,
      capabilities: accessFixture().capabilities.map(item => ({ ...item, approved: true })),
    }))
    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.get('[data-action="approve-all-capabilities"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="agent-capability"]').every(row => row.text().includes('已批准'))).toBe(true)
    await expect((wrapper.vm as unknown as { save: () => Promise<boolean> }).save()).resolves.toBe(true)
    expect(update).toHaveBeenCalledWith('purchase-analyst', {
      expectedRevision: 3,
      visibility: { all: false, departments: [{ id: 'dept-finance', includeDescendants: true }, { id: 'dept-purchase', includeDescendants: false }], userIds: [] },
      approvedCapabilities: ['skill:supplier-report', 'switch:webSearch', 'knowledge'],
      principalStatus: 'active',
    })
    expect(wrapper.emitted('updated')?.[0]?.[0]).toMatchObject({ revision: 4 })
    expect(wrapper.get('[data-action="approve-all-capabilities"]').attributes('disabled')).toBeDefined()
  })

  it('revoking an approval asks for a warning confirmation', async () => {
    vi.spyOn(adminApi, 'getAgentAccess').mockResolvedValue(accessFixture())
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue({} as never)
    vi.spyOn(adminApi, 'updateAgentAccess').mockResolvedValue(accessFixture())
    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.get('[aria-label="批准 供应商报表（Skill）"] input').setValue(false)
    await flushPromises()
    await (wrapper.vm as unknown as { save: () => Promise<boolean> }).save()
    expect(confirm.mock.calls[0]?.[2]).toMatchObject({ type: 'warning' })
  })

  it('embedded in the draft flow: visibility is required, nothing is pre-approved, no own save button', async () => {
    vi.spyOn(adminApi, 'getAgentAccess').mockResolvedValue({
      ...accessFixture(), visibility: { all: false, departments: [], users: [] },
    })
    const update = vi.spyOn(adminApi, 'updateAgentAccess')
    const wrapper = mountPanel(true)
    await flushPromises()
    expect(wrapper.find('[data-testid="agent-access-overview"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('执行身份')
    expect(wrapper.find('[data-action="save-agent-access"]').exists()).toBe(false)
    const exposed = wrapper.vm as unknown as { validateRequired: () => boolean; dirty: boolean }
    expect(exposed.dirty).toBe(false)
    expect(exposed.validateRequired()).toBe(false)
    await flushPromises()
    expect(wrapper.findAll('.el-form-item.is-error')).toHaveLength(1)
    expect(update).not.toHaveBeenCalled()
  })

  it('embedded: 「只给我试用」把可见范围设为只有本人', async () => {
    vi.spyOn(adminApi, 'getAgentAccess').mockResolvedValue({
      ...accessFixture(), visibility: { all: false, departments: [], users: [] },
    })
    const wrapper = mountPanel(true)
    await flushPromises()
    const onlyMe = wrapper.get('[data-action="visibility-only-me"]')
    await onlyMe.trigger('click')
    await flushPromises()
    const exposed = wrapper.vm as unknown as { validateRequired: () => boolean }
    expect(exposed.validateRequired()).toBe(true)
    expect(wrapper.findAll('[data-testid="visibility-chosen-user"]')).toHaveLength(1)
    expect(wrapper.get('[data-action="visibility-only-me"]').attributes('disabled')).toBeDefined()
  })

  it('detail: 不显示「只给我试用」', async () => {
    vi.spyOn(adminApi, 'getAgentAccess').mockResolvedValue(accessFixture())
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.find('[data-action="visibility-only-me"]').exists()).toBe(false)
  })

  it('embedded: with visibility set, saves without confirmation', async () => {
    vi.spyOn(adminApi, 'getAgentAccess').mockResolvedValue(accessFixture())
    vi.spyOn(adminApi, 'updateAgentAccess').mockResolvedValue(accessFixture())
    const confirm = vi.spyOn(ElMessageBox, 'confirm')
    const wrapper = mountPanel(true)
    await flushPromises()
    const exposed = wrapper.vm as unknown as { validateRequired: () => boolean; save: (options?: { confirm?: boolean }) => Promise<boolean> }
    expect(exposed.validateRequired()).toBe(true)
    await wrapper.get('[data-action="approve-all-capabilities"]').trigger('click')
    await expect(exposed.save({ confirm: false })).resolves.toBe(true)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('detail: choosing specific departments and people with none picked blocks saving', async () => {
    vi.spyOn(adminApi, 'getAgentAccess').mockResolvedValue(accessFixture())
    const update = vi.spyOn(adminApi, 'updateAgentAccess')
    const wrapper = mountPanel()
    await flushPromises()
    const form = (wrapper.vm.$ as unknown as { setupState: { form: { visibility: { all: boolean; departments: unknown[]; userIds: string[] } } } }).setupState.form
    form.visibility = { all: false, departments: [], userIds: [] }
    await flushPromises()
    expect(wrapper.get('[data-action="save-agent-access"]').attributes('disabled')).toBeDefined()
    await expect((wrapper.vm as unknown as { save: () => Promise<boolean> }).save()).resolves.toBe(false)
    expect(update).not.toHaveBeenCalled()
  })
})
