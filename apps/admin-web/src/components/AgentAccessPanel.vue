<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import { adminApi } from '@/api/client'
import type { AgentAccess, AgentCapabilityItem, AgentRoutineSchedule, VisibilityInput } from '@/types/domain'
import VisibilityPicker from '@/components/VisibilityPicker.vue'
import { useAuthStore } from '@/stores/auth'
import { describeVisibility, emptyVisibilityInput, isEmptyVisibility, sameVisibility, toVisibilityInput, visibilityNarrowed } from '@/utils/visibility'

/**
 * Agent 的权限（RO-S2、RO-S3）：谁能用它（可见范围，按部门与人员）、它能用哪些能力（逐项批准）。
 * 都属于 Agent 而非版本，保存后立即生效，不需要重新验证。
 */
const props = defineProps<{
  agentId: string
  canManage: boolean
  /**
   * 嵌入草稿编辑流程的一步：不显示自己的保存按钮，由流程在“下一步”时调用 save 保存，
   * 避免同一页面出现两个前进/保存入口。
   */
  embedded?: boolean
}>()
const emit = defineEmits<{ updated: [access: AgentAccess] }>()

const access = ref<AgentAccess>()
const loading = ref(false)
const saving = ref(false)
const loadError = ref('')
const form = reactive({
  visibility: emptyVisibilityInput() as VisibilityInput,
  approved: [] as string[],
  principalStatus: 'active' as 'active' | 'disabled',
})

const authStore = useAuthStore()
/** 首次发布前可以先只给自己用：试用满意后再在详情页「权限」中放开。 */
const onlyMe = computed(() => !form.visibility.all && !form.visibility.departments.length
  && form.visibility.userIds.length === 1 && form.visibility.userIds[0] === authStore.user.id)
function useOnlyMe() {
  form.visibility = { all: false, departments: [], userIds: [authStore.user.id] }
}

const weekdayLabels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function sorted(values: string[]) {
  return [...values].sort()
}
function sameSet(left: string[], right: string[]) {
  return sorted(left).join('\n') === sorted(right).join('\n')
}
function approvedKeys(value: AgentAccess) {
  return value.capabilities.filter(item => item.approved).map(item => item.key)
}

const capabilities = computed(() => access.value?.capabilities ?? [])
const allApproved = computed(() => capabilities.value.every(item => form.approved.includes(item.key)))
function capabilityState(item: AgentCapabilityItem) {
  if (form.approved.includes(item.key)) return { text: '已批准', tone: 'approved' }
  return item.platformDefault ? { text: '未批准', tone: 'muted' } : { text: '待批准，暂不可用', tone: 'pending' }
}
function toggleCapability(key: string, value: boolean) {
  form.approved = value ? sorted([...new Set([...form.approved, key])]) : form.approved.filter(item => item !== key)
}
function approveAll() {
  form.approved = sorted(capabilities.value.map(item => item.key))
}

const dirty = computed(() => Boolean(access.value && (
  !sameVisibility(form.visibility, toVisibilityInput(access.value.visibility))
  || !sameSet(form.approved, approvedKeys(access.value))
  || form.principalStatus !== access.value.principalStatus
)))

/**
 * 草稿流程（embedded）：可见范围必填；能力由管理员逐项批准，不预填、不自动批准。
 */
const attempted = ref(false)
const requiredErrors = computed(() => ({
  visibility: isEmptyVisibility(form.visibility) ? '请选择谁能用它' : '',
}))
const complete = computed(() => !requiredErrors.value.visibility)

/** 前进到下一步前调用：缺必填项时显示字段错误并返回 false。 */
function validateRequired() {
  attempted.value = true
  return complete.value
}

function scheduleText(schedule: Partial<AgentRoutineSchedule>) {
  if (schedule.kind === 'daily') return `每天 ${schedule.timeOfDay ?? ''}`.trim()
  if (schedule.kind === 'weekly') {
    const days = (schedule.weekdays ?? []).map(day => weekdayLabels[day] ?? String(day)).join('、')
    return `每${days || '周'} ${schedule.timeOfDay ?? ''}`.trim()
  }
  if (schedule.kind === 'event') return `收到事件 ${schedule.eventType ?? ''} 时`.trim()
  return '手动触发时'
}

