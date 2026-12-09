import assert from 'node:assert/strict'
import { test } from 'node:test'
import { progressFromReply } from './project-task-progress.ts'

test('当前进展取最终回复第一个非空行的首句，去掉 Markdown', () => {
  assert.equal(progressFromReply('已汇总 3 个渠道。等退货数据后出总表。'), '已汇总 3 个渠道。')
  assert.equal(progressFromReply('\n## **本期结论**\n\n- 已补充两个区域'), '本期结论')
  assert.equal(progressFromReply('```json\n{"a":1}\n```\n已导出 [明细](https://example.com)；另附说明'), '已导出 明细')
  assert.equal(progressFromReply('Done! Next step pending.'), 'Done!')
})

test('无变化回复与空回复不更新进展，过长截断', () => {
  assert.equal(progressFromReply('无变化：库存与昨日一致。'), null)
  assert.equal(progressFromReply('   \n  '), null)
  const long = '甲'.repeat(120)
  const result = progressFromReply(long)
  assert.equal(result?.length, 80)
  assert.ok(result?.endsWith('…'))
})
