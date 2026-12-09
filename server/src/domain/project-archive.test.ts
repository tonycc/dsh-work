import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { archiveLimits, normalizeArchiveItems } from './project-archive.ts'

describe('项目档案（项目空间 S2）', () => {
  it('normalizes items and rejects empty, oversized, duplicated or excess entries', () => {
    assert.deepEqual(normalizeArchiveItems(['  结论一  ', '决策二']), { items: ['结论一', '决策二'] })
    assert.deepEqual(normalizeArchiveItems([]), { items: [] })
    assert.ok('error' in normalizeArchiveItems('不是数组'))
    assert.ok('error' in normalizeArchiveItems(['   ']))
    assert.ok('error' in normalizeArchiveItems([1]))
    assert.ok('error' in normalizeArchiveItems(['同一条', ' 同一条']))
    assert.ok('error' in normalizeArchiveItems(['长'.repeat(archiveLimits.maxItemChars + 1)]))
    assert.ok('error' in normalizeArchiveItems(Array.from({ length: archiveLimits.maxItems + 1 }, (_, index) => `第 ${index} 条`)))
  })
})