/** 权限总览：用一句话回答“谁可以请求、它能做什么、会主动做什么”。 */
const overview = computed(() => {
  const current = access.value
  if (!current) return []
  const lines: string[] = []
  lines.push(current.visibility.all || current.visibility.departments.length || current.visibility.users.length
    ? `${describeVisibility(current.visibility)}可以使用它`
    : '尚未设置谁能用它，员工暂时无法使用')
  const pending = current.capabilities.filter(item => !item.approved && !item.platformDefault).length
  if (pending) lines.push(`${pending} 项能力待批准，批准前不能执行`)
  for (const routine of current.routines) {
    lines.push(`${scheduleText(routine.schedule)}，向${routine.recipientName}交付「${routine.name}」${routine.status === 'active' ? '' : '（已暂停）'}`)
  }
  if (current.principalStatus !== 'active') lines.push('执行身份已停用，不能执行任何任务')
  return lines
})

function resetForm(value: AgentAccess) {
  form.visibility = toVisibilityInput(value.visibility)
  form.approved = sorted(approvedKeys(value))
  form.principalStatus = value.principalStatus
}

async function load() {
  const agentId = props.agentId
  if (!agentId) return
  loading.value = true
  loadError.value = ''
  try {
    const value = await adminApi.getAgentAccess(agentId)
    if (props.agentId !== agentId) return
    access.value = value
    resetForm(value)
  } catch (cause) {
    if (props.agentId !== agentId) return
    access.value = undefined
    loadError.value = cause instanceof Error ? cause.message : '无法读取权限'
  } finally {
    if (props.agentId === agentId) loading.value = false
  }
}

/**
 * 保存权限，返回是否已与服务端一致（没有修改也视为成功）。
 * confirm=false 用于草稿流程从未发布的 Agent：员工尚不可见，不再额外确认。
 */
async function save({ confirm = true }: { confirm?: boolean } = {}): Promise<boolean> {
  const current = access.value
  if (!current) return !loadError.value
  if (!dirty.value) return true
  if (saving.value || isEmptyVisibility(form.visibility)) return false
  const narrowing = approvedKeys(current).some(key => !form.approved.includes(key))
    || visibilityNarrowed(toVisibilityInput(current.visibility), form.visibility)
    || (current.principalStatus === 'active' && form.principalStatus === 'disabled')
  if (confirm) {
    try {
      await ElMessageBox.confirm(
        narrowing
          ? '保存后立即生效：撤销的能力或收窄的可见范围会阻止排队中和后续的执行。'
          : '保存后立即生效，不需要重新验证。',
        '确认更新权限？',
        { confirmButtonText: '确认更新', cancelButtonText: '取消', type: narrowing ? 'warning' : 'info' },
      )
    } catch {
      return false
    }
  }
  saving.value = true
  try {
    const updated = await adminApi.updateAgentAccess(current.agentId, {
      expectedRevision: current.revision,
      visibility: form.visibility,
      approvedCapabilities: capabilities.value.map(item => item.key).filter(key => form.approved.includes(key)),
      principalStatus: form.principalStatus,
    })
    access.value = updated
    resetForm(updated)
    emit('updated', updated)
    ElMessage.success('权限已更新')
    return true
  } catch (cause) {
    ElMessage.error(cause instanceof Error ? cause.message : '权限保存失败')
    // 修订冲突等失败后重新读取，避免基于过期数据继续编辑。
    await load()
    return false
  } finally {
    saving.value = false
  }
}

function discard() {
  if (access.value) resetForm(access.value)
}

watch(() => props.agentId, () => { void load() }, { immediate: true })
defineExpose({ reload: load, access, dirty, save, complete, validateRequired })
</script>

