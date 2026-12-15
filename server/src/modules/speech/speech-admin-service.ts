import { randomUUID } from 'node:crypto'

import type { AuditTrail } from '../../domain/audit-trail.ts'
import type { PlatformSettingChange, PlatformSettingView } from '../../domain/platform-settings.ts'
import { invalidRequest, stateConflict } from '../../domain/request-errors.ts'
import { tenantId } from '../../domain/tenant.ts'
import type { DatabaseClient } from '../../infrastructure/postgres/database.ts'
import { requireAdminModuleActor, requirePlatformAdminOnly } from '../authorization/admin-actor.ts'
import type { PostgresEncryptedCredentialStore } from '../tool/postgres-encrypted-credential-store.ts'
import type { PostgresSpeechUsageStore, SpeechUsageSummary } from './postgres-speech-usage-store.ts'
import {
  credentialHint,
  DEFAULT_SPEECH_MODEL,
  DEFAULT_SPEECH_WS_URL,
  normalizeSpeechApiKey,
  normalizeSpeechModel,
  normalizeSpeechProvider,
  normalizeSpeechWsUrl,
  SPEECH_MODELS,
  speechCredentialRefId,
  type PostgresSpeechSettings,
  type SpeechProvider,
} from './speech-settings.ts'

export const SPEECH_MAX_DURATION_KEY = 'speech.max_duration_seconds'

/** 单次最长时长存在「平台配置」：读写都经平台配置服务，保存时由它在事务内复核“平台配置”修改权限并比对版本。 */
export interface SpeechDurationSettings {
  list(): Promise<PlatformSettingView[]>
  save(changes: PlatformSettingChange[], actorId: string): Promise<PlatformSettingView[]>
}

export interface SpeechAdminSettings {
  enabled: boolean
  provider: SpeechProvider
  model: string
  models: string[]
  wsUrl: string
  credentialHint: string | null
  /** `admin`：管理端保存的 Key；`deployment`：部署配置的初始 Key；null：未配置。 */
  credentialSource: 'admin' | 'deployment' | null
  /** 员工端此刻能否使用：开关开启且 Key 能读出。 */
  available: boolean
  maxDuration: { value: number; revision: number; min: number; max: number }
}

export interface SpeechAdminUpdate {
  enabled?: boolean
  provider?: string
  model?: string
  wsUrl?: string
  apiKey?: string
  maxDuration?: { value: unknown; revision: unknown }
}

/**
 * 管理端「模型治理 → 语音识别」（语音输入方案 4.2）。查看与开关、模型按“模型”模块权限；
 * 服务商、上游地址与 API Key 只限平台管理员（服务端会带着 Key 连接上游地址）；单次最长时长属「平台配置」。
 * API Key 只写不读，读取只返回末四位。
 */
export class PostgresSpeechAdminService {
  private readonly database: DatabaseClient
  private readonly audit: AuditTrail
  private readonly settings: PostgresSpeechSettings
  private readonly usageStore: PostgresSpeechUsageStore
  private readonly duration: SpeechDurationSettings
  private readonly credentials: PostgresEncryptedCredentialStore | undefined

  constructor(
    database: DatabaseClient,
    audit: AuditTrail,
    settings: PostgresSpeechSettings,
    usage: PostgresSpeechUsageStore,
    duration: SpeechDurationSettings,
    credentials?: PostgresEncryptedCredentialStore,
  ) {
    this.database = database
    this.audit = audit
    this.settings = settings
    this.usageStore = usage
    this.duration = duration
    this.credentials = credentials
  }

  async overview(): Promise<SpeechAdminSettings> {
    const [row, views] = await Promise.all([this.settings.row(), this.duration.list()])
    const duration = views.find(view => view.key === SPEECH_MAX_DURATION_KEY)
    if (!duration) throw new Error(`平台配置缺少 ${SPEECH_MAX_DURATION_KEY}`)
    const readable = row ? await this.settings.credentialReadable(row) : false
    return {
      enabled: row?.enabled ?? true,
      provider: row?.provider ?? 'dashscope',
      model: row?.model ?? DEFAULT_SPEECH_MODEL,
      models: [...SPEECH_MODELS],
      wsUrl: row?.wsUrl ?? DEFAULT_SPEECH_WS_URL,
      credentialHint: row?.credentialHint ?? null,
      credentialSource: !row ? null : row.credentialRef ? 'admin' : readable ? 'deployment' : null,
      available: Boolean(row?.enabled) && readable,
      maxDuration: { value: duration.value, revision: duration.revision, min: duration.min, max: duration.max },
    }
  }

  async usage(): Promise<SpeechUsageSummary> {
    return this.usageStore.summary()
  }

