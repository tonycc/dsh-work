/**
 * 数据库断线回归（patches/postgres@3.4.9.patch）。
 *
 * 未打补丁的 postgres.js 3.4.9 在会话中断后仍会把事务回调里的后续语句写向已置空的 socket，
 * 抛出任何 Promise 都接不住的 TypeError；服务端对未捕获异常的处理是退出进程，所有执行中的任务随之失败。
 * 若连接池恰好已重连，这些语句还会在事务之外单独提交。node:test 会把未捕获异常与未处理的 rejection 记为失败，
 * 因此这里每条用例都同时断言“进程级没有异常”。
 */
import assert from 'node:assert/strict'
import { createServer, connect, type AddressInfo, type Socket } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { createDatabase, type DatabaseClient } from './database.ts'
import { createThrowawayDatabase, type ThrowawayDatabase } from './test-database.ts'

type Interruption = 'fin' | 'rst' | 'fatal'

/** 本机 TCP 代理：测试通过它切断连接，不影响数据库本身。 */
class DroppableProxy {
  private readonly pairs = new Set<{ client: Socket; upstream: Socket }>()
  private readonly server
  /** 见到客户端发出包含该文本的报文时，按给定方式中断这条连接（只触发一次）。 */
  private trap: { text: string; how: Interruption } | undefined
  readonly target: { host: string; port: number }

  constructor(target: { host: string; port: number }) {
    this.target = target
    this.server = createServer(client => {
      const upstream = connect(target.port, target.host)
      const pair = { client, upstream }
      this.pairs.add(pair)
      client.on('data', chunk => {
        if (this.trap && chunk.includes(this.trap.text)) {
          const { how } = this.trap
          this.trap = undefined
          this.interrupt(pair, how)
          return
        }
        upstream.write(chunk)
      })
      upstream.on('data', chunk => { if (!client.destroyed) client.write(chunk) })
      client.on('error', () => upstream.destroy())
      upstream.on('error', () => client.destroy())
      client.on('close', () => { this.pairs.delete(pair); upstream.destroy() })
      upstream.on('close', () => client.end())
    })
  }

  async listen(): Promise<number> {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve))
    return (this.server.address() as AddressInfo).port
  }

  dropAll(how: Interruption): void {
    for (const pair of [...this.pairs]) this.interrupt(pair, how)
  }

  interruptWhenSent(text: string, how: Interruption): void {
    this.trap = { text, how }
  }

  get trapped(): boolean {
    return this.trap === undefined
  }

  async close(): Promise<void> {
    for (const { client, upstream } of this.pairs) { client.destroy(); upstream.destroy() }
    await new Promise<void>(resolve => this.server.close(() => resolve()))
  }

  private interrupt({ client, upstream }: { client: Socket; upstream: Socket }, how: Interruption): void {
    upstream.removeAllListeners('data')
    if (how === 'rst') client.resetAndDestroy()
    else if (how === 'fatal') client.end(fatalShutdown())
    else client.end()
    upstream.destroy()
  }
}

/** PostgreSQL 关闭时发给每个会话的 `FATAL 57P01`。 */
function fatalShutdown(): Buffer {
  const fields = Buffer.from('SFATAL\0VFATAL\0C57P01\0Mterminating connection due to administrator command\0\0')
  const header = Buffer.alloc(5)
  header.write('E')
  header.writeInt32BE(fields.length + 4, 1)
  return Buffer.concat([header, fields])
}

const lostSession = new Set(['CONNECTION_CLOSED', 'CONNECTION_DESTROYED', 'ECONNRESET', 'EPIPE', '57P01'])

async function within<T>(label: string, promise: Promise<T>, milliseconds = 5_000): Promise<T> {
  const deadline = new AbortController()
  try {
    return await Promise.race([
      promise,
      sleep(milliseconds, undefined, { signal: deadline.signal }).then(() => { throw new Error(`${label}：${milliseconds} ms 内没有结束`) }),
    ])
  } finally {
    deadline.abort()
  }
}

async function rejectsAsLostSession(label: string, promise: Promise<unknown>): Promise<void> {
  await assert.rejects(within(label, promise), (error: { code?: string; message?: string }) => {
    assert.ok(lostSession.has(String(error.code)), `${label}：应以连接中断失败，实际为 ${error.code ?? ''} ${error.message ?? ''}`)
    return true
  })
}