<template>
  <section class="agent-access" v-loading="loading" aria-label="权限">
    <el-alert v-if="loadError" type="error" :closable="false" :title="loadError">
      <el-button link type="primary" @click="load">重新读取</el-button>
    </el-alert>

    <template v-if="access">
      <div v-if="!embedded" class="agent-access__overview" data-testid="agent-access-overview">
        <ul><li v-for="line in overview" :key="line">{{ line }}</li></ul>
      </div>

      <el-form label-position="top" class="agent-access__form">
        <el-form-item :required="embedded" :error="(embedded ? attempted : dirty) ? requiredErrors.visibility : ''">
          <template #label>
            <span class="agent-access__cap-head">
              <span>谁能用它</span>
              <el-button v-if="embedded && canManage" link type="primary" :disabled="onlyMe || !authStore.initialized" data-action="visibility-only-me" @click="useOnlyMe">只给我试用</el-button>
            </span>
          </template>
          <VisibilityPicker v-model="form.visibility" :saved="access.visibility" :disabled="!canManage" label="谁能用它" audience />
        </el-form-item>
        <el-form-item>
          <template #label>
            <span class="agent-access__cap-head">
              <span>它能用哪些能力</span>
              <el-button v-if="canManage" link type="primary" :disabled="allApproved" data-action="approve-all-capabilities" @click="approveAll">全部批准</el-button>
            </span>
          </template>
          <ul class="agent-access__caps" aria-label="它能用哪些能力">
            <li v-for="item in capabilities" :key="item.key" data-testid="agent-capability">
              <span class="agent-access__cap-name">{{ item.label }}</span>
              <span class="agent-access__cap-state" :class="`is-${capabilityState(item).tone}`">{{ capabilityState(item).text }}</span>
              <el-checkbox :model-value="form.approved.includes(item.key)" :disabled="!canManage" :aria-label="`批准 ${item.label}`" @update:model-value="(value: unknown) => toggleCapability(item.key, Boolean(value))">批准</el-checkbox>
            </li>
          </ul>
        </el-form-item>
        <el-form-item v-if="!embedded" label="执行身份">
          <el-switch v-model="form.principalStatus" active-value="active" inactive-value="disabled" active-text="启用" inactive-text="停用" :disabled="!canManage" />
          <p class="field-help">紧急止损用：停用后它不能执行任何任务，排队中的执行也会被拒绝。日常上下线请用页头的“停用 Agent”。</p>
        </el-form-item>
      </el-form>

      <div v-if="canManage && !embedded" class="agent-access__actions">
        <el-button :disabled="!dirty || saving" @click="discard">放弃修改</el-button>
        <el-button type="primary" :loading="saving" :disabled="!dirty || Boolean(requiredErrors.visibility)" data-action="save-agent-access" @click="save()">保存</el-button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.agent-access { display: flex; flex-direction: column; gap: 18px; min-height: 80px; }
.agent-access__overview { padding: 14px 16px; border: 1px solid var(--color-border); border-radius: var(--radius-card); background: var(--color-bg-subtle); }
.agent-access__overview ul { margin: 0; padding-left: 18px; color: var(--color-text-primary); font-size: var(--font-size-caption); line-height: 1.75; }
.agent-access__form :deep(.el-select) { width: 100%; }
.field-help { margin: 6px 0 0; color: var(--color-text-muted); font-size: var(--font-size-badge); line-height: 1.5; }
.agent-access__actions { display: flex; justify-content: flex-end; gap: 10px; }
.agent-access__cap-head { display: inline-flex; align-items: center; gap: 12px; }
.agent-access__caps { width: 100%; margin: 0; padding: 0; list-style: none; border: 1px solid var(--color-border); border-radius: var(--radius-card); }
.agent-access__caps li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 16px; padding: 8px 14px; }
.agent-access__caps li + li { border-top: 1px solid var(--color-border); }
.agent-access__cap-name { color: var(--color-text-primary); overflow-wrap: anywhere; }
.agent-access__cap-state { font-size: var(--font-size-caption); }
.agent-access__cap-state.is-approved { color: var(--color-success); }
.agent-access__cap-state.is-pending { color: var(--color-danger); }
.agent-access__cap-state.is-muted { color: var(--color-text-muted); }
</style>
