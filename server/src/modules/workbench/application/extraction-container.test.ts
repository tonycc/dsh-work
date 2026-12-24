import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ArtifactTextExtraction } from './container-artifact-text-extractor.ts'
import { RecoveringTextExtractor, createTextExtractor } from './extraction-container.ts'

const file = { name: 'a.pdf', type: 'pdf' as const, bytes: Buffer.from('%PDF-') }
const parsed: ArtifactTextExtraction = { ok: true, detectedType: 'pdf', text: '正文', pageCount: 1, sheetCount: null, rowCount: null }

test('extraction that was unavailable at startup works again without a restart, checking at most once per interval', async () => {
  let up = false
  let checks = 0
  let now = 1_000
  const realNow = Date.now
  Date.now = () => now
  try {
    const extractor = new RecoveringTextExtractor({ extract: async () => [parsed] }, async () => {
      checks += 1
      if (!up) throw new Error('docker is not running')
    }, { recheckMs: 30_000 })
    await assert.rejects(extractor.extract([file]), { status: 503 })
    up = true
    await assert.rejects(extractor.extract([file]), { status: 503 })
    assert.equal(checks, 1, 'no second check within the interval')
    now += 30_000
    assert.deepEqual(await Promise.all([extractor.extract([file]), extractor.extract([file])]), [[parsed], [parsed]])
    assert.equal(checks, 2, 'simultaneous uploads share one check')
    assert.equal(await extractor.available(), true)
    assert.equal(checks, 2, 'no check while it works')
  } finally {
    Date.now = realNow
  }
})

test('a run that failed is followed by a check before the next one', async () => {
  let checks = 0
  let fail = true
  const extractor = new RecoveringTextExtractor({ extract: async () => { if (fail) throw new Error('image is missing'); return [parsed] } }, async () => { checks += 1 })
  await assert.rejects(extractor.extract([file]), /image is missing/)
  fail = false
  assert.deepEqual(await extractor.extract([file]), [parsed])
  assert.equal(checks, 2)
})

test('a missing or unpinned image setting makes extraction unavailable instead of stopping the service', async () => {
  const extractor = createTextExtractor({ image: undefined, scriptRoot: '/s', workRoot: '/nonexistent/dsh-extraction-test', maxContainers: 1 })
  assert.equal(await extractor.available(), false)
  await assert.rejects(extractor.extract([file]), { status: 503 })
  extractor.close()
})
