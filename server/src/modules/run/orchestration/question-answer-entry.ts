import { createHash } from 'node:crypto'

import type { ConversationContext } from '../../../domain/conversation-context.ts'
import { stateConflict } from '../../../domain/request-errors.ts'
import type { GroupQuestionView } from '../../../domain/types.ts'
import type { ClientTerminal } from '../../../domain/usage-analytics.ts'
import { composeQuestionAnswer, parseQuestionResponses } from '../../../domain/user-question-answer.ts'
import type { GroupQuestion } from '../../agent/agent-user-question-service.ts'
import type { SessionAuthorizationContext } from '../../authorization/postgres-authorization-service.ts'
import { notifyRunEvent } from '../run-event-notifier.ts'
import type { AttemptDispatcher } from './attempt-dispatcher.ts'
import { tenantId, type OrchestrationDependencies } from './orchestration-dependencies.ts'

/** 回答的结果：`accepted` 为 false 时 `question` 里是先前已受理的那份回答。 */
export interface QuestionAnswerResult {
  accepted: boolean
  question: GroupQuestionView
}

/**
 * 群里提问卡片上的回答（GC-S3，功能规则 2.5）。回答在提问所在的讨论里发起新的执行：作答的人是发起人，
 * 原提问者不变，附件用提问那次执行的。
 *
 * 先检查再受理：使用权限、数据防护、Runtime 与附件都通过后，才在建立执行的同一事务里记下回答；并发回答只受理
 * 第一份。之后没能建立 Attempt 时执行记为失败，提问随之恢复可答。
 */
export class QuestionAnswerEntry {
  private readonly deps: OrchestrationDependencies
  private readonly dispatcher: AttemptDispatcher

  constructor(deps: OrchestrationDependencies, dispatcher: AttemptDispatcher) {
    this.deps = deps
    this.dispatcher = dispatcher
  }

  async answer(
    question: GroupQuestion,
    session: { id: string; workspaceId: string; selectedSkillReference?: string | null },
    input: {
      userId: string
      responses: unknown
      /** 补充说明里 @ 的同事，照常提醒。 */
      mentionedUserIds: string[]
      authorizationContext?: SessionAuthorizationContext
      clientTerminal?: ClientTerminal
    },
    loadContext: (runId: string) => Promise<ConversationContext>,
  ): Promise<QuestionAnswerResult> {
    const { view, workspaceId } = question
    if (view.answer) return { accepted: false, question: view }
    const responses = parseQuestionResponses(view.questions, input.responses)
    const prompt = composeQuestionAnswer(view.questions, responses)

    if (!question.agentMemberId || !this.deps.agentMembers) throw stateConflict('提问的 Agent 已不在群里，不能回答')
    const { agentVersionId } = await this.deps.agentMembers.requireAvailableAgentMemberVersion(workspaceId, question.agentMemberId)
    const policy = await this.deps.inputPolicy?.check({
      userId: input.userId, entry: 'conversation', sessionId: session.id, text: prompt,
      dedupeKey: `question-${view.id}-${createHash('sha256').update(prompt).digest('hex')}`,
    })
    if (policy?.blocked) throw this.deps.inputPolicy!.blockedError()
    const additionalSkillReferences = session.selectedSkillReference ? [session.selectedSkillReference] : []
    const authorization = await this.deps.authorization?.authorizeRuntime({
      userId: input.userId,
      workspaceId,
      agentVersionId,
      additionalSkillReferences,
      selectedSkillReference: session.selectedSkillReference ?? undefined,
      ...input.authorizationContext,
    })
    await this.deps.runtime.assertAvailable?.()
    const files = await this.deps.content?.listRunInputFiles(view.runId) ?? []
    const preparedFiles = await this.deps.content?.prepareRuntimeFiles({
      sessionId: session.id, userId: input.userId, fileIds: files.map(file => file.id), skipUnavailable: true,
    }) ?? []
    const available = new Set(preparedFiles.map(file => file.fileId))

    const run = await this.deps.agentQuestions!.accept(
      { questionId: view.id, userId: input.userId, answer: { responses } },
      (transaction, previousRunId) => this.deps.runs.createRun({
        tenantId,
        sessionId: session.id,
        requestedBy: input.userId,
        // 上一份回答没能执行时，再次受理要建立新的执行，不能按幂等键取回失败的那次。
        idempotencyKey: `answer-${view.id}-${previousRunId ?? 'first'}`,
        originalAskerId: view.askedUserId,
        ...(input.clientTerminal ? { clientTerminal: input.clientTerminal } : {}),
      }, transaction),
    )
    if (!run) return { accepted: false, question: await this.current(question) }
    notifyRunEvent(run.id)
    await this.dispatcher.failUndispatchedRun(run, async () => {
      await this.deps.conversations.appendMessage({
        sessionId: session.id,
        runId: run.id,
        role: 'user',
        content: prompt,
        senderUserId: input.userId,
        messageId: `message-user-${run.id}`,
        replyToMessageId: question.replyMessageId,
        mentionedUserIds: input.mentionedUserIds,
        merged: true,
      })
      const context = await loadContext(run.id)
      await this.dispatcher.dispatch(run, {
        prompt,
        workspaceId,
        agentVersionId,
        userId: input.userId,
        fileIds: preparedFiles.map(file => file.fileId),
        preparedFiles,
        unavailableFiles: files.filter(file => !available.has(file.id)).map(file => file.name),
        authorization,
        additionalSkillReferences,
        history: context.history,
        conversationSummary: context.summary,
        projectTaskToolMode: 'read-write',
        personalConversation: false,
        groupConversation: { askerUserId: view.askedUserId },
        knowledgeInBackground: true,
      })
    })
    await this.deps.operations?.appendAudit(
      input.userId, 'run.create', run.id, 'success', `trace-${run.id}`,
      input.userId === view.askedUserId ? '员工回答 Agent 的提问' : `员工代 ${view.askedUserName} 回答 Agent 的提问`,
    )
    return { accepted: true, question: await this.current(question) }
  }

  private async current(question: GroupQuestion): Promise<GroupQuestionView> {
    return (await this.deps.agentQuestions!.findForGroup(question.view.id))?.view ?? question.view
  }
}
