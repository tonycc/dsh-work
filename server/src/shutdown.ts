import type { DatabaseClient } from './infrastructure/postgres/database.ts'

/**
 * 停机时限，从收到停机信号起算，都要小于 launchd 强制结束进程的时限（`ExitTimeOut`，25 秒）。
 *
 * 数据库正常时，任务终态远早于第一个时限写入（语音会话 1 秒、进行中的请求 2 秒、Worker 关闭约 3 秒）；
 * 只有工具清理特别慢（最多再等 12 秒）才会越过它，那时写不进去的是之后的 MCP 审计，只记警告。
 */
export const SHUTDOWN_DATABASE_DEADLINE_MS = 12_000
export const SHUTDOWN_HARD_DEADLINE_MS = 21_000

/**
 * 数据库不再回应时，多数收尾步骤会一直等它。到第一个时限就强制结束连接池：所有等待中的数据库调用随即
 * 失败，各步得以返回，执行中的 Worker 与容器仍照常关闭；没写入的任务状态由下次启动时收敛。
 * 到第二个时限仍没结束就直接退出。退出码为 0：非 0 会被 launchd 当成崩溃重新拉起。
 */
export function startShutdownDeadlines(
  database: Pick<DatabaseClient, 'end'>,
  {
    databaseMs = SHUTDOWN_DATABASE_DEADLINE_MS,
    hardMs = SHUTDOWN_HARD_DEADLINE_MS,
    exit = (code: number): void => process.exit(code),
  } = {},
): { cancel(): void } {
  const databaseTimer = setTimeout(() => {
    console.error(`shutdown not finished after ${databaseMs} ms; forcing the database connections to end`)
    void database.end({ timeout: 0 }).catch(error => console.error('forcing the database connections to end failed', error))
  }, databaseMs)
  const hardTimer = setTimeout(() => {
    console.error(`shutdown not finished after ${hardMs} ms; exiting`)
    exit(0)
  }, hardMs)
  return {
    cancel() {
      clearTimeout(databaseTimer)
      clearTimeout(hardTimer)
    },
  }
}

/** 依次收尾；某一步失败只记录，不影响后面的步骤。 */
export async function closeInOrder(steps: ReadonlyArray<readonly [name: string, close: () => unknown]>): Promise<void> {
  for (const [name, close] of steps) {
    try {
      await close()
    } catch (error) {
      console.error(`shutdown step failed: ${name}`, error)
    }
  }
}
