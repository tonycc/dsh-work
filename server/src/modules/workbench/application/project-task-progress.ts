import { markdownToPlainText } from './conversation-targets.ts'

/** 自动写入的当前进展最长字数（超出截断）。 */
const AUTO_PROGRESS_MAX = 80

/**
 * 从 Agent 的最终回复取首句作为任务的当前进展：转成纯文本（去掉 Markdown 与代码块），取第一个非空行的
 * 第一句，过长截断。以“无变化”开头的回复（定时执行没有新情况）不更新进展，返回 null。
 */
export function progressFromReply(reply: string): string | null {
  const withoutCode = reply.replace(/(```|~~~)[\s\S]*?\1/g, '\n')
  const line = markdownToPlainText(withoutCode).split('\n').map(item => item.replace(/\s+/g, ' ').trim()).find(Boolean)
  if (!line || line.startsWith('无变化')) return null
  const sentence = (line.match(/^.*?[。！？!?；;]/)?.[0] ?? line).replace(/[；;]$/, '').trim()
  if (!sentence) return null
  return sentence.length > AUTO_PROGRESS_MAX ? `${sentence.slice(0, AUTO_PROGRESS_MAX - 1)}…` : sentence
}
