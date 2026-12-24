import { computed, reactive } from 'vue'

/**
 * 发送防重：附件上传与解析期间（可能数十秒）同一对话只提交一次。
 * 按对话加锁：页面在不同对话间复用组件，一个对话还在发送时不影响另一个。
 */
export function useSendLock(target: () => string) {
  const active = reactive(new Set<string>())
  const sending = computed(() => active.has(target()))

  async function sendOnce(send: () => Promise<unknown>) {
    const key = target()
    if (active.has(key)) return
    active.add(key)
    try {
      await send()
    } finally {
      active.delete(key)
    }
  }

  return { sending, sendOnce }
}
