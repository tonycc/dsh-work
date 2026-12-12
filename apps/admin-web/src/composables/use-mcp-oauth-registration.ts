import { computed, reactive, ref, watch } from 'vue'

import { adminApi } from '@/api/client'
import type { McpOAuthInspection } from '@/types/domain'

/** 登记员工 OAuth 的连接器：检查授权方式的结果与之后填写的内容；改了地址须重新检查。 */
export function useMcpOAuthRegistration(endpoint: () => string) {
  const inspecting = ref(false)
  const inspection = ref<McpOAuthInspection | null>(null)
  const error = ref<{ title: string; description: string } | null>(null)
  const form = reactive({ scopes: [] as string[], clientId: '', clientSecret: '' })
  const ready = computed(() => {
    if (!inspection.value) return false
    if (inspection.value.scopes.length && !form.scopes.length) return false
    return inspection.value.registration === 'dynamic' || Boolean(form.clientId.trim() && form.clientSecret.trim())
  })
  let current = 0

  function reset() {
    current += 1
    inspecting.value = false
    inspection.value = null
    error.value = null
    Object.assign(form, { scopes: [], clientId: '', clientSecret: '' })
  }

  watch(() => endpoint().trim(), reset)

  async function inspect() {
    const target = endpoint().trim()
    if (!target) return
    reset()
    const request = current
    inspecting.value = true
    try {
      const result = await adminApi.inspectMcpOAuth(target)
      if (request !== current) return
      inspection.value = result
      form.scopes = [...result.scopes]
    } catch (cause) {
      if (request !== current) return
      const code = cause instanceof Error && 'code' in cause ? String(cause.code) : ''
      error.value = {
        title: cause instanceof Error ? cause.message : '检查授权方式失败',
        description: code === 'MCP_OAUTH_UNSUPPORTED' ? '请核对地址；服务不支持 OAuth 时选“员工个人 Token”。'
          : code === 'MCP_OAUTH_UNREACHABLE' ? '请确认平台服务器能访问该服务，稍后重试。' : '',
      }
    } finally {
      if (request === current) inspecting.value = false
    }
  }

  function payload() {
    const { registration } = inspection.value!
    return {
      registration, scopes: [...form.scopes],
      ...(registration === 'manual' ? { clientId: form.clientId.trim(), clientSecret: form.clientSecret.trim() } : {}),
    }
  }

  return { inspecting, inspection, error, form, ready, inspect, reset, payload }
}
