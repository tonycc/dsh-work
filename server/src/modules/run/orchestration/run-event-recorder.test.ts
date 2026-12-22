import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RuntimeEvent } from '../../runtime/runtime-types.ts'
import type { RunRecord } from '../run-types.ts'
import type { AttemptBudget } from './attempt-budget.ts'
import type { OrchestrationDependencies } from './orchestration-dependencies.ts'
import { RunEventRecorder } from './run-event-recorder.ts'

const run: RunRecord = {
  id: 'run-1', tenantId: 'tenant-dsh-work', taskId: 'task-1', sessionId: 'session-1', requestedBy: 'U00001',
  idempotencyKey: 'key-1', status: 'running', currentAttemptId: 'attempt-1',
  createdAt: '2026-10-17T00:00:00.000Z', updatedAt: '2026-10-17T00:00:00.000Z',
}

/** 未列出的依赖方法一律是无操作的异步函数。 */
function permissive<T extends object>(overrides: Partial<Record<string, unknown>> = {}): T {
  return new Proxy(overrides, {
    get: (target, key) => key in target ? target[key as string] : async () => undefined,
  }) as T
}

function event(sequence: number, eventType: string, displayMessage = ''): RuntimeEvent {
  return {
    event_id: `event-${sequence}`, run_id: run.id, attempt_id: 'attempt-1', sequence, event_type: eventType,
    display_message: displayMessage, safe_metadata: {}, trace_id: 'trace-1', occurred_at: '2026-10-17T00:00:00.000Z',
  } as RuntimeEvent
}

test('任务线程的执行结果交给项目任务（当前进展）时不带平台追加的知识与记忆引用页脚（人工验收 6.2）', async () => {
  const noted: string[] = []
  const messages: string[] = []
  const deps = permissive<OrchestrationDependencies>({
    runs: permissive({
      getRun: async () => run,
      getAttempt: async () => ({ id: 'attempt-1', status: 'running' }),
    }),
    conversations: permissive({
      appendMessage: async (input: { content: string }) => { messages.push(input.content) },
      getRunPrompt: async () => '分析缺货原因',
    }),
    knowledge: permissive({ addCitationFooter: async (_attempt: string, answer: string) => `${answer}\n\n知识引用\n- 【K1】库存口径` }),
    memory: permissive({ addCitationFooter: async (_attempt: string, answer: string) => `${answer}\n\n受控记忆参考（非权威业务事实）\n- 【M1】经验 v1（组织范围）` }),
    operations: undefined,
    sessionSummaries: undefined,
    persistentWait: undefined,
    projectTasks: permissive({
      noteTaskRunTerminal: async (_session: string, _status: string, result: { output: string }) => { noted.push(result.output) },
    }),
  })
  const recorder = new RunEventRecorder(deps, permissive<AttemptBudget>())

  recorder.record(run, event(1, 'assistant.completed', '缺货集中在饮料类目。'))
  recorder.record(run, event(2, 'run.completed'))
  await recorder.flush(run.id)

  assert.match(messages[0]!, /受控记忆参考/, '读者看到的回复仍带引用页脚')
  assert.match(messages[0]!, /知识引用/)
  assert.deepEqual(noted, ['缺货集中在饮料类目。'])
})

test('模型照抄在回答末尾的资料页脚先去掉，平台只追加一份（KO8/KO9 对比中的重复页脚）', async () => {
  const messages: string[] = []
  const received: string[] = []
  const deps = permissive<OrchestrationDependencies>({
    runs: permissive({
      getRun: async () => run,
      getAttempt: async () => ({ id: 'attempt-1', status: 'running' }),
    }),
    conversations: permissive({ appendMessage: async (input: { content: string }) => { messages.push(input.content) } }),
    knowledge: permissive({ addCitationFooter: async (_attempt: string, answer: string) => {
      received.push(answer)
      return `${answer}\n\n本次检索到的资料\n- 【1】【2】差旅报销管理办法.md（更新于 2026-11-12）`
    } }),
    memory: permissive({ addCitationFooter: async (_attempt: string, answer: string) => answer }),
    operations: undefined,
    sessionSummaries: undefined,
    persistentWait: undefined,
  })
  const recorder = new RunEventRecorder(deps, permissive<AttemptBudget>())
  recorder.record(run, event(1, 'assistant.completed', '上海住宿上限 550 元【1】。\n\n**本次检索到的资料：**\n- 【1】差旅报销管理办法.md（更新于 2026-11-12）'))
  recorder.record(run, event(2, 'run.completed'))
  await recorder.flush(run.id)
  assert.deepEqual(received, ['上海住宿上限 550 元【1】。'])
  assert.equal(messages[0], '上海住宿上限 550 元【1】。\n\n本次检索到的资料\n- 【1】【2】差旅报销管理办法.md（更新于 2026-11-12）')
})

