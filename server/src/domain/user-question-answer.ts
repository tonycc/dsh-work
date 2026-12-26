import { requestInvalid } from './authorization-errors.ts'
import type { AgentUserQuestionItem, UserQuestionResponse } from './types.ts'

/** 每个问题的补充说明，以及“直接回复”记在卡片上的正文，最多这么多字。 */
export const answerNoteMaxChars = 500

/** 校验卡片作答：只认这组问题里的选项，单选最多一项；至少答一个问题，没有作答的问题不保留。 */
export function parseQuestionResponses(questions: AgentUserQuestionItem[], value: unknown): UserQuestionResponse[] {
  if (!Array.isArray(value)) throw requestInvalid('responses 必须是数组')
  const byId = new Map(questions.map(question => [question.id, question]))
  const responses = new Map<string, UserQuestionResponse>()
  for (const raw of value as unknown[]) {
    const item = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    const question = typeof item['id'] === 'string' ? byId.get(item['id']) : undefined
    if (!question || responses.has(question.id)) throw requestInvalid('作答的问题不存在或重复')
    const selected = item['selected'] ?? []
    const note = item['note'] ?? ''
    if (!Array.isArray(selected) || selected.some(label => typeof label !== 'string')) throw requestInvalid('selected 必须是选项文字数组')
    if (typeof note !== 'string') throw requestInvalid('note 必须是字符串')
    if (note.trim().length > answerNoteMaxChars) throw requestInvalid(`补充说明不超过 ${answerNoteMaxChars} 个字`)
    const labels = [...new Set(selected as string[])]
    if (labels.some(label => !question.options?.some(option => option.label === label))) throw requestInvalid('选中的选项不存在')
    if (labels.length > 1 && !question.multiSelect) throw requestInvalid('这个问题只能选一项')
    if (labels.length || note.trim()) responses.set(question.id, { id: question.id, selected: labels, note: note.trim() })
  }
  if (!responses.size) throw requestInvalid('请先选择或填写回答')
  return questions.flatMap(question => responses.get(question.id) ?? [])
}

/**
 * 交给 Agent 的回答正文，每个作答的问题一行。群里提问与回答之间常隔着别的消息，因此写问题全文，
 * 不像个人对话那样只写标题。
 */
export function composeQuestionAnswer(questions: AgentUserQuestionItem[], responses: UserQuestionResponse[]): string {
  return responses.flatMap((response) => {
    const question = questions.find(item => item.id === response.id)
    if (!question) return []
    return [`${question.question}：${[response.selected.join('、'), response.note].filter(Boolean).join('；')}`]
  }).join('\n')
}

/** 问题与选项的文字版：引用 Agent 的提问时附在原文后面，卡片内容不在消息正文里。 */
export function describeQuestions(questions: AgentUserQuestionItem[]): string {
  return ['向发问人提出的问题：', ...questions.map((question, index) => {
    const options = question.options?.map(option => option.label).join('、')
    return `${index + 1}. ${question.question}${options ? `（选项：${options}）` : ''}`
  })].join('\n')
}
