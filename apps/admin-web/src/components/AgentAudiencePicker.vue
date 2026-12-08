<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import { adminApi } from '@/api/client'
import type { AgentAccessRoleOption, AgentAudiencePreview } from '@/types/domain'

/**
 * 可见角色选择：角色多（例如二十多个部门角色）时也能快速找到并核对。
 * 左侧可搜索、可整批勾选；右侧列出已选；下方实时显示覆盖的员工人数与“你本人是否在内”，
 * 避免只勾了普通员工、管理员自己在员工端看不到的情况。
 */
const props = defineProps<{
  agentId: string
  roleOptions: AgentAccessRoleOption[]
  actorRoleIds?: string[]
  disabled?: boolean
}>()
const selected = defineModel<string[]>({ required: true })

const query = ref('')
const preview = ref<AgentAudiencePreview>()
const previewFailed = ref(false)

function selectable(role: AgentAccessRoleOption) {
  return role.status === 'active' || selected.value.includes(role.id)
}
function roleLabel(role: AgentAccessRoleOption) {
  return role.status === 'active' ? role.name : `${role.name}（已停用）`
}

const matches = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return props.roleOptions.filter(role => !keyword || role.name.toLowerCase().includes(keyword))
})
const selectableMatches = computed(() => matches.value.filter(role => role.status === 'active'))
const selectedRoles = computed(() => selected.value.map(id =>
  props.roleOptions.find(role => role.id === id) ?? { id, name: id, status: 'disabled' as const }))
const actorActiveRoleIds = computed(() => (props.actorRoleIds ?? [])
  .filter(id => props.roleOptions.some(role => role.id === id && role.status === 'active')))
const actorMissing = computed(() => actorActiveRoleIds.value.length > 0
  && !actorActiveRoleIds.value.some(id => selected.value.includes(id)))

function setSelected(ids: string[]) {
  selected.value = [...new Set(ids)].sort()
}
function toggle(id: string, checked: boolean) {
  setSelected(checked ? [...selected.value, id] : selected.value.filter(item => item !== id))
}
function selectMatches() {
  setSelected([...selected.value, ...selectableMatches.value.map(role => role.id)])
}
function addMine() {
  setSelected([...selected.value, ...actorActiveRoleIds.value])
}

const summary = computed(() => {
  if (!selected.value.length) return { type: 'warning', text: '还没有选择，发布后任何员工都看不到它' }
  if (!preview.value) return { type: 'info', text: previewFailed.value ? `已选 ${selected.value.length} 个角色` : '正在计算可用人数…' }
  const { userCount, includesActor } = preview.value
  return includesActor
    ? { type: 'success', text: `${userCount} 人可以使用，包含你` }
    : { type: 'warning', text: `${userCount} 人可以使用，不包含你：发布后你在员工端看不到它` }
})

let timer: ReturnType<typeof setTimeout> | undefined
let requestId = 0
watch(() => [props.agentId, selected.value.join('\n')], () => {
  clearTimeout(timer)
  preview.value = undefined
  previewFailed.value = false
  if (!selected.value.length || !props.agentId) return
  const ids = [...selected.value]
  const current = ++requestId
  timer = setTimeout(async () => {
    try {
      const result = await adminApi.previewAgentAudience(props.agentId, ids)
      if (current === requestId) preview.value = result
    } catch {
      if (current === requestId) previewFailed.value = true
    }
  }, 250)
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div class="audience-picker">
    <div class="audience-picker__panes">
      <div class="audience-picker__pane">
        <div class="audience-picker__toolbar">
          <el-input v-model="query" clearable placeholder="搜索角色，例如：销售" aria-label="搜索可见角色" :disabled="disabled" />
          <el-button link type="primary" :disabled="disabled || !selectableMatches.length" data-action="select-matching-roles" @click="selectMatches">全选结果（{{ selectableMatches.length }}）</el-button>
        </div>
        <ul class="audience-picker__list" aria-label="可选角色">
          <li v-for="role in matches" :key="role.id">
            <el-checkbox
              :model-value="selected.includes(role.id)"
              :disabled="disabled || !selectable(role)"
              @update:model-value="(value: string | number | boolean) => toggle(role.id, value === true)"
            >{{ roleLabel(role) }}</el-checkbox>
            <span v-if="role.memberCount !== undefined" class="audience-picker__count">{{ role.memberCount }} 人</span>
          </li>
          <li v-if="!matches.length" class="audience-picker__empty">没有匹配的角色</li>
        </ul>
      </div>
      <div class="audience-picker__pane">
        <div class="audience-picker__toolbar">
          <strong>已选 {{ selected.length }} 个</strong>
          <el-button v-if="actorMissing" link type="primary" :disabled="disabled" data-action="add-my-roles" @click="addMine">加上我的角色</el-button>
          <el-button link type="primary" :disabled="disabled || !selected.length" @click="setSelected([])">清空</el-button>
        </div>
        <div class="audience-picker__selected" role="list" aria-label="已选角色">
          <el-tag v-for="role in selectedRoles" :key="role.id" role="listitem" :closable="!disabled" effect="plain" @close="toggle(role.id, false)">{{ roleLabel(role) }}</el-tag>
        </div>
      </div>
    </div>
    <p class="audience-picker__summary" :class="`audience-picker__summary--${summary.type}`" role="status" aria-live="polite" data-testid="audience-summary">{{ summary.text }}</p>
  </div>
</template>

<style scoped>
.audience-picker { display: grid; width: 100%; gap: 8px; }
.audience-picker__panes { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 10px; }
.audience-picker__pane { display: flex; min-width: 0; flex-direction: column; border: 1px solid var(--color-border); border-radius: var(--radius-button); }
.audience-picker__toolbar { display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 6px 10px; border-bottom: 1px solid var(--color-border); }
.audience-picker__toolbar strong { margin-right: auto; color: var(--color-text-heading); font-size: var(--font-size-caption); }
.audience-picker__list { height: 240px; margin: 0; padding: 4px 10px; overflow-y: auto; list-style: none; }
.audience-picker__list li { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 34px; }
.audience-picker__count { color: var(--color-text-muted); font-size: var(--font-size-badge); }
.audience-picker__empty { color: var(--color-text-muted); font-size: var(--font-size-caption); }
.audience-picker__selected { display: flex; height: 240px; flex-wrap: wrap; align-content: flex-start; gap: 6px; padding: 8px 10px; overflow-y: auto; }
.audience-picker__summary { margin: 0; padding: 8px 12px; border-radius: var(--radius-button); font-size: var(--font-size-caption); line-height: 1.6; }
.audience-picker__summary--success { color: var(--color-success-strong); background: var(--color-success-light); }
.audience-picker__summary--warning { color: var(--color-warning-strong); background: var(--color-warning-light); }
.audience-picker__summary--info { color: var(--color-text-secondary); background: var(--color-bg-subtle); }
@media (max-width: 760px) { .audience-picker__panes { grid-template-columns: 1fr; } .audience-picker__list, .audience-picker__selected { height: 200px; } }
</style>