describe('数据库断线时只影响当前语句，不影响进程', () => {
  let throwaway: ThrowawayDatabase
  let proxy: DroppableProxy
  let proxiedUrl: string

  before(async () => {
    throwaway = await createThrowawayDatabase({ namePrefix: 'dsh_work_connection_loss_test', migrate: false })
    await throwaway.client`create table connection_loss (note text primary key)`
    const url = new URL(throwaway.url)
    proxy = new DroppableProxy({ host: url.hostname, port: Number(url.port || 5432) })
    url.hostname = '127.0.0.1'
    url.port = String(await proxy.listen())
    proxiedUrl = url.toString()
  })

  after(async () => {
    await proxy.close()
    await throwaway.dispose()
  })

  /** 用例结束后确认连接池仍可用，并且停机时 `end()` 不会一直等。 */
  async function withPool(maxConnections: number, run: (database: DatabaseClient) => Promise<void>): Promise<void> {
    const database = createDatabase({ url: proxiedUrl, maxConnections })
    try {
      await run(database)
      const [row] = await within('断线后的下一条查询', database<{ ok: number }[]>`select 1 as ok`)
      assert.equal(row?.ok, 1)
    } finally {
      await within('关闭连接池', database.end())
    }
  }

  for (const how of ['fin', 'rst', 'fatal'] as const) {
    test(`事务两条语句之间断线（${how}）：事务与后续语句都以连接中断失败`, async () => {
      await withPool(2, async database => {
        let later: Promise<unknown> | undefined
        const transaction = database.begin(async sql => {
          await sql`insert into connection_loss (note) values (${`between-${how}`})`
          proxy.dropAll(how)
          await sleep(50)
          later = Promise.resolve(sql`select 1`)
          await later
        })
        await rejectsAsLostSession('事务', transaction)
        await sleep(100)
        assert.ok(later, '回调应当执行到第二条语句')
        await rejectsAsLostSession('事务内的后续语句', later)
      })
      const rows = await throwaway.client`select 1 from connection_loss where note = ${`between-${how}`}`
      assert.equal(rows.length, 0, '中断的事务不应留下数据')
    })

    test(`事务内语句执行中断线（${how}）：事务失败，自动回滚不再写向已断开的连接`, async () => {
      await withPool(2, async database => {
        const transaction = database.begin(async sql => {
          await sql`select 1`
          setTimeout(() => proxy.dropAll(how), 50)
          await sql`select pg_sleep(5)`
        })
        await rejectsAsLostSession('事务', transaction)
        await sleep(50)
      })
    })

    test(`保留连接断线（${how}）：后续语句失败，release() 不把失效连接放回连接池`, async () => {
      await withPool(2, async database => {
        const reserved = await database.reserve()
        await reserved`select 1`
        proxy.dropAll(how)
        await sleep(50)
        await rejectsAsLostSession('保留连接上的语句', Promise.resolve(reserved`select 1`))
        reserved.release()
        await Promise.all(Array.from({ length: 4 }, () => within('release 之后的查询', Promise.resolve(database`select 1`))))
      })
    })

    test(`新连接读取数组类型时断线（${how}）：不产生未处理的 rejection`, async () => {
      await withPool(1, async database => {
        proxy.interruptWhenSent('pg_catalog.pg_type', how)
        // 驱动可能自动重连后成功，也可能把中断交给调用方；两者都可以，但必须有结果。
        await within('首条查询', Promise.resolve(database`select 1`).catch((error: { code?: string }) => {
          assert.ok(lostSession.has(String(error.code)), `应以连接中断失败，实际为 ${error.code}`)
        }))
        assert.ok(proxy.trapped, '应当在读取数组类型时中断')
        const [row] = await within('数组解析', database<{ tags: string[] }[]>`select array['a','b']::text[] as tags`)
        assert.deepEqual(row?.tags, ['a', 'b'])
      })
    })
  }

  test('事务断线后连接池已为其他调用方重连：后续写入不会脱离事务单独提交', async () => {
    await withPool(1, async database => {
      let later: Promise<unknown> | undefined
      let queued: Promise<unknown> | undefined
      const transaction = database.begin(async sql => {
        await sql`insert into connection_loss (note) values ('first-half')`
        queued = Promise.resolve(database`select 1`)
        proxy.dropAll('fin')
        await within('排队的查询在新会话上完成', queued)
        later = Promise.resolve(sql`insert into connection_loss (note) values ('second-half')`)
        await later
      })
      await rejectsAsLostSession('事务', transaction)
      await within('等待排队的查询', queued!)
      await sleep(50)
      await rejectsAsLostSession('事务内的后续写入', later!)
    })
    const rows = await throwaway.client`select note from connection_loss where note in ('first-half', 'second-half')`
    assert.deepEqual(rows.map(row => row.note), [])
  })

  test('停机等待期间断线：end() 随连接中断结束，不会一直等', async () => {
    const database = createDatabase({ url: proxiedUrl, maxConnections: 2 })
    await database`select 1`
    const pending = rejectsAsLostSession('执行中的查询', Promise.resolve(database`select pg_sleep(5)`))
    await sleep(50)
    const closing = database.end()
    await sleep(50)
    proxy.dropAll('fin')
    await pending
    await within('关闭连接池', closing, 2_000)
  })

  test('在不同时刻反复断线：每个事务都有结果，连接池随后恢复', async () => {
    const database = createDatabase({ url: proxiedUrl, maxConnections: 4 })
    try {
      await database`select 1`
      for (let round = 0; round < 24; round += 1) {
        const transactions = Array.from({ length: 4 }, () => database.begin(async sql => {
          for (let step = 0; step < 6; step += 1) {
            await sql`select ${step}::int`
            if (step % 2) await sleep(1)
          }
        }).then(() => undefined, (error: { code?: string; message?: string }) => {
          assert.ok(lostSession.has(String(error.code)), `第 ${round} 轮：${error.code ?? ''} ${error.message ?? ''}`)
        }))
        await sleep(round % 8)
        proxy.dropAll((['fin', 'rst', 'fatal'] as const)[round % 3]!)
        await within(`第 ${round} 轮事务`, Promise.all(transactions))
        await within(`第 ${round} 轮恢复`, Promise.resolve(database`select 1`).catch((error: { code?: string }) => {
          assert.ok(lostSession.has(String(error.code)))
        }))
      }
      const [row] = await within('最后的查询', database<{ ok: number }[]>`select 1 as ok`)
      assert.equal(row?.ok, 1)
    } finally {
      await within('关闭连接池', database.end())
    }
  })
})
