import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { extractDocument } from './document-extractor.ts'
import { cutUtf8, MAX_EXTRACTED_TEXT_BYTES } from './extracted-text.ts'

describe('document extractor', () => {
  it('preserves quoted CSV fields and reports the row count', () => {
    const result = extractDocument('inventory.csv', Buffer.from('物料,说明,库存\nA-01,"华东,成品",120\n'))
    assert.equal(result.detectedType, 'csv')
    assert.equal(result.rowCount, 2)
    assert.equal(result.text, '# CSV 文件摘要\n行数：2；最大列数：3\n\n物料\t说明\t库存\nA-01\t华东,成品\t120')
  })

  it('keeps the first rows of a large CSV and says how many there are', () => {
    const rows = Array.from({ length: 30_000 }, (_, index) => `${index},物料${index}`)
    const result = extractDocument('明细.csv', Buffer.from(['编号,名称', ...rows].join('\n')))
    assert.equal(result.rowCount, 30_001)
    assert.ok(Buffer.byteLength(result.text) <= MAX_EXTRACTED_TEXT_BYTES)
    const [first, , summary, , header, row] = result.text.split('\n')
    assert.equal(first, '# CSV 文件摘要（仅含部分内容）')
    const shown = Number(/^行数：30001；最大列数：2；以下为前 (\d+) 行$/.exec(summary!)?.[1])
    assert.equal(result.text.split('\n').length - 4, shown)
    assert.deepEqual([header, row], ['编号\t名称', '0\t物料0'])
  })

  it('accepts more than 200 columns and cuts a row that is itself over the limit', () => {
    assert.match(extractDocument('宽表.csv', Buffer.from(Array(300).fill('x').join(','))).text, /最大列数：300/)
    const result = extractDocument('一行.csv', Buffer.from(Array(150_000).fill('值').join(',')))
    assert.ok(Buffer.byteLength(result.text) <= MAX_EXTRACTED_TEXT_BYTES)
    assert.match(result.text, /仅含部分内容.*\n.*\n行数：1；最大列数：150000；以下为前 1 行/)
  })

  it('keeps a text of exactly the limit whole and only the beginning of a longer one', () => {
    const fits = 'x'.repeat(MAX_EXTRACTED_TEXT_BYTES)
    assert.equal(extractDocument('a.txt', Buffer.from(fits)).text, fits)
    const result = extractDocument('长文.md', Buffer.from('中'.repeat(100_000)))
    assert.ok(Buffer.byteLength(result.text) <= MAX_EXTRACTED_TEXT_BYTES)
    assert.match(result.text, /^（仅含部分内容：[^\n]*）\n\n中+$/, 'no character is cut in half')
  })

  it('cuts by UTF-8 bytes without splitting a character', () => {
    assert.equal(cutUtf8('中文', 5), '中')
    assert.equal(cutUtf8('中文', 6), '中文')
    assert.equal(cutUtf8('a😀b', 4), 'a')
    assert.equal(cutUtf8('中', 0), '')
  })

  it('reads UTF-16 and GB18030 files and names the encoding of the original', () => {
    const utf16le = Buffer.from('\uFEFF物料\t说明\nA-01\t华东,成品\n', 'utf16le')
    const expected = '# CSV 文件摘要\n行数：2；最大列数：2；原始文件编码：UTF-16\n\n物料\t说明\nA-01\t华东,成品'
    assert.equal(extractDocument('unicode.csv', utf16le).text, expected)
    assert.equal(extractDocument('unicode.csv', Buffer.from(utf16le).swap16()).text, expected)

    // “名称,数量\n物料甲,3\n”，中文 Excel 另存 CSV 的默认编码。
    const gbk = Buffer.from('c3fbb3c62ccafdc1bf0aceefc1cfbcd72c330a', 'hex')
    assert.equal(extractDocument('gbk.csv', gbk).text, '# CSV 文件摘要\n行数：2；最大列数：2；原始文件编码：GB18030\n\n名称\t数量\n物料甲\t3')
    assert.equal(extractDocument('gbk.txt', gbk).text, '名称,数量\n物料甲,3')
    const long = Buffer.concat([gbk, Buffer.alloc(MAX_EXTRACTED_TEXT_BYTES, 'x')])
    assert.match(extractDocument('gbk.md', long).text, /^（仅含部分内容：[^\n]*读取原始文件，原始文件编码：GB18030。）/)
  })

  it('reports damaged or unknown text instead of returning gibberish', () => {
    const damaged = Buffer.concat([Buffer.from('名称,数量\n物料甲,3\n'), Buffer.from([0xff])])
    const damagedInside = Buffer.concat([Buffer.from('名称,数量\n物料'), Buffer.from([0xe7, 0x94]), Buffer.from(',3个\n')])
    for (const bytes of [damaged, damagedInside, Buffer.from([0x61, 0xff, 0x62]), Buffer.from([0xc3, 0xfb, 0x01])]) {
      assert.throws(() => extractDocument('a.csv', bytes), errorWithCode('TEXT_ENCODING_UNSUPPORTED'))
    }
    assert.throws(() => extractDocument('改名.csv', Buffer.from([0x50, 0x4b, 3, 4, 20, 0, 0, 0])), errorWithCode('TEXT_BINARY_CONTENT'))
  })

  it('rejects binary content, unterminated CSV quotes and empty files with actionable codes', () => {
    assert.throws(() => extractDocument('binary.txt', Buffer.from([0xff, 0xfe, 0x00])), errorWithCode('TEXT_BINARY_CONTENT'))
    assert.throws(() => extractDocument('broken.csv', Buffer.from('name,value\n"broken,1')), errorWithCode('CSV_QUOTE_INVALID'))
    for (const name of ['a.txt', 'a.csv']) assert.throws(() => extractDocument(name, Buffer.from(' \n,\n'.slice(0, name === 'a.txt' ? 2 : 4))), errorWithCode('FILE_NO_EXTRACTABLE_TEXT'))
    assert.throws(() => extractDocument('report.pdf', Buffer.from('%PDF-1.4')), errorWithCode('FILE_TYPE_UNSUPPORTED'))
  })
})

function errorWithCode(code: string) {
  return (error: unknown) => error instanceof Error && 'code' in error && error.code === code
}

it('a long run of blanks inside a line does not block the service', () => {
  const started = performance.now()
  const result = extractDocument('空白.txt', Buffer.from(`甲${' '.repeat(190_000)}乙  \n丙`))
  assert.ok(performance.now() - started < 1_000)
  assert.ok(result.text.endsWith('乙\n丙'))
})
