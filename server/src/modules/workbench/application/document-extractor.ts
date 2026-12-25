import { extname } from 'node:path'
import { PARTIAL_TEXT_MARK } from '../../../domain/partial-text.ts'
import { cutUtf8, MAX_EXTRACTED_TEXT_BYTES, normalizeExtractedText } from './extracted-text.ts'

export interface DocumentExtractionResult {
  detectedType: 'csv' | 'text'
  text: string
  rowCount: number
}

/**
 * Text and CSV uploads, read in the service process. Office and PDF files go through the extraction
 * container (`container-artifact-text-extractor.ts`). Long files keep their beginning.
 */
export function extractDocument(name: string, bytes: Buffer): DocumentExtractionResult {
  const extension = extname(name).toLowerCase()
  if (extension !== '.csv' && extension !== '.txt' && extension !== '.md') {
    throw extractionError('FILE_TYPE_UNSUPPORTED', '当前仅支持 PDF、DOCX、XLSX、CSV、TXT 和 Markdown')
  }
  const { text: source, encoding } = decodeText(bytes)
  if (!source.trim()) throw extractionError('FILE_NO_EXTRACTABLE_TEXT', '文件中没有可提取的文本内容')
  return extension === '.csv' ? extractCsv(source, encoding) : extractText(source, encoding)
}

function extractText(source: string, encoding: TextEncodingName): DocumentExtractionResult {
  const text = normalizeExtractedText(source)
  const rowCount = lineCount(text)
  if (Buffer.byteLength(text) <= MAX_EXTRACTED_TEXT_BYTES) return { detectedType: 'text', text, rowCount }
  const notice = `（${PARTIAL_TEXT_MARK}：文件较长，以下为开头部分；完整内容请读取原始文件${encodingNote(encoding, '，')}。）\n\n`
  return { detectedType: 'text', text: notice + cutUtf8(text, MAX_EXTRACTED_TEXT_BYTES - Buffer.byteLength(notice)), rowCount }
}

/** Room for the summary in front of the rows. */
const CSV_SUMMARY_BYTES = 400

function extractCsv(source: string, encoding: TextEncodingName): DocumentExtractionResult {
  const limit = MAX_EXTRACTED_TEXT_BYTES - CSV_SUMMARY_BYTES
  const lines: string[] = []
  let used = 0
  let rows = 0
  let columns = 0
  let partial = false
  // Rows are counted to the end but kept only up to the limit, so a large file is not held twice.
  readCsv(source, csvDelimiter(source), row => {
    rows += 1
    columns = Math.max(columns, row.length)
    if (partial) return
    const line = row.map(value => value.replaceAll('\t', ' ')).join('\t')
    const size = Buffer.byteLength(line) + 1
    if (used + size > limit) {
      partial = true
      if (!lines.length) lines.push(cutUtf8(line, limit))
      return
    }
    lines.push(line)
    used += size
  })
  if (!rows) throw extractionError('FILE_NO_EXTRACTABLE_TEXT', '文件中没有可提取的文本内容')
  const summary = partial
    ? `# CSV 文件摘要（${PARTIAL_TEXT_MARK}）\n完整数据请读取原始文件。\n行数：${rows}；最大列数：${columns}${encodingNote(encoding, '；')}；以下为前 ${lines.length} 行`
    : `# CSV 文件摘要\n行数：${rows}；最大列数：${columns}${encodingNote(encoding, '；')}`
  return { detectedType: 'csv', text: normalizeExtractedText(`${summary}\n\n${lines.join('\n')}`), rowCount: rows }
}

/** Excel's "Unicode text" separates columns with tabs even when the file is named .csv. */
function csvDelimiter(source: string) {
  const header = /^[^\r\n]*/.exec(source.trimStart())![0]
  return header.includes('\t') && !header.includes(',') ? '\t' : ','
}

function readCsv(source: string, delimiter: string, onRow: (row: string[]) => void) {
  let row: string[] = []
  let value = ''
  let quoted = false
  const finishRow = () => {
    row.push(value)
    value = ''
    if (row.some(cell => cell.trim())) onRow(row)
    row = []
  }
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (quoted && character === '"' && source[index + 1] === '"') { value += '"'; index += 1 }
    else if (character === '"') quoted = !quoted
    else if (!quoted && character === delimiter) { row.push(value); value = '' }
    else if (!quoted && (character === '\n' || character === '\r')) {
      if (character === '\r' && source[index + 1] === '\n') index += 1
      finishRow()
    } else value += character
  }
  if (value || row.length) finishRow()
  if (quoted) throw extractionError('CSV_QUOTE_INVALID', 'CSV 存在未闭合的引号')
}

type TextEncodingName = 'UTF-8' | 'UTF-16' | 'GB18030'

/**
 * UTF-8, UTF-16 with a byte order mark (Excel's "Unicode text") or GB18030 (the CSV default of
 * Chinese Excel, GBK included). The original file is mounted unchanged, so its encoding is named
 * in the extracted text for programs that read it.
 */
function decodeText(bytes: Buffer): { text: string; encoding: TextEncodingName } {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null
  if (utf16) {
    const text = decodeStrictly(utf16, bytes)
    if (text === null || text.includes('\0')) throw binaryContent()
    return { text, encoding: 'UTF-16' }
  }
  if (bytes.includes(0)) throw binaryContent()
  const utf8 = decodeStrictly('utf-8', bytes)
  if (utf8 !== null) return { text: utf8, encoding: 'UTF-8' }
  const gb18030 = isDamagedUtf8(bytes) ? null : decodeStrictly('gb18030', bytes)
  // Private-use and control characters mean the bytes only happened to fit the encoding.
  if (gb18030 === null || /[\uE000-\uF8FF]|(?![\t\n\f\r])\p{Cc}/u.test(gb18030)) {
    throw extractionError('TEXT_ENCODING_UNSUPPORTED', '无法识别文件的文字编码，请另存为 UTF-8 编码后重新上传')
  }
  return { text: gb18030, encoding: 'GB18030' }
}

function decodeStrictly(encoding: string, bytes: Buffer) {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

/** Mostly readable UTF-8 with a few bad bytes also fits GB18030, but as gibberish. */
function isDamagedUtf8(bytes: Buffer) {
  let readable = 0
  let broken = 0
  for (const character of new TextDecoder('utf-8').decode(bytes)) {
    if (character === '\uFFFD') broken += 1
    else if (character >= '\u0800') readable += 1
  }
  return readable > broken
}

function encodingNote(encoding: TextEncodingName, separator: string) {
  return encoding === 'UTF-8' ? '' : `${separator}原始文件编码：${encoding}`
}

function binaryContent() {
  return extractionError('TEXT_BINARY_CONTENT', '文件内容不是文本；如果是 Excel 文件，请以 .xlsx 格式重新上传')
}

function lineCount(value: string) {
  return value ? value.split(/\r?\n/).length : 0
}

function extractionError(code: string, message: string) {
  const error = new Error(message) as Error & { code?: string }
  error.code = code
  return error
}
