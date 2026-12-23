import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { PostgresRunRepository } from '../../modules/run/postgres-run-repository.ts'
import { PostgresConversationRepository } from '../../modules/workbench/application/postgres-conversation-repository.ts'
import { testAttemptManifest } from './test-attempt-manifest.ts'
import { createThrowawayDatabase, type ThrowawayDatabase } from './test-database.ts'

const tenantId = 'tenant-dsh-work'
const runtimeId = 'runtime-local-01'
const script = fileURLToPath(new URL('./runtime-drain.ts', import.meta.url))
let db: ThrowawayDatabase
let directory: string
let marker: string

before(async () => {
  db = await createThrowawayDatabase({ namePrefix: 'dsh_work_runtime_drain_test' })
  directory = await mkdtemp(join(tmpdir(), 'dsh-work-runtime-drain-'))
  marker = join(directory, 'release-drain')
})
after(async () => {
  await db.dispose()
  await rm(directory, { recursive: true, force: true })
})

async function drain(...args: string[]) {
  const { stdout } = await promisify(execFile)(process.execPath, ['--experimental-strip-types', '--no-warnings', script, ...args], {
    env: { ...process.env, DSH_WORK_DATABASE_URL: db.url },
  })
  return stdout.trim()
}
const status = async () => (await db.client<{ status: string }[]>`select scheduling_status as status from runtimes where id = ${runtimeId}`)[0]?.status
const marked = () => access(marker).then(() => true, () => false)

async function queuedAttempt(key: string) {
  const session = await new PostgresConversationRepository(db.client).createSession({ userId: 'U00001', title: key })
  const runs = new PostgresRunRepository(db.client)
  const run = await runs.createRun({ tenantId, sessionId: session.id, requestedBy: 'U00001', idempotencyKey: key })
  const attemptId = `attempt-${key}`
  await runs.createAttempt({ tenantId, runId: run.id, attemptId, runtimeId, manifest: testAttemptManifest(run.taskId, run.id, { attempt_id: attemptId, tools: [] }),
    manifestSha256: 'fixture', modelRouteSnapshot: {} })
  return attemptId
}

test('发版前排空：执行中的任务计入等待，新任务排队，恢复后可以领取', async () => {
  const runs = new PostgresRunRepository(db.client)
  const [running, queued] = [await queuedAttempt('drain-running'), await queuedAttempt('drain-queued')]
  assert.equal(await runs.claimAttempt(tenantId, running, runtimeId), true)

  await drain('begin', marker)
  assert.equal(await status(), 'draining')
  assert.equal(await drain('running'), '1')
  assert.equal(await runs.claimAttempt(tenantId, queued, runtimeId), false)
  await runs.transitionAttempt(tenantId, running, 'succeeded')
  assert.equal(await drain('running'), '0', '排队中的不算')

  await drain('resume', marker)
  assert.equal(await status(), 'accepting')
  assert.equal(await marked(), false)
  assert.equal(await runs.claimAttempt(tenantId, queued, runtimeId), true)
})

test('发版前排空：管理员设的排空与停用不被改回', async () => {
  await db.client`update runtimes set scheduling_status = 'draining' where id = ${runtimeId}`
  await drain('begin', marker)
  assert.equal(await marked(), false)
  assert.equal(await status(), 'draining')

  await db.client`update runtimes set scheduling_status = 'accepting' where id = ${runtimeId}`
  await drain('begin', marker)
  await db.client`update runtimes set scheduling_status = 'disabled' where id = ${runtimeId}`
  await drain('resume', marker)
  assert.equal(await status(), 'disabled')
  assert.equal(await marked(), false)
})
