import ElementPlus from 'element-plus'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { workbenchApi } from '@/api/client'
import KnowledgeDocumentPreview from '@/components/KnowledgeDocumentPreview.vue'
import type { KnowledgeBase, KnowledgeDocument } from '@/types/knowledge'
import KnowledgeBaseDetailView from './KnowledgeBaseDetailView.vue'

const base: KnowledgeBase = {
  id: 'kb-1', name: '行政制度', description: '', ownerDepartmentId: 'd-1', ownerDepartmentName: '行政部',
  canManageDocuments: false, canManageBase: false, documentCount: 1, processingCount: 0, updatedAt: null, grants: [],
}
const document: KnowledgeDocument = {
  id: 'doc-1', title: '员工休假管理办法', fileName: 'leave.md', fileSize: 10, status: 'completed', errorMessage: null, uploadedBy: null, updatedAt: null,
}

afterEach(() => vi.restoreAllMocks())

describe('知识库详情', () => {
  it('点“预览”打开文档内容，可以关闭', async () => {
    vi.spyOn(workbenchApi, 'getKnowledgeBase').mockResolvedValue(base)
    vi.spyOn(workbenchApi, 'listKnowledgeDocuments').mockResolvedValue({ items: [document], total: 1, page: 1, pageSize: 20 })
    const preview = vi.spyOn(workbenchApi, 'previewKnowledgeDocument').mockResolvedValue({ text: '未休完的年假可以顺延', truncated: false })
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/knowledge/:id', component: KnowledgeBaseDetailView }, { path: '/:path(.*)', component: { template: '<div />' } },
    ] })
    await router.push('/knowledge/kb-1')
    const wrapper = mount(KnowledgeBaseDetailView, { global: { plugins: [ElementPlus, router], stubs: { transition: false } }, attachTo: window.document.body })
    await flushPromises()

    await wrapper.findAll('button').find(button => button.text() === '预览')!.trigger('click')
    await flushPromises()
    expect(preview).toHaveBeenCalledWith('kb-1', 'doc-1')
    const dialog = window.document.body.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).toContain('员工休假管理办法')
    expect(dialog.textContent).toContain('未休完的年假可以顺延')
    dialog.querySelector<HTMLButtonElement>('.el-dialog__headerbtn')!.click()
    await flushPromises()
    expect(wrapper.getComponent(KnowledgeDocumentPreview).props('preview')).toBeNull()
    wrapper.unmount()
  })
})
