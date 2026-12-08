import ElementPlus from 'element-plus'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import AgentAudiencePicker from './AgentAudiencePicker.vue'
import { adminApi } from '../api/client'
import type { AgentAccessRoleOption } from '../types/domain'

const departments = ['质量部', '生产一部', '生产二部', '采购部', '华东区销售', '华南区销售', '华北区销售', '研发部', '财务部', '人事部',
  '行政部', '法务部', 'IT 部', '市场部', '客服部', '仓储物流部', '设备部', '安环部', '计划部', '工艺部', '海外事业部']
const roleOptions: AgentAccessRoleOption[] = [
  ...departments.map((name, index) => ({ id: `role-dept-${index}`, name: `${name}员工`, status: 'active' as const, memberCount: index + 3 })),
  { id: 'role-employee', name: '普通员工', status: 'active', memberCount: 120 },
  { id: 'role-platform-admin', name: '平台管理员', status: 'active', memberCount: 5 },
  { id: 'role-retired', name: '旧角色', status: 'disabled', memberCount: 0 },
]

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function mountPicker(initial: string[] = []) {
  const selected = ref(initial)
  const wrapper = mount(AgentAudiencePicker, {
    props: {
      agentId: 'agent-1', roleOptions, actorRoleIds: ['role-platform-admin'],
      modelValue: selected.value,
      'onUpdate:modelValue': (value: string[]) => { selected.value = value; void wrapper.setProps({ modelValue: value }) },
    },
    global: { plugins: [ElementPlus] },
  })
  return { wrapper, selected }
}

async function settle() {
  await vi.advanceTimersByTimeAsync(300)
  await flushPromises()
}

describe('AgentAudiencePicker', () => {
  it('finds roles by keyword among many departments and selects every match at once', async () => {
    const preview = vi.spyOn(adminApi, 'previewAgentAudience').mockResolvedValue({ userCount: 57, includesActor: false })
    const { wrapper, selected } = mountPicker()
    expect(wrapper.findAll('[aria-label="可选角色"] li')).toHaveLength(roleOptions.length)
    expect(wrapper.get('[data-testid="audience-summary"]').text()).toBe('还没有选择，发布后任何员工都看不到它')

    await wrapper.get('input[aria-label="搜索可见角色"]').setValue('销售')
    expect(wrapper.findAll('[aria-label="可选角色"] li').map(item => item.text())).toEqual([
      '华东区销售员工7 人', '华南区销售员工8 人', '华北区销售员工9 人',
    ])
    await wrapper.get('[data-action="select-matching-roles"]').trigger('click')
    expect(selected.value).toEqual(['role-dept-4', 'role-dept-5', 'role-dept-6'])
    expect(wrapper.get('[aria-label="已选角色"]').text()).toContain('华北区销售员工')

    await settle()
    expect(preview).toHaveBeenCalledWith('agent-1', ['role-dept-4', 'role-dept-5', 'role-dept-6'])
    // 不包含操作人本人时明确提示，并给出一键加上自己角色的入口。
    expect(wrapper.get('[data-testid="audience-summary"]').text()).toBe('57 人可以使用，不包含你：发布后你在员工端看不到它')
    preview.mockResolvedValue({ userCount: 62, includesActor: true })
    await wrapper.get('[data-action="add-my-roles"]').trigger('click')
    expect(selected.value).toContain('role-platform-admin')
    await settle()
    expect(wrapper.get('[data-testid="audience-summary"]').text()).toBe('62 人可以使用，包含你')
    expect(wrapper.find('[data-action="add-my-roles"]').exists()).toBe(false)
  })

  it('does not offer disabled roles for new selection and keeps the selection readable when the preview fails', async () => {
    vi.spyOn(adminApi, 'previewAgentAudience').mockRejectedValue(new Error('network'))
    const { wrapper } = mountPicker(['role-employee'])
    const retired = wrapper.findAll('[aria-label="可选角色"] li').find(item => item.text().includes('旧角色'))!
    expect(retired.get('input').attributes('disabled')).toBeDefined()
    await settle()
    expect(wrapper.get('[data-testid="audience-summary"]').text()).toBe('已选 1 个角色')
  })
})
