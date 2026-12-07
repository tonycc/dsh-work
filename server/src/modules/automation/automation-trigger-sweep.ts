import type { ReservedSql } from 'postgres'

import { slotsBetween } from '../../domain/execution-schedule.ts'
import type { DatabaseClient } from '../../infrastructure/postgres/database.ts'
import type { PostgresAutomationRepository } from './postgres-automation-repository.ts'
import type { AutomationService } from './automation-service.ts'
import type { AutomationModuleConfig, AutomationRecord } from './automation-types.ts'
import type { AgentRoutineService } from './agent-routine-service.ts'

/** 项目空间 S4：Agent 任务的定时执行，与自动任务共用调度所有者锁与扫描节奏。 */
export interface ProjectTaskScheduleSource {
  processDueSchedules(now: Date): Promise<void>
  /** 无人值守重试（domain/restart-retry.ts）：重启中断的定时执行重试一次。 */
  retryAfterRestart?(): Promise<number>
}

const OWNER_LOCK_NAME = 'dsh-work-automation-trigger-sweep'

/**
 * AG-03 触发扫描（轻量版语义）：
 * - 单一调度所有者：pg advisory lock 持锁进程才有资格扫描；第二个
 *   实例/进程 try-lock 失败即不启动（同机多副本天然防双发）。
 * - 每轮取「enabled 且 next_slot_utc 已到期」的任务；槽位迟到容差内正常
 *   受理，超容差的停机缺口合并为一条 missed 记录，不补跑。
 * - 启动先做「受理中断」收敛（Run 无 Attempt），再恢复未来日历。
 */
export class AutomationTriggerSweep {
  private readonly database: DatabaseClient
  private readonly automations: PostgresAutomationRepository
  private readonly service: AutomationService
  private readonly config: AutomationModuleConfig
  private readonly agentRoutines?: AgentRoutineService
  private readonly projectTasks?: ProjectTaskScheduleSource
  private timer?: NodeJS.Timeout
  private lockConnection?: ReservedSql
  /** 锁连接的后端 pid：活性从连接池按 pid 查 pg_locks，不在可能已断开的锁连接上发查询。 */
  private lockPid?: number
  private processing = false
  private closed = false
  /** start() 取得过调度所有权：此后每轮都要求持锁，锁丢失时重新竞争而不是停止。 */
  private ownerMode = false

  constructor(
    database: DatabaseClient,
    automations: PostgresAutomationRepository,
    service: AutomationService,
    config: AutomationModuleConfig,
    agentRoutines?: AgentRoutineService,
    projectTasks?: ProjectTaskScheduleSource,
  ) {
    this.database = database
    this.automations = automations
    this.service = service
    this.config = config
    this.agentRoutines = agentRoutines
    this.projectTasks = projectTasks
  }

  /** 返回 false 表示已有其它进程持有调度所有权，本进程不启动扫描。 */
  async start(): Promise<boolean> {
    const owner = await this.acquireOwnerLock()
    if (!owner) {
      console.warn('automation trigger sweep not started: another process holds the owner lock')
      return false
    }
    this.lockConnection = owner.connection
    this.lockPid = owner.pid
    this.ownerMode = true
    try {
      const recovered = await this.service.recoverInterruptedPreparations()
      const recoveredRoutines = await this.agentRoutines?.recoverInterruptedPreparations() ?? 0
      if (recovered > 0) {
        console.warn(`automation startup recovery: ${recovered} interrupted preparation(s) marked`)
      }
      if (recoveredRoutines > 0) console.warn(`agent routine startup recovery: ${recoveredRoutines} interrupted preparation(s) marked`)
      // 无人值守重试：在收敛之后、首轮扫描之前，把重启中断的定时执行各重试一次（domain/restart-retry.ts）。
      const retried = {
        automations: await this.service.retryAfterRestart(),
        routines: await this.agentRoutines?.retryAfterRestart() ?? 0,
        projectTasks: await this.projectTasks?.retryAfterRestart?.().catch((error: unknown) => {
          console.error('project task restart retry failed', error)
          return 0
        }) ?? 0,
      }
      if (retried.automations + retried.routines + retried.projectTasks > 0) {
        console.warn('unattended restart retry completed', retried)
      }
      await this.tick()
    } catch (error) {
      // 启动失败必须连同会话锁一起释放：否则锁挂在游离/归还的池化连接上，
      // 其它实例永远无法取得调度所有权。
      await this.close()
      throw error
    }
    this.timer = setInterval(() => {
      void this.tick().catch((error: unknown) => {
        console.error('automation trigger sweep tick failed', error)
      })
    }, this.config.sweepIntervalMs)
    this.timer.unref()
    return true
  }

  /** 在独占的会话上尝试取得调度所有者锁；已被其它会话持有时返回 undefined。 */
  private async acquireOwnerLock(): Promise<{ connection: ReservedSql, pid: number } | undefined> {
    const connection = await this.database.reserve()
    try {
      const [held] = await connection<{ ok: boolean, pid: number }[]>`
        select pg_try_advisory_lock(hashtext(${OWNER_LOCK_NAME})) as ok, pg_backend_pid() as pid
      `
      if (held?.ok) return { connection, pid: held.pid }
    } catch (error) {
      await connection.release()
      throw error
    }
    await connection.release()
    return undefined
  }

