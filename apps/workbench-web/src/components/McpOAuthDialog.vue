<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { WorkbenchApiError, workbenchApi } from '@/api/client'
import type { McpAuthorizationFailure, McpUserConnection } from '@/types/domain'
import { mcpAuthorizationReason } from '@/utils/mcp-authorization'

/**
 * 员工 OAuth 的授权窗口（UA14）：在新标签页打开提供方的授权页，本页停在原处，按授权请求轮询结果后自动更新。
 * 不依赖标签页间通信：发起与回调固定在员工端默认入口，可能与本页不同源。
 */
const props = defineProps<{ connection: McpUserConnection }>()
const visible = defineModel<boolean>({ required: true })
const emit = defineEmits<{ saved: [connections: McpUserConnection[]] }>()

const POLL_INTERVAL_MS = 2_000

const opening = ref(false)
const waiting = ref(false)
const error = ref('')
/** 本次打开窗口后创建的授权请求。重新打开授权页后，员工仍可能在前一个标签页完成。 */
let requests: string[] = []
let tab: Window | null = null
let timer: number | undefined
let checking = false

function reset() {
  window.clearTimeout(timer)
  requests = []
  opening.value = false
  waiting.value = false
}

watch(visible, open => {
  reset()
  error.value = ''
  if (open) tab = null
})

function cancel() {
  // 授权成功后窗口退场时 el-dialog 会再发一次关闭：不能因此关掉员工正在看的结果页。
  if (!visible.value) return
  tab?.close()
  visible.value = false
}

async function authorize() {
  if (opening.value) return
  error.value = ''
  // 必须在点击的同步过程中打开：等接口返回后再打开会被浏览器拦截。
  const next = window.open('', '_blank')
  if (!next) {
    error.value = '浏览器拦截了新标签页，请允许本网站打开新标签页后重试。'
    return
  }
  // 提供方的页面不能反过来操作本页。
  next.opener = null
  tab?.close()
  tab = next
  opening.value = true
  try {
    const request = await workbenchApi.createMcpAuthorization(props.connection.connectorId)
    if (!visible.value || tab !== next) {
      next.close()
      return
    }
    requests.push(request.id)
    next.location.replace(new URL(request.startUrl, window.location.origin).href)
    waiting.value = true
    schedule()
  } catch (cause) {
    next.close()
    waiting.value = false
    error.value = cause instanceof Error ? cause.message : '暂时不能授权，请稍后重试'
  } finally {
    opening.value = false
  }
}

function fail(reason: McpAuthorizationFailure) {
  reset()
  error.value = mcpAuthorizationReason(reason, props.connection.name)
}

function schedule() {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => void check(), POLL_INTERVAL_MS)
}

async function check() {
  if (!waiting.value || checking) return
  checking = true
  const current = [...requests]
  try {
    const statuses = (await Promise.all(current.map(id => workbenchApi.getMcpAuthorization(id)))).map(item => item.status)
    if (statuses.includes('authorized')) {
      const connections = await workbenchApi.listMcpConnections()
      if (!waiting.value) return
      visible.value = false
      emit('saved', connections)
      return
    }
    const latest = statuses.at(-1)
    if (waiting.value && current.length === requests.length && latest && latest !== 'pending' && latest !== 'authorized') {
      fail(latest)
    }
  } catch (cause) {
    // 管理员删除了 Connector，授权请求随之删除；其他错误只是暂时查不到，下次再查。
    if (waiting.value && cause instanceof WorkbenchApiError && cause.status === 404) fail('connector_changed')
  } finally {
    checking = false
    if (waiting.value) schedule()
  }
}

/** 切回本页时立即查一次：后台标签页的定时器会被浏览器放慢。 */
function onReturn() {
  if (document.visibilityState === 'visible') void check()
}

onMounted(() => {
  window.addEventListener('focus', onReturn)
  document.addEventListener('visibilitychange', onReturn)
})
onBeforeUnmount(() => {
  window.removeEventListener('focus', onReturn)
  document.removeEventListener('visibilitychange', onReturn)
  reset()
})
</script>

<template>
  <el-dialog
    :model-value="visible"
    :title="`授权 ${connection.name}`"
    width="min(480px, calc(100vw - 32px))"
    append-to-body
    :close-on-click-modal="false"
    @update:model-value="cancel"
  >
    <div class="mcp-oauth">
      <p v-if="connection.agents.length">授权后，{{ connection.agents.join('、') }} 能以你的身份做你在 {{ connection.name }} 中能做的事。</p>
      <p v-if="waiting" role="status">请在新标签页中完成授权。</p>
      <p v-if="error" class="mcp-oauth__error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <el-button @click="cancel">取消</el-button>
      <el-button type="primary" :loading="opening" @click="authorize">{{ waiting ? '重新打开授权页' : `前往 ${connection.name} 授权` }}</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.mcp-oauth { display: grid; gap: 14px; color: var(--dsh-color-text); font-size: var(--dsh-font-size-caption); line-height: 1.7; }
.mcp-oauth p { margin: 0; overflow-wrap: anywhere; }
.mcp-oauth .mcp-oauth__error { color: var(--dsh-color-danger); }
</style>
