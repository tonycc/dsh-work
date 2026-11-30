import { nextTick, onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'

import { isDingTalkContainer, setContainerTitle } from '@/container/dingtalk'

/**
 * 钉钉内的对话页不显示页内对话头，标题交给钉钉导航栏（钉钉接入方案 4.3 容器适配）：
 * 页面打开期间把导航栏标题与 document.title 设为对话对象的名称（AI 同事或群组），
 * 路由的 afterEach 每次导航都会改回通用标题，所以导航后再设一次。钉钉外不做任何事。
 */
export function useContainerPageTitle(title: () => string | undefined) {
  if (!isDingTalkContainer()) return
  const router = useRouter()

  function apply() {
    const value = title()?.trim()
    if (!value) return
    document.title = `${value} · dsh-work`
    setContainerTitle(value)
  }

  watch(title, apply, { immediate: true })
  const stop = router.afterEach(() => void nextTick(apply))
  onBeforeUnmount(stop)
}