  async update(actorId: string, input: SpeechAdminUpdate): Promise<SpeechAdminSettings> {
    await requireAdminModuleActor(this.database, actorId, 'model', 'write')
    const existing = await this.settings.row()
    const current = {
      enabled: existing?.enabled ?? true,
      provider: existing?.provider ?? 'dashscope' as SpeechProvider,
      model: existing?.model ?? DEFAULT_SPEECH_MODEL,
      wsUrl: existing?.wsUrl ?? DEFAULT_SPEECH_WS_URL,
    }
    const next = {
      enabled: input.enabled ?? current.enabled,
      provider: input.provider === undefined ? current.provider : normalizeSpeechProvider(input.provider),
      model: input.model === undefined ? current.model : normalizeSpeechModel(input.model),
      wsUrl: input.wsUrl === undefined ? current.wsUrl : normalizeSpeechWsUrl(input.wsUrl),
    }
    const apiKey = normalizeSpeechApiKey(input.apiKey)
    const urlChanged = next.wsUrl !== current.wsUrl
    const sensitive = Boolean(apiKey) || urlChanged || next.provider !== current.provider
    const changed = sensitive || next.enabled !== current.enabled || next.model !== current.model
      || (!existing && (input.enabled !== undefined || input.model !== undefined))

    if (sensitive) await requirePlatformAdminOnly(this.database, actorId, '只有平台管理员可以修改语音识别的服务商、上游地址与 API Key')
    // 已有的 Key（管理端保存的或部署配置的）只发往原地址：更换地址必须同时填写 Key，避免把 Key 带到新主机。
    const hasKey = Boolean(existing?.credentialRef) || (existing ? await this.settings.credentialReadable(existing) : false)
    if (urlChanged && !apiKey && hasKey) throw invalidRequest('更换上游地址时须重新填写 API Key')
    if (apiKey && !this.credentials) throw stateConflict('服务未配置 DSH_CREDENTIAL_MASTER_KEY，不能保存 API Key')

    // 单次最长时长先保存：平台配置服务在事务内复核“平台配置”修改权限与版本，不通过时其余设置也不写。
    if (input.maxDuration) {
      await this.duration.save([{ key: SPEECH_MAX_DURATION_KEY, value: input.maxDuration.value, revision: input.maxDuration.revision }], actorId)
    }
    if (!changed) return this.overview()

    await this.database.begin(async transaction => {
      if (apiKey) {
        await transaction`
          insert into credential_refs (id, tenant_id, backend, external_ref, status, last_verified_at, updated_by)
          values (${speechCredentialRefId}, ${tenantId}, 'dsh-managed', 'speech:api-key', 'configured', null, ${actorId})
          on conflict (id) do update set status = 'configured', updated_by = excluded.updated_by, updated_at = now()
        `
        const [secret] = await transaction<{ exists: boolean }[]>`
          select exists (
            select 1 from credential_secrets where tenant_id = ${tenantId} and credential_ref_id = ${speechCredentialRefId}
          ) as exists
        `
        const write = { tenantId, credentialRefId: speechCredentialRefId, bearerToken: apiKey, actorId }
        if (secret?.exists) await this.credentials!.rotate(transaction, write)
        else await this.credentials!.create(transaction, write)
      }
      const credentialRef = apiKey ? speechCredentialRefId : existing?.credentialRef ?? null
      const hint = apiKey ? credentialHint(apiKey) : existing?.credentialHint ?? null
      await transaction`
        insert into speech_settings (tenant_id, enabled, provider, model, ws_url, credential_ref_id, credential_hint, updated_by)
        values (${tenantId}, ${next.enabled}, ${next.provider}, ${next.model}, ${next.wsUrl}, ${credentialRef}, ${hint}, ${actorId})
        on conflict (tenant_id) do update
           set enabled = excluded.enabled, provider = excluded.provider, model = excluded.model, ws_url = excluded.ws_url,
               credential_ref_id = excluded.credential_ref_id, credential_hint = excluded.credential_hint,
               updated_by = excluded.updated_by, updated_at = now()
      `
    })

    const parts = [
      next.enabled !== current.enabled || !existing ? (next.enabled ? '开启' : '关闭') : null,
      next.provider !== current.provider ? `服务商 ${next.provider}` : null,
      next.model !== current.model ? `模型 ${next.model}` : null,
      urlChanged ? `上游地址 ${next.wsUrl}` : null,
      apiKey ? '已更换 API Key' : null,
    ].filter(Boolean)
    await this.audit.appendAudit(actorId, 'speech.settings.update', tenantId, 'success', `trace-speech-${randomUUID()}`,
      `更新语音识别设置：${parts.join('，') || '无变化'}`, 'speech_settings')
    return this.overview()
  }
}
