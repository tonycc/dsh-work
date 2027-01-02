/**
 * DSH 会话日志的文件名：旧版为 `session.jsonl`，0.4 起按日志格式版本命名（`session.v4.jsonl`）。
 * 同一会话目录有多个版本时只取最高版本：低版本是迁移前的旧内容，一起读会重复计数。
 */
export function selectSessionLog(fileNames: readonly string[]): string | undefined {
  let selected: { name: string; version: number } | undefined
  for (const name of fileNames) {
    const match = /^session(?:\.v(\d+))?\.jsonl$/.exec(name)
    if (!match) continue
    const version = Number(match[1] ?? 0)
    if (!selected || version > selected.version) selected = { name, version }
  }
  return selected?.name
}
