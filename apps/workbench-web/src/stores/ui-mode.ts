import { computed, ref } from 'vue'
import { defineStore } from 'pinia'

import { workbenchApi } from '../api/client'
import { isInContainer, NARROW_SCREEN_QUERY } from '../container/host'
import type { UiMode } from '../types/domain'

const cachePrefix = 'dsh-work:ui-mode:'

/**
 * 员工端界面模式（项目空间方案 D18、D19）。
 *
 * 服务端偏好为准，跨设备一致；浏览器按账号缓存一份，只用于首屏直接渲染正确的壳层。
 * 有缓存时先用缓存、后台向服务端核对；本设备从未缓存时等待服务端（读取失败按缺省的
 * 工作模式）。切换等服务端保存成功后才生效，失败时保持原模式。
 *
 * 钉钉容器内一律使用协作模式（钉钉接入方案 DT25）：不读取、不修改员工保存的偏好，也不写本地缓存，
 * 回到桌面浏览器仍按偏好显示。Android App 的 WebView 同样锁定协作模式（移动端方案 M0）。
 *
 * 浏览器窄屏（≤820px，手机浏览器）与钉钉窄屏是同一套界面，同样固定协作模式：照常读取偏好（不阻塞首屏）、
 * 不修改偏好，窗口变宽后回到偏好；模式变化时 App.vue 把当前页换到对应地址。
 */
export const useUiModeStore = defineStore('workbench-ui-mode', () => {
  const containerLocked = isInContainer()
  const narrow = narrowScreen()
  /** 当前是否不允许切换模式（容器内，或浏览器窄屏）。 */
  const locked = computed(() => containerLocked || narrow.value)
  /** 本人保存的偏好（按缓存与服务端）；锁定时不显示、也不修改它。 */
  const preference = ref<UiMode>('work')
  const mode = computed<UiMode>({
    get: () => (locked.value ? 'collab' : preference.value),
    // 只供单测直接设定；界面切换走 setMode（先保存到服务端）。
    set: (value) => { preference.value = value },
  })
  const switching = ref(false)
  let userId: string | undefined
  // 本设备没有缓存时，首个导航等待服务端偏好，避免先渲染错误的壳层再跳转。
  let blockingLoad: Promise<void> | undefined
  // 每次本地确定模式（切换或换账号）都递增；迟到的服务端读取不得覆盖较新的结果。
  let revision = 0

  async function ensureLoaded(nextUserId: string) {
    if (containerLocked) {
      userId = nextUserId
      return
    }
    // 窄屏固定协作模式，偏好在后台读取，首个导航不必等它。
    if (userId === nextUserId) return narrow.value ? undefined : blockingLoad
    userId = nextUserId
    const current = ++revision
    const cached = readCache(nextUserId)
    preference.value = cached ?? 'work'
    const load = refresh(nextUserId, current)
    if (cached) return
    blockingLoad = load.finally(() => {
      if (current === revision) blockingLoad = undefined
    })
    return narrow.value ? undefined : blockingLoad
  }

  async function refresh(forUserId: string, current: number) {
    try {
      const preferences = await workbenchApi.getPreferences()
      if (current !== revision || forUserId !== userId) return
      preference.value = preferences.uiMode
      writeCache(forUserId, preferences.uiMode)
    } catch {
      // 偏好读取失败不阻断工作台：保留缓存或缺省的工作模式，下次进入时再核对。
    }
  }

  /** 保存为本人偏好；成功返回 true。界面与地址由壳层随 `mode` 变化切换。 */
  async function setMode(next: UiMode) {
    if (locked.value) return next === mode.value
    if (next === mode.value || switching.value) return next === mode.value
    switching.value = true
    const forUserId = userId
    try {
      const saved = await workbenchApi.updatePreferences({ uiMode: next })
      if (forUserId !== userId) return false
      revision++
      preference.value = saved.uiMode
      if (forUserId) writeCache(forUserId, saved.uiMode)
      return true
    } finally {
      switching.value = false
    }
  }

  return { mode, switching, containerLocked, locked, ensureLoaded, setMode }
})

/** 窄屏随窗口变化更新；没有 matchMedia 的环境（如单测）按宽屏。store 只建一次，监听不需要移除。 */
function narrowScreen() {
  const list = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(NARROW_SCREEN_QUERY) : null
  const matches = ref(list?.matches ?? false)
  list?.addEventListener?.('change', event => { matches.value = event.matches })
  return matches
}

function readCache(userId: string): UiMode | undefined {
  try {
    const value = window.localStorage.getItem(`${cachePrefix}${userId}`)
    return value === 'work' || value === 'collab' ? value : undefined
  } catch {
    return undefined
  }
}

function writeCache(userId: string, value: UiMode) {
  try {
    window.localStorage.setItem(`${cachePrefix}${userId}`, value)
  } catch {
    // 无法写本地缓存（隐私模式等）时只影响首屏，服务端偏好仍然生效。
  }
}
