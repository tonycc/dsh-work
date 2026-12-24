import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useSendLock } from './useSendLock'

describe('useSendLock', () => {
  it('blocks repeats for one conversation without blocking another, and unlocks after failure', async () => {
    const target = ref('a')
    const { sending, sendOnce } = useSendLock(() => target.value)
    let fail!: (cause: Error) => void
    const first = sendOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    const repeat = vi.fn(async () => undefined)
    await sendOnce(repeat)
    expect(repeat).not.toHaveBeenCalled()
    expect(sending.value).toBe(true)

    target.value = 'b'
    expect(sending.value).toBe(false)
    await sendOnce(repeat)
    expect(repeat).toHaveBeenCalledTimes(1)

    target.value = 'a'
    expect(sending.value).toBe(true)
    fail(new Error('上传失败'))
    await expect(first).rejects.toThrow('上传失败')
    expect(sending.value).toBe(false)
    await sendOnce(repeat)
    expect(repeat).toHaveBeenCalledTimes(2)
  })
})