test('迟到的终态事件标记为 late 落库，不改变 Run 状态也不写回复（P1-8）', async () => {
  const stored: Array<{ eventType: string; safeMetadata: Record<string, unknown> }> = []
  const transitions: string[] = []
  const messages: string[] = []
  const deps = permissive<OrchestrationDependencies>({
    runs: permissive({
      getRun: async () => ({ ...run, status: 'failed' }),
      getAttempt: async () => ({ id: 'attempt-1', status: 'failed' }),
      appendEvent: async (input: { id: string; eventType: string; safeMetadata: Record<string, unknown> }) => { stored.push(input); return input },
      transitionAttempt: async (_tenant: string, _id: string, to: string) => { transitions.push(`attempt:${to}`) },
      transitionRun: async (_tenant: string, _id: string, to: string) => { transitions.push(`run:${to}`) },
      markEventLate: async () => { throw new Error('已在写入时标记，不应再补标') },
    }),
    conversations: permissive({ appendMessage: async (input: { content: string }) => { messages.push(input.content) } }),
    operations: undefined,
    sessionSummaries: undefined,
    persistentWait: undefined,
  })
  const recorder = new RunEventRecorder(deps, permissive<AttemptBudget>())

  recorder.record(run, event(1, 'tool.started'))
  recorder.record(run, event(2, 'assistant.completed', '迟到的回答'))
  recorder.record(run, event(3, 'run.completed'))
  await recorder.flush(run.id)

  assert.deepEqual(stored.map(item => [item.eventType, item.safeMetadata['late'] === true]), [
    ['tool.started', false], ['assistant.completed', true], ['run.completed', true],
  ])
  assert.deepEqual(transitions, [])
  assert.deepEqual(messages, [])
})

test('写入期间 Attempt 被平台结束时补标 late（P1-8）', async () => {
  let attemptStatus = 'running'
  const marked: string[] = []
  const transitions: string[] = []
  const deps = permissive<OrchestrationDependencies>({
    runs: permissive({
      getRun: async () => run,
      getAttempt: async () => ({ id: 'attempt-1', status: attemptStatus }),
      appendEvent: async (input: { id: string }) => { attemptStatus = 'cancelled'; return input },
      markEventLate: async (_tenant: string, eventId: string) => { marked.push(eventId) },
      transitionAttempt: async (_tenant: string, _id: string, to: string) => { transitions.push(`attempt:${to}`) },
      transitionRun: async (_tenant: string, _id: string, to: string) => { transitions.push(`run:${to}`) },
    }),
    operations: undefined,
    sessionSummaries: undefined,
    persistentWait: undefined,
  })
  const recorder = new RunEventRecorder(deps, permissive<AttemptBudget>())

  recorder.record(run, event(1, 'run.completed'))
  await recorder.flush(run.id)

  assert.deepEqual(marked, ['event-1'])
  assert.deepEqual(transitions, [])
})

test('MR-S3：网关计量同时交给预算与用量；取消的运行有网关记录时也记用量，汇总失败时退回原计量', async () => {
  const line = {
    endpoint: 'chat' as const, providerKey: 'deepseek-official', modelKey: 'deepseek-v4-pro', requests: 2, failedRequests: 0,
    succeededRequests: 2, usageReported: true, inputTokens: 500, outputTokens: 40, cacheReadTokens: 200, cacheWriteTokens: null,
  }
  const usage: Array<{ status: string; gatewayUsage?: unknown }> = []
  const settled: unknown[] = []
  let meterFails = false
  const afterCancelFlags: unknown[] = []
  const deps = permissive<OrchestrationDependencies>({
    runs: permissive({
      getRun: async () => run,
      getAttempt: async () => ({ id: 'attempt-1', status: 'running' }),
    }),
    conversations: permissive({ getRunPrompt: async () => '提示' }),
    operations: permissive({ recordModelUsage: async (input: { status: string; gatewayUsage?: unknown }) => { usage.push(input) } }),
    modelUsage: { summarizeAttempt: async (_tenant: string, _attempt: string, options?: { afterCancel?: boolean }) => {
      afterCancelFlags.push(options?.afterCancel)
      if (meterFails) throw new Error('数据库不可用')
      return [line]
    } },
    sessionSummaries: undefined,
    persistentWait: undefined,
  })
  const budget = permissive<AttemptBudget>({ settle: async (...args: unknown[]) => { settled.push(args[3]) } })
  const recorder = new RunEventRecorder(deps, budget)

  recorder.record(run, event(1, 'run.cancelled'))
  await recorder.flush(run.id)
  assert.deepEqual(usage.map(item => [item.status, item.gatewayUsage]), [['cancelled', [line]]])
  assert.deepEqual(settled, [[line]], '预算用同一组网关数字')
  assert.deepEqual(afterCancelFlags, [true], '取消时请计量方等待被中止请求的记录')

  meterFails = true
  recorder.record(run, event(2, 'run.completed'))
  await recorder.flush(run.id)
  assert.deepEqual(usage.at(-1)?.gatewayUsage, [], '汇总失败不影响收尾，按会话日志或估算记录')
})

