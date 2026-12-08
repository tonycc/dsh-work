<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'

import { AGENT_DRAFT_BOUNDS, emptyAgentDraftForm, ensureAgentLimits, initialSoul, validateAgentDraft } from '@/composables/use-agent-draft'
import { useAuthStore } from '@/stores/auth'
import { useContentStore } from '@/stores/content'
import type { AgentDefinition } from '@/types/domain'

const emit = defineEmits<{ created: [agent: AgentDefinition] }>()
const open = defineModel<boolean>({ default: false })

const authStore = useAuthStore()
const contentStore = useContentStore()
const saving = ref(false)
const attempted = ref(false)
const form = reactive({ name: '', description: '' })

const errors = computed(() => {
  if (!attempted.value) return {}
  const all = validateAgentDraft({ ...emptyAgentDraftForm(), ...form, systemPrompt: initialSoul(form.name, form.description) })
  return { name: all.name, description: all.description }
})

watch(open, value => {
  if (!value) return
  void ensureAgentLimits()
  Object.assign(form, { name: '', description: '' })
  attempted.value = false
})

function createAgentId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return `agent-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
}

async function create() {
  attempted.value = true
  if (Object.values(errors.value).some(Boolean)) return
  saving.value = true
  try {
    // 能力开关按字段平铺提交（与保存草稿一致），不带表单内部的 capabilities 映射。
    const { capabilities, ...defaults } = emptyAgentDraftForm()
    const agent = await contentStore.createAgentDraft({
      ...defaults,
      ...capabilities,
      id: createAgentId(),
      name: form.name.trim(),
      description: form.description.trim(),
      systemPrompt: initialSoul(form.name, form.description),
      owner: authStore.user.name,
      department: authStore.user.department,
      changeSummary: '创建 Agent 初始版本',
    })
    open.value = false
    emit('created', agent)
  } catch (cause) {
    ElMessage.error(cause instanceof Error ? cause.message : 'Agent 创建失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog v-model="open" title="创建 Agent" width="min(560px, calc(100vw - 32px))" :close-on-click-modal="false" destroy-on-close>
    <el-form label-position="top" @submit.prevent="create">
      <el-form-item label="Agent 名称" :error="errors.name" required>
        <el-input v-model="form.name" :maxlength="AGENT_DRAFT_BOUNDS.name.max" show-word-limit placeholder="例如：质量异常分析助手" />
      </el-form-item>
      <el-form-item label="Agent 说明" :error="errors.description" required>
        <el-input v-model="form.description" type="textarea" :rows="3" :maxlength="AGENT_DRAFT_BOUNDS.description.max" show-word-limit placeholder="说明这个 Agent 面向谁、能够解决什么问题" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="open = false">取消</el-button>
      <el-button type="primary" :loading="saving" data-action="confirm-create-agent" @click="create">创建并开始配置</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
:deep(.el-form-item__label) { color: var(--color-text-heading); font-weight: var(--font-weight-title); }
</style>
