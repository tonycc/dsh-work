import assert from 'node:assert/strict'
import { test } from 'node:test'
import { selectSessionLog } from './dsh-session-logs.ts'

test('会话日志：识别新旧文件名，同一目录只取最高版本', () => {
  assert.equal(selectSessionLog(['session.jsonl']), 'session.jsonl')
  assert.equal(selectSessionLog(['session.v4.jsonl', 'images']), 'session.v4.jsonl')
  assert.equal(selectSessionLog(['session.v10.jsonl', 'session.jsonl', 'session.v4.jsonl']), 'session.v10.jsonl')
  assert.equal(selectSessionLog(['session.v4.jsonl.zst', 'session.v4.jsonl.tmp', 'other.jsonl']), undefined)
})
