import { readFile, rename, rm, writeFile } from 'node:fs/promises'

import { createDatabase } from './database.ts'

/**
 * 发版前排空（scripts/deploy/release-drain.sh 调用）：停止领取新任务，等执行中的任务跑完再停服务。
 *
 *   begin MARKER   把正在接任务的 Runtime 改为 draining；管理员设的 draining / disabled 不动
 *   running        输出仍在执行的 Attempt 数
 *   resume MARKER  只把 begin 改过、且仍是 draining 的改回 accepting，成功后删除标记
 *
 * 标记先于数据库写入：中途被强制结束时，下一次发版或服务启动据此恢复。
 */
const [command, marker] = process.argv.slice(2)
const databaseUrl = process.env.DSH_WORK_DATABASE_URL
if (!databaseUrl) throw new Error('DSH_WORK_DATABASE_URL 未配置')

// 数据库不回应时不能拖住发版或服务启动。
setTimeout(() => {
  console.error('runtime drain: database did not respond in time')
  process.exit(1)
}, 15_000).unref()

const database = createDatabase({ url: databaseUrl, maxConnections: 1, statementTimeoutMs: 10_000, lockTimeoutMs: 5_000 })
try {
  if (command === 'begin' && marker) {
    const accepting = await database<{ id: string }[]>`select id from runtimes where scheduling_status = 'accepting'`
    const ids = accepting.map(runtime => runtime.id)
    if (ids.length > 0) {
      await writeFile(`${marker}.new`, `${ids.join('\n')}\n`, { mode: 0o600 })
      await rename(`${marker}.new`, marker)
      await database`update runtimes set scheduling_status = 'draining' where id = any(${ids}) and scheduling_status = 'accepting'`
    }
  } else if (command === 'running') {
    const [row] = await database<{ count: number }[]>`
      select count(*)::integer as count from run_attempts where status in ('running', 'cancel_requested')
    `
    console.log(row?.count ?? 0)
  } else if (command === 'resume' && marker) {
    const ids = (await readFile(marker, 'utf8')).split('\n').filter(Boolean)
    await database`update runtimes set scheduling_status = 'accepting' where id = any(${ids}) and scheduling_status = 'draining'`
    await rm(marker, { force: true })
  } else {
    throw new Error('Usage: runtime-drain.js begin MARKER | running | resume MARKER')
  }
} finally {
  await database.end({ timeout: 2 })
}
