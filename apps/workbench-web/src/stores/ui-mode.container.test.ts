import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useUiModeStore } from './ui-mode'

const api = vi.hoisted(() => ({ getPreferences: vi.fn(), updatePreferences: vi.fn() }))
vi.mock('../api/client', () => ({ workbenchApi: api }))

// 钉钉接入方案 DT25：在钉钉容器内一律使用协作模式，不读取、不修改员工保存的模式偏好。
describe('UI mode inside the DingTalk container', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone) AliApp(DingTalk/7.6.0) DingTalk(7.6.0)' })
    setActivePinia(createPinia())
    api.getPreferences.mockReset()
    api.updatePreferences.mockReset()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('always uses collaboration mode without reading or saving the preference', async () => {
    api.getPreferences.mockResolvedValue({ uiMode: 'work', updatedAt: null })
    const store = useUiModeStore()
    expect(store.containerLocked).toBe(true)
    await store.ensureLoaded('U1')
    expect(store.mode).toBe('collab')
    expect(api.getPreferences).not.toHaveBeenCalled()
    expect(await store.setMode('work')).toBe(false)
    expect(store.mode).toBe('collab')
    expect(api.updatePreferences).not.toHaveBeenCalled()
  })

  it('keeps the saved preference outside the container', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh) Chrome/130' })
    setActivePinia(createPinia())
    expect(useUiModeStore().containerLocked).toBe(false)
  })
})

// 移动端方案 M0：Android App 的 WebView 与钉钉容器一样锁定协作模式。
describe('UI mode inside the Android App', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('locks collaboration mode for the DshWorkAndroid user agent', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 14; wv) Chrome/130 Mobile DshWorkAndroid/0.1.0' })
    setActivePinia(createPinia())
    api.getPreferences.mockReset()
    api.getPreferences.mockResolvedValue({ uiMode: 'work', updatedAt: null })
    const store = useUiModeStore()
    expect(store.containerLocked).toBe(true)
    await store.ensureLoaded('U1')
    expect(store.mode).toBe('collab')
    expect(api.getPreferences).not.toHaveBeenCalled()
  })
})

// 浏览器窄屏（手机浏览器）与钉钉窄屏是同一套界面：同样固定协作模式，不改偏好，变宽后回到偏好。
describe('UI mode on a narrow browser screen', () => {
  afterEach(() => vi.unstubAllGlobals())

  function stubScreen(initiallyNarrow: boolean) {
    const listeners: ((event: { matches: boolean }) => void)[] = []
    const list = { matches: initiallyNarrow, addEventListener: (_: string, listener: (event: { matches: boolean }) => void) => listeners.push(listener) }
    vi.stubGlobal('matchMedia', vi.fn((query: string) => {
      expect(query).toBe('(max-width: 820px)')
      return list
    }))
    return (narrow: boolean) => listeners.forEach(listener => listener({ matches: narrow }))
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
    api.getPreferences.mockReset()
    api.updatePreferences.mockReset()
  })

  it('locks collaboration mode without waiting for or changing the saved preference', async () => {
    stubScreen(true)
    api.getPreferences.mockReturnValue(new Promise(() => {}))
    const store = useUiModeStore()
    expect(store.containerLocked).toBe(false)
    expect(store.locked).toBe(true)
    // 本设备没有缓存时也不阻塞首个导航。
    await store.ensureLoaded('U1')
    expect(store.mode).toBe('collab')
    expect(api.getPreferences).toHaveBeenCalledTimes(1)
    expect(await store.setMode('work')).toBe(false)
    expect(store.mode).toBe('collab')
    expect(api.updatePreferences).not.toHaveBeenCalled()
  })

  it('returns to the saved preference when the window gets wide again', async () => {
    const resize = stubScreen(true)
    api.getPreferences.mockResolvedValue({ uiMode: 'work', updatedAt: null })
    const store = useUiModeStore()
    await store.ensureLoaded('U1')
    await Promise.resolve()
    expect(store.mode).toBe('collab')
    resize(false)
    expect(store.locked).toBe(false)
    expect(store.mode).toBe('work')
    resize(true)
    expect(store.mode).toBe('collab')
  })
})