test('MR-S3：有请求成功却都没带回用量时退回会话日志或估算；全部失败时按网关记 0', async () => {
  const usage: Array<{ gatewayUsage?: unknown }> = []
  let lines: unknown[] = []
  const deps = permissive<OrchestrationDependencies>({
    runs: permissive({ getRun: async () => run, getAttempt: async () => ({ id: 'attempt-1', status: 'running' }) }),
    conversations: permissive({ getRunPrompt: async () => '提示' }),
    operations: permissive({ recordModelUsage: async (input: { gatewayUsage?: unknown }) => { usage.push(input) } }),
    modelUsage: { summarizeAttempt: async () => lines },
    sessionSummaries: undefined,
    persistentWait: undefined,
  })
  const recorder = new RunEventRecorder(deps, permissive<AttemptBudget>())
  const base = { endpoint: 'chat', providerKey: 'p', modelKey: 'm', cacheReadTokens: null, cacheWriteTokens: null, inputTokens: 0, outputTokens: 0 }

  lines = [{ ...base, requests: 1, failedRequests: 0, succeededRequests: 1, usageReported: false }]
  recorder.record(run, event(1, 'run.completed'))
  await recorder.flush(run.id)
  assert.deepEqual(usage.at(-1)?.gatewayUsage, [])

  lines = [{ ...base, requests: 3, failedRequests: 3, succeededRequests: 0, usageReported: false }]
  recorder.record(run, event(2, 'run.failed'))
  await recorder.flush(run.id)
  assert.deepEqual(usage.at(-1)?.gatewayUsage, lines)
})

const lostConnection = () => Object.assign(new Error('write CONNECTION_CLOSED'), { code: 'CONNECTION_CLOSED' })

/** 第 `at` 次调用时先生效再断线，模拟“已提交但没有收到确认”。 */
function losingAck<A extends unknown[], R>(at: number, work: (...args: A) => R) {
  let calls = 0
  return async (...args: A): Promise<R> => {
    const result = work(...args)
    calls += 1
    if (calls === at) throw lostConnection()
    return result
  }
}

test('写入终态途中断线：重做整个事件，不把自己上次写入的终态当成迟到', async () => {
  const state = { attempt: 'running', run: 'running' }
  const late: string[] = []
  const messages = new Map<string, string>()
  const noted: unknown[] = []
  const deps = permissive<OrchestrationDependencies>({
    runs: permissive({
      getRun: async () => ({ ...run, status: state.run }),
      getAttempt: async () => ({ id: 'attempt-1', status: state.attempt }),
      appendEvent: async (input: unknown) => input,
      markEventLate: async (_tenant: string, id: string) => { late.push(id) },
      transitionAttempt: losingAck(1, (_tenant: string, _id: string, to: string) => { state.attempt = to }),
      transitionRun: losingAck(1, (_tenant: string, _id: string, to: string) => { state.run = to }),
    }),
    conversations: permissive({
      appendMessage: losingAck(1, (input: { messageId: string; content: string }) => { messages.set(input.messageId, input.content) }),
      getRunPrompt: async () => '分析缺货原因',
    }),
    knowledge: undefined, memory: undefined, modelUsage: undefined, operations: undefined, sessionSummaries: undefined, persistentWait: undefined,
    projectTasks: permissive({ noteTaskRunTerminal: async (_session: string, status: string, detail: { output?: string }) => { noted.push([status, detail.output]) } }),
  })
  const recorder = new RunEventRecorder(deps, permissive<AttemptBudget>())
  recorder.record(run, event(1, 'assistant.completed', '缺货集中在饮料类目。'))
  recorder.record(run, event(2, 'run.completed'))
  await recorder.flush(run.id)
  assert.deepEqual(state, { attempt: 'succeeded', run: 'succeeded' })
  assert.deepEqual([...messages], [['message-assistant-event-1', '缺货集中在饮料类目。']])
  assert.deepEqual(late, [])
  assert.deepEqual(noted, [['succeeded', '缺货集中在饮料类目。']], '后续处理只触发一次，正文不重复')
})

test('断线期间 Attempt 被平台结束：重做时仍补标 late，不改终态', async () => {
  let attempt = 'running'
  const late: string[] = []
  const transitions: string[] = []
  let marks = 0
  const deps = permissive<OrchestrationDependencies>({
    runs: permissive({
      getRun: async () => run,
      getAttempt: async () => ({ id: 'attempt-1', status: attempt }),
      // 事件落库后、复查之前，平台取消了这次执行；库中这一行没有 late 标记。
      appendEvent: async (input: { safeMetadata: object }) => { attempt = 'cancelled'; return { ...input, safeMetadata: {} } },
      markEventLate: async (_tenant: string, id: string) => {
        marks += 1
        if (marks === 1) throw lostConnection()
        late.push(id)
      },
      transitionAttempt: async (_tenant: string, _id: string, to: string) => { transitions.push(to) },
    }),
    operations: undefined, sessionSummaries: undefined, persistentWait: undefined, modelUsage: undefined,
  })
  const recorder = new RunEventRecorder(deps, permissive<AttemptBudget>())
  recorder.record(run, { ...event(1, 'run.completed'), event_id: 'event-late' })
  await recorder.flush(run.id)
  assert.equal(late.length, 1)
  assert.deepEqual(transitions, [])
})
