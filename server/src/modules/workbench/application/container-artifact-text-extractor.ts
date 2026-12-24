import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dependencyUnavailable } from '../../../domain/request-errors.ts'
import type { PythonSandboxRequest, SandboxRunResult } from '../../runtime/container-executor.ts'
import { MAX_EXTRACTED_TEXT_BYTES, normalizeExtractedText } from './extracted-text.ts'

/**
 * Text of Office and PDF files, uploaded or produced by a run, comes from a disposable container,
 * never from a parser in the service process (execution isolation 2b-3, attachment parsing plan 4.1).
 * Such files may be crafted to attack a parser; the container runs the platform's extraction script
 * from the execution image under the Python sandbox posture, and only validated text comes back.
 */
export const CONTAINER_EXTRACTOR_VERSION = 'exec-office-v2'

export type BinaryTextType = 'pdf' | 'docx' | 'xlsx' | 'pptx'
export const BINARY_TEXT_TYPES: readonly BinaryTextType[] = ['pdf', 'docx', 'xlsx', 'pptx']

export type ArtifactTextExtraction =
  | { ok: true; detectedType: BinaryTextType; text: string; pageCount: number | null; sheetCount: number | null; rowCount: number | null }
  | { ok: false; detectedType: BinaryTextType; code: string; message: string }

export interface ArtifactTextExtractorPort {
  /**
   * One result per file, in order. File-level problems are `ok: false`, `null` means the file was not
   * tried and may be tried later. Throws when no container could run (no capacity, runtime failure).
   */
  extract(files: BinaryTextFile[]): Promise<Array<ArtifactTextExtraction | null>>
}

export interface BinaryTextFile { name: string; type: BinaryTextType; bytes: Buffer }

/** Longest wait for a free container, and longest run of one container. */
const QUEUE_TIMEOUT_MS = 60_000
const RUN_TIMEOUT_MS = 60_000
/** After a batch failed as a whole its files run one by one, but publishing does not wait longer than this. */
const RETRY_BUDGET_MS = 120_000
const MAX_META_BYTES = 4096
const ENTRY = 'extract_artifact_text.py'

/** Reasons the script may report; anything else is treated as an unreadable file. */
const FAILURES: Record<string, { message: string; suggestion: string }> = {
  PDF_SCANNED: { message: '这份 PDF 是扫描件或图片，无法读取文字', suggestion: '请上传带文字的版本。' },
  PDF_TEXT_UNDECODABLE: { message: '这份 PDF 的文字无法识别', suggestion: '请从原软件重新导出，或上传 Word 版本。' },
  PDF_UNREADABLE: { message: '文件需要密码或已损坏', suggestion: '请取消密码或重新导出后上传。' },
  FILE_UNREADABLE: { message: '文件需要密码或已损坏', suggestion: '请取消密码或重新导出后上传。' },
  TOO_COMPLEX: { message: '文件内容过于复杂，无法解析', suggestion: '请删除不需要的工作表或页面后重新上传。' },
  OUTPUT_LIMIT_EXCEEDED: { message: '文件内容过于复杂，无法解析', suggestion: '请删除不需要的工作表或页面后重新上传。' },
  NO_EXTRACTABLE_TEXT: { message: '文件中没有可读取的文字', suggestion: '请上传带文字的版本。' },
  FILE_TYPE_UNSUPPORTED: { message: '不支持解析该格式', suggestion: '请转换为支持的格式后上传。' },
}

/** What the employee can do about a file that cannot be read; the same file fails again. */
export function extractionFailureSuggestion(code: string): string {
  return (FAILURES[code] ?? FAILURES['FILE_UNREADABLE']!).suggestion
}

const EXTENSIONS: Record<BinaryTextType, string> = { pdf: '.pdf', docx: '.docx', xlsx: '.xlsx', pptx: '.pptx' }

export class ContainerArtifactTextExtractor implements ArtifactTextExtractorPort {
  private readonly executor: { runPythonSandbox(request: PythonSandboxRequest, signal: AbortSignal): Promise<SandboxRunResult> }
  private readonly options: {
    user: string; scriptRoot: string; workRoot: string
    queueTimeoutMs: number; runTimeoutMs: number; retryBudgetMs: number
  }

  constructor(
    executor: ContainerArtifactTextExtractor['executor'],
    /** `scriptRoot` holds only the extraction script; `workRoot` is where per-call input/output directories live. */
    options: Pick<ContainerArtifactTextExtractor['options'], 'user' | 'scriptRoot' | 'workRoot'>
      & Partial<ContainerArtifactTextExtractor['options']>,
  ) {
    this.executor = executor
    this.options = { queueTimeoutMs: QUEUE_TIMEOUT_MS, runTimeoutMs: RUN_TIMEOUT_MS, retryBudgetMs: RETRY_BUDGET_MS, ...options }
  }

  async extract(files: BinaryTextFile[]): Promise<Array<ArtifactTextExtraction | null>> {
    if (!files.length) return []
    const results = await this.run(files)
    if (results) return results
    if (files.length === 1) return [failure(files[0]!.type, 'TOO_COMPLEX')]
    // One file exhausted the container the whole batch shared: find it by running each on its own.
    const deadline = Date.now() + this.options.retryBudgetMs
    const separate: Array<ArtifactTextExtraction | null> = []
    let available = true
    for (const file of files) {
      if (!available || Date.now() >= deadline) {
        separate.push(null)
        continue
      }
      const result = await this.run([file]).catch((error: unknown) => {
        console.warn(`text extraction stopped during a batch: ${error instanceof Error ? error.message : String(error)}`)
        available = false
        return [null]
      })
      separate.push(result ? result[0]! : failure(file.type, 'TOO_COMPLEX'))
    }
    return separate
  }

