import ElementPlus from 'element-plus'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { workbenchApi } from '@/api/client'
import RunComposer from '@/components/conversation/RunComposer.vue'
import type { PersonalFile } from '@/types/domain'
import MyFilesPicker from './MyFilesPicker.vue'

function file(id: string, overrides: Partial<PersonalFile> = {}): PersonalFile {
  return {
    id, name: `${id}.pdf`, type: 'PDF', size: '12 KB', createdAt: '2026-12-16T02:00:00.000Z', source: 'material',
    sessionId: null, sourceSessionState: null, artifactId: null, version: null, scanStatus: 'clean', parseStatus: 'succeeded',
    canDownload: true, canReference: true, removable: true, ...overrides,
  }
}

async function mountPicker(items: PersonalFile[], props: { remaining: number; referencedIds: string[] }) {
  const list = vi.spyOn(workbenchApi, 'listPersonalFiles').mockResolvedValue({ items, nextCursor: null })
  const wrapper = mount(MyFilesPicker, {
    props: { open: true, ...props },
    global: { plugins: [ElementPlus], stubs: { teleport: true } },
  })
  await flushPromises()
  return { wrapper, list }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('对话中“从我的文件选择”', () => {
  it('only allows referable files within the remaining quota and emits them as references', async () => {
    const { wrapper } = await mountPicker([
      file('制度'),
      file('成果', { source: 'artifact', version: 2, name: '分析.xlsx' }),
      file('扫描件', { parseStatus: 'failed', canReference: false }),
      file('检查中', { scanStatus: 'pending', canReference: false }),
      file('已引用'),
    ], { remaining: 1, referencedIds: ['已引用'] })

    const rows = wrapper.findAll('li')
    const box = (index: number) => rows[index]!.get<HTMLInputElement>('input[type="checkbox"]')
    expect(rows[1]!.text()).toContain('生成成果 · V2')
    expect(rows[2]!.text()).toContain('解析失败')
    expect(rows[3]!.text()).toContain('安全检查中')
    expect(box(2).element.disabled).toBe(true)
    expect(box(3).element.disabled).toBe(true)
    expect(box(4).element.checked).toBe(true)
    expect(box(4).element.disabled).toBe(true)

    await box(1).trigger('change')
    // 只剩 1 个名额：选中一个后，其余可引用文件也不能再选。
    expect(box(0).element.disabled).toBe(true)
    expect(wrapper.text()).toContain('2 / 2')

    await wrapper.findAll('button').find(item => item.text() === '添加')!.trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([[[{ fileId: '成果', name: '分析.xlsx', version: 2 }]]])
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  it('filters by source and keyword', async () => {
    vi.useFakeTimers()
    const { wrapper, list } = await mountPicker([file('a')], { remaining: 5, referencedIds: [] })
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'all', query: undefined }))

    await wrapper.findAll('button').find(item => item.text() === '对话附件')!.trigger('click')
    await flushPromises()
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'attachment' }))

    await wrapper.get('input[type="search"]').setValue('报销')
    await vi.advanceTimersByTimeAsync(300)
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'attachment', query: '报销' }))
  })
})

describe('输入框上方的引用文件', () => {
  it('shows the version only for generated results', () => {
    const wrapper = mount(RunComposer, {
      props: { referencedArtifacts: [{ fileId: 'a', name: '分析.xlsx', version: 2 }, { fileId: 'b', name: '制度.pdf', version: null }] },
      global: { plugins: [ElementPlus], stubs: { TaskComposer: true } },
    })
    const tags = wrapper.get('[data-testid="referenced-artifacts"]').text()
    expect(tags).toContain('分析.xlsx · V2')
    expect(tags).toContain('制度.pdf')
    expect(tags).not.toContain('制度.pdf · V')
  })
})
