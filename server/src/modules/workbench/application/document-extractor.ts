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
  const source = decodeUtf8(bytes)
  if (!source.trim()) throw extractionError('FILE_NO_EXTRACTABLE_TEXT', '文件中没有可提取的文本内容')
  return extension === '.csv' ? extractCsv(source) : extractText(source)
}

function extractText(source: string): DocumentExtractionResult {
  const text = normalizeExtractedText(source)
  const rowCount = lineCount(text)
  if (Buffer.byteLength(text) <= MAX_EXTRACTED_TEXT_BYTES) return { detectedType: 'text', text, rowCount }
  const notice = `（${PARTIAL_TEXT_MARK}：文件较长，以下为开头部分；完整内容请读取原始文件。）\n\n`
  return { detectedType: 'text', text: notice + cutUtf8(text, MAX_EXTRACTED_TEXT_BYTES - Buffer.byteLength(notice)), rowCount }
}

/** Room for the summary in front of the rows. */
const CSV_SUMMARY_BYTES = 400

function extractCsv(source: string): DocumentExtractionResult {
  const limit = MAX_EXTRACTED_TEXT_BYTES - CSV_SUMMARY_BYTES
  const lines: string[] = []
  let used = 0
  let rows = 0
  let columns = 0
  let partial = false
  // Rows are counted to the end but kept only up to the limit, so a large file is not held twice.
  readCsv(source, row => {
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
    ? `# CSV 文件摘要（${PARTIAL_TEXT_MARK}）\n完整数据请读取原始文件。\n行数：${rows}；最大列数：${columns}；以下为前 ${lines.length} 行`
    : `# CSV 文件摘要\n行数：${rows}；最大列数：${columns}`
  return { detectedType: 'csv', text: normalizeExtractedText(`${summary}\n\n${lines.join('\n')}`), rowCount: rows }
}

function readCsv(source: string, onRow: (row: string[]) => void) {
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
    else if (!quoted && character === ',') { row.push(value); value = '' }
    else if (!quoted && (character === '\n' || character === '\r')) {
      if (character === '\r' && source[index + 1] === '\n') index += 1
      finishRow()
    } else value += character
  }
  if (value || row.length) finishRow()
  if (quoted) throw extractionError('CSV_QUOTE_INVALID', 'CSV 存在未闭合的引号')
}

function decodeUtf8(bytes: Buffer) {
  if (bytes.includes(0)) throw extractionError('TEXT_BINARY_CONTENT', '文本文件包含二进制内容')
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
}

function lineCount(value: string) {
  return value ? value.split(/\r?\n/).length : 0
}

function extractionError(code: string, message: string) {
  const error = new Error(message) as Error & { code?: string }
  error.code = code
  return error
}