  /** Runs one container for all files; null when their content used up its memory or time. */
  private async run(files: BinaryTextFile[]): Promise<Array<ArtifactTextExtraction | null> | null> {
    await mkdir(this.options.workRoot, { recursive: true, mode: 0o700 })
    const root = await mkdtemp(join(this.options.workRoot, 'extract-'))
    try {
      const inputRoot = join(root, 'input')
      const outputRoot = join(root, 'output')
      await mkdir(inputRoot, { mode: 0o700 })
      await mkdir(outputRoot, { mode: 0o700 })
      // Names in the container are only the index and the expected extension; the original name never reaches it.
      const names = files.map((file, index) => `${index}${EXTENSIONS[file.type]}`)
      await Promise.all(files.map((file, index) => writeFile(join(inputRoot, names[index]!), file.bytes, { mode: 0o400 })))
      // The output directory is the only host path the container can write: two plain files per input at most.
      const limits = { files: files.length * 2, bytes: files.length * (MAX_EXTRACTED_TEXT_BYTES + MAX_META_BYTES) }
      const result = await this.runContainer({
        user: this.options.user, skillRoot: this.options.scriptRoot, inputRoot, outputRoot, entry: ENTRY, args: names,
        profile: 'extraction', shouldStop: () => outputOverLimit(outputRoot, limits),
      })
      if (!result) return null
      // Stopped for writing more than it may: no file of this batch is trusted, and none is retried.
      if (result.stoppedEarly) return files.map(file => failure(file.type, 'OUTPUT_LIMIT_EXCEEDED'))
      // 137: killed by the kernel for using more memory than the container has.
      if (result.exitCode === 137) return null
      if (result.exitCode !== 0) throw dependencyUnavailable(`解析容器异常退出（${result.exitCode}）：${result.stderr.trim().slice(0, 300)}`)
      if (result.stderr.trim()) console.warn(`text extraction reported: ${result.stderr.trim().slice(0, 300)}`)
      return await Promise.all(files.map((file, index) => readResult(outputRoot, index, file.type)))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  /** Waiting for a container and running it are timed separately: only the second is the file's fault (null). */
  private async runContainer(request: PythonSandboxRequest): Promise<SandboxRunResult | null> {
    const controller = new AbortController()
    let phase: 'queued' | 'running' | 'queue-timeout' | 'run-timeout' = 'queued'
    let timer = setTimeout(() => { phase = 'queue-timeout'; controller.abort() }, this.options.queueTimeoutMs)
    try {
      return await this.executor.runPythonSandbox({
        ...request,
        onStart: () => {
          clearTimeout(timer)
          phase = 'running'
          timer = setTimeout(() => { phase = 'run-timeout'; controller.abort() }, this.options.runTimeoutMs)
        },
      }, controller.signal)
    } catch (error) {
      const reached = phase as string
      if (reached === 'run-timeout') return null
      if (reached === 'queue-timeout') throw dependencyUnavailable('等待解析容器超时')
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}

function failure(type: BinaryTextType, code: string): ArtifactTextExtraction {
  const known = FAILURES[code] ? code : 'FILE_UNREADABLE'
  return { ok: false, detectedType: type, code: known, message: FAILURES[known]!.message }
}

/** Polled while the container runs: more files or bytes than expected, or anything but plain files, stops it. */
async function outputOverLimit(outputRoot: string, limits: { files: number; bytes: number }): Promise<boolean> {
  const names = await readdir(outputRoot).catch(() => [])
  if (names.length > limits.files) return true
  let bytes = 0
  for (const name of names) {
    const details = await lstat(join(outputRoot, name)).catch(() => null)
    if (!details) continue
    if (!details.isFile()) return true
    bytes += details.size
  }
  return bytes > limits.bytes
}

async function readResult(outputRoot: string, index: number, type: BinaryTextType): Promise<ArtifactTextExtraction> {
  const failed = (code: string) => failure(type, code)
  const meta = await readBounded(join(outputRoot, `${index}.json`), MAX_META_BYTES)
  if (!Buffer.isBuffer(meta)) return failed('FILE_UNREADABLE')
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(meta.toString('utf8')) as Record<string, unknown>
  } catch {
    return failed('FILE_UNREADABLE')
  }
  if (parsed['ok'] !== true) return failed(typeof parsed['code'] === 'string' ? parsed['code'] : 'FILE_UNREADABLE')
  // The script names the type it parsed; it must be the one the platform asked for.
  if (parsed['detected_type'] !== type) return failed('FILE_UNREADABLE')
  const bytes = await readBounded(join(outputRoot, `${index}.txt`), MAX_EXTRACTED_TEXT_BYTES)
  if (!Buffer.isBuffer(bytes)) return failed(bytes === 'too_large' ? 'OUTPUT_LIMIT_EXCEEDED' : 'FILE_UNREADABLE')
  let text: string
  try {
    text = normalizeExtractedText(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return failed('FILE_UNREADABLE')
  }
  if (!text) return failed('NO_EXTRACTABLE_TEXT')
  return {
    ok: true, detectedType: type, text,
    pageCount: count(parsed['page_count']), sheetCount: count(parsed['sheet_count']), rowCount: count(parsed['row_count']),
  }
}

/**
 * Reads a file the container wrote; `invalid` when it is missing or not a plain file.
 * lstat: the output directory is shared with the container, so a symbolic link there would resolve
 * on the host. The container has already been removed, so nothing can swap the file afterwards.
 */
async function readBounded(path: string, maxBytes: number): Promise<Buffer | 'invalid' | 'too_large'> {
  const details = await lstat(path).catch(() => null)
  if (!details?.isFile() || details.nlink !== 1) return 'invalid'
  if (details.size > maxBytes) return 'too_large'
  return readFile(path)
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}