  /**
   * 锁连接断开（数据库重启、网络抖动）后，PG 已随会话释放锁。丢弃旧连接并重新竞争：
   * 取得即继续本轮；其它进程持有或数据库仍不可用时跳过本轮，下一轮再试，不永久停止扫描。
   */
  private async regainOwnerLock(): Promise<boolean> {
    // 不要 release() 已断开的锁连接：postgres.js 在连接关闭时已把它收回连接池，
    // 再 release 会把没有 socket 的连接放回可用队列，下一条查询会抛错。
    this.lockConnection = undefined
    this.lockPid = undefined
    try {
      const owner = await this.acquireOwnerLock()
      if (!owner) {
        console.warn('automation trigger sweep owner lock lost and held by another process; skipping this pass')
        return false
      }
      if (this.closed) {
        await owner.connection`select pg_advisory_unlock_all()`.catch(() => undefined)
        await owner.connection.release()
        return false
      }
      this.lockConnection = owner.connection
      this.lockPid = owner.pid
      console.warn('automation trigger sweep owner lock lost and regained')
      return true
    } catch (error) {
      console.error('automation trigger sweep owner lock lost; database unavailable, retrying next pass', error)
      return false
    }
  }

  /**
   * 调度锁活性检查：锁绑定在 ReservedSql 会话上，连接断开时 PG 已释放锁而本进程
   * 无从感知——每轮 tick 探活，锁已不在即重新竞争（regainOwnerLock），竞争不到就
   * 不扫描，避免与新的持锁实例形成双调度者。
   * - 不在锁连接上发查询：postgres.js 的保留连接断开后再执行查询，会在 setImmediate
   *   里对已置空的 socket 写入而抛出无法捕获的异常（进程崩溃、Promise 永不结束）；
   *   若连接池恰好重连了这条连接，查询还会落在不持锁的新会话上而误报仍持锁。
   *   因此从连接池按锁连接的 pid 查 pg_locks。
   * - 不能用 pg_try_advisory_lock 探活：会话级 advisory lock 对持有者可重入且计数
   *   累加，会让 close() 解不干净，锁随连接归还连接池而泄漏。
   */
  private async verifyOwnerLock(): Promise<boolean> {
    if (!this.lockConnection || this.lockPid === undefined) return false
    try {
      const [row] = await this.database<{ held: boolean }[]>`
        select exists (
          select 1 from pg_locks
          where locktype = 'advisory' and granted and pid = ${this.lockPid}
            and objid = hashtext(${OWNER_LOCK_NAME})::oid and objsubid = 1
            and database = (select oid from pg_database where datname = current_database())
        ) as held
      `
      return row?.held === true
    } catch {
      return false
    }
  }

  async tick(): Promise<void> {
    if (this.processing || this.closed) return
    this.processing = true
    try {
      // 仅在 start() 已持锁后校验活性；测试或外部驱动直接调 tick() 时无锁连接可查。
      if (this.ownerMode && !await this.verifyOwnerLock() && !await this.regainOwnerLock()) return
      const now = new Date()
      for (const task of await this.automations.listDue(now)) {
        await this.processTask(task, now).catch((error: unknown) => {
          console.error(`automation task ${task.id} sweep failed`, error)
        })
      }
      await this.agentRoutines?.processDue(now)
      await this.projectTasks?.processDueSchedules(now).catch((error: unknown) => {
        console.error('project task schedule sweep failed', error)
      })
    } finally {
      this.processing = false
    }
  }

  private async processTask(task: AutomationRecord, now: Date): Promise<void> {
    const cursor = task.nextSlotUtc
    if (!cursor) return
    // next_slot_utc 本身是下一个未处理槽位，枚举区间要包含它。
    const from = new Date(new Date(cursor).getTime() - 1)
    const slots = slotsBetween(task.schedule, from, now, this.config.maxSlotsPerTaskPerTick)
    if (slots.length === 0) return

    const missed = slots.filter(slot => now.getTime() - slot.getTime() > this.config.maxSlotLatenessMs)
    const fresh = slots.filter(slot => now.getTime() - slot.getTime() <= this.config.maxSlotLatenessMs)

    let expectedCursor: string | null = cursor
    if (missed.length > 0) {
      const lastMissed = missed.at(-1)!
      const after = this.nextSlotAfter(task, lastMissed)
      await this.service.recordMissedRange(
        task.id, missed[0]!, lastMissed, expectedCursor, after?.toISOString() ?? null,
      )
      // 游标推进由事务内条件更新保证；重读任务取真实游标——若已被另一
      // 处理器移动，后续槽位的期望游标不匹配会安全落空。
      const refreshed = await this.automations.getById(task.id)
      expectedCursor = refreshed?.nextSlotUtc ?? null
    }
    for (const slot of fresh) {
      const after = this.nextSlotAfter(task, slot)
      const outcome = await this.service.processScheduledSlot(
        task.id, slot, expectedCursor ?? slot.toISOString(), after?.toISOString() ?? null,
      )
      expectedCursor = after?.toISOString() ?? null
      if (outcome === null) break
    }
  }

  private nextSlotAfter(task: AutomationRecord, slot: Date): Date | null {
    const [next] = slotsBetween(task.schedule, slot, new Date('2100-01-01T00:00:00Z'), 1)
    return next ?? null
  }

  async close(): Promise<void> {
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    if (this.lockConnection) {
      // 锁连接已断开时锁随会话消亡；此时不能再碰这条连接（见 verifyOwnerLock），
      // postgres.js 已把它收回连接池。
      if (await this.verifyOwnerLock()) {
        try {
          // 一次释放本会话累计持有的全部 advisory lock，再归还连接——防止
          // 任何重入计数残留把锁泄漏给池化会话。
          await this.lockConnection`select pg_advisory_unlock_all()`
        } catch { /* 检查与解锁之间连接断开：锁同样随会话消亡 */ }
        await this.lockConnection.release()
      }
      this.lockConnection = undefined
      this.lockPid = undefined
    }
  }
}
