import { createHash } from 'node:crypto'

/**
 * 项目空间 S2 项目档案的条目校验与摘要。档案与档案员已于 2026-12 下线（设计方案 14.5）；
 * 仅供 Manifest 编译器校验下线前已持久化、尚待恢复执行的 `project_context.archive`。纯函数。
 */
export const archiveLimits = {
  maxItems: 50,
  maxItemChars: 500,
} as const

/** 档案条目的规范化与校验：去首尾空白、拒绝空条目、超长、超量与重复。返回错误说明或条目。 */
export function normalizeArchiveItems(value: unknown): { items: string[] } | { error: string } {
  if (!Array.isArray(value)) return { error: '档案条目必须是数组' }
  if (value.length > archiveLimits.maxItems) return { error: `档案最多 ${archiveLimits.maxItems} 条` }
  const items: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') return { error: '档案条目必须是文本' }
    const text = entry.trim()
    if (!text) return { error: '档案条目不能为空' }
    if (text.length > archiveLimits.maxItemChars) return { error: `每条档案不超过 ${archiveLimits.maxItemChars} 字` }
    if (items.includes(text)) return { error: '档案中有重复条目' }
    items.push(text)
  }
  return { items }
}

/** Manifest 与审计使用的档案摘要：条目数组的规范 JSON 的 sha256。 */
export function archiveDigest(items: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(items)).digest('hex')
}
