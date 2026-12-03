<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Search } from '@element-plus/icons-vue'

import { adminApi } from '@/api/client'
import type {
  ErrorKind,
  ErrorLookupResult,
  ErrorOccurrence,
  ErrorOccurrenceDetail,
  ErrorOccurrencePart,
  ErrorRange,
  ErrorSource,
  OccurrenceSource,
  RunProblemSummary,
} from '@/types/domain'

/**
 * 错误记录（错误记录方案 6.5；逐条展示见错误记录定位优化方案 6.4，EL-S1）：“错误”标签逐条列出每次失败，
 * 链路编号相同的员工端、管理端与服务端记录合并为一条；“运行问题”读取已有运行记录（EL-S2 前仍为汇总）。
 * 只读，不显示请求体、对话正文、查询参数或接口原始路径。
 */
type ViewMode = 'issues' | 'runs'

const route = useRoute()
const router = useRouter()
const queryText = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 128) : ''
// 运营概览“运行成功率”跳转带 `?view=runs&range=<周期>`（运营概览改版方案 6.4）；Session 详情回到本页带
// `?q=<运行编号>&range=90d&offline=1&notice=1`，与按钮上的条数同一口径。
const view = ref<ViewMode>(route.query.view === 'runs' ? 'runs' : 'issues')
const range = ref<ErrorRange>(['7d', '30d', '90d'].includes(String(route.query.range)) ? route.query.range as ErrorRange : '7d')
const source = ref<OccurrenceSource | 'all'>('all')
const includeOffline = ref(route.query.offline === '1')
const includeNotice = ref(route.query.notice === '1')
const searchInput = ref(queryText(route.query.q))
const search = ref(searchInput.value)
const sameGroup = ref<{ id: string; label: string }>()
const items = ref<ErrorOccurrence[]>([])
const nextCursor = ref<string | null>(null)
const hidden = ref({ offline: 0, notice: 0 })
const runProblems = ref<RunProblemSummary>()
const loading = ref(false)
const loadingMore = ref(false)
const error = ref('')
const drawerOpen = ref(false)
const detail = ref<ErrorOccurrenceDetail>()
const detailLoading = ref(false)
/** 搜索的是运行编号或链路编号时，列出关联的运行（没有错误记录的运行也能查到）。 */
const lookup = ref<ErrorLookupResult>()
let listRequest = 0

const rangeOptions: Array<{ value: ErrorRange; label: string }> = [
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: '90d', label: '近 90 天' },
]
const sourceOptions: Array<{ value: OccurrenceSource | 'all'; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'workbench', label: '员工端' },
  { value: 'admin', label: '管理端' },
  { value: 'server', label: '服务端' },
]
const sourceLabels: Record<ErrorSource, string> = { workbench: '员工端', admin: '管理端', server: '服务端', process: '服务端' }
const kindLabels: Record<ErrorKind, string> = {
  render: '页面渲染错误', script: '脚本错误', promise: '未处理异常', api: '接口失败', notice: '失败提示', load: '资源加载失败',
  stream: '实时流断开', http: '服务端失败', uncaught: '进程异常', overflow: '新增问题过多',
}
const failureLabels = { http: '接口返回错误', network: '网络失败', timeout: '超时', offline: '设备离线' } as const
const runStatusLabels: Record<string, string> = {
  queued: '排队中', running: '执行中', cancel_requested: '取消中', succeeded: '已完成', failed: '失败', cancelled: '已取消',
}

const runCards = computed(() => {
  const summary = runProblems.value
  if (!summary) return []
  const share = (value: number) => summary.totalRuns ? `占全部运行 ${(value / summary.totalRuns * 100).toFixed(1)}%` : '本周期没有运行'
  return [
    { label: '失败', value: summary.failed, sub: share(summary.failed) },
    { label: '超时', value: summary.timedOut, sub: '运行时长达到上限' },
    { label: '取消', value: summary.cancelled, sub: share(summary.cancelled) },
    { label: '成功但没有回答', value: summary.emptyAnswer, sub: '运行完成、回答为空' },
  ]
})

function time(value: string, seconds = false) {
  const date = new Date(value)
  const pad = (number: number) => String(number).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}${seconds ? `:${pad(date.getSeconds())}` : ''}`
}

/** 服务端消息形如 `503 EXECUTION_CONTAINER_UNAVAILABLE：执行容器不可用`，取出状态码与错误码。 */
function serverResult(message: string) {
  const match = /^(\d{3}) ([A-Za-z0-9_]+)：/.exec(message)
  return match ? `${match[1]} ${match[2]}` : null
}

function resultText(item: Pick<ErrorOccurrence, 'failure' | 'message' | 'sources'>) {
  const server = item.sources.includes('server') ? serverResult(item.message) : null
  if (server) return server
  if (item.failure && item.failure !== 'http') return failureLabels[item.failure]
  const status = /^接口返回 (\d{3})/.exec(item.message)
  return status ? `接口返回 ${status[1]}` : item.message
}

/** 列表与详情的标题：接口类为“接口名 · 结果”，其余为错误说明。 */
function titleOf(item: ErrorOccurrence) {
  if (item.endpoint && (item.kind === 'api' || item.kind === 'http' || item.kind === 'stream')) {
    const name = item.endpointName ?? (item.endpoint === '未登记接口' ? '未登记接口' : '接口')
    return item.kind === 'stream' ? `${name} · ${item.message}` : `${name} · ${resultText(item)}`
  }
  return item.message
}

/** 页面（服务端记录的“页面”就是接口模板，不重复显示）、版本与 1 分钟内的重复次数。 */
function pageLine(item: ErrorOccurrence) {
  const page = item.route && item.route !== item.endpoint ? item.route : ''
  return [page, item.release ?? '', item.repeatCount > 1 ? `1 分钟内重复 ${item.repeatCount} 次` : ''].filter(Boolean).join(' · ') || '—'
}

function userText(item: Pick<ErrorOccurrence, 'userName' | 'userId'>) {
  return item.userName ?? item.userId ?? '未登录'
}

function elapsedText(ms: number | null) {
  if (ms === null) return ''
  return ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} 秒` : `${ms} 毫秒`
}

function tags(item: ErrorOccurrence) {
  const list: Array<{ label: string; type: 'danger' | 'primary' | 'warning' | 'info' }> = item.sources.map(value => ({
    label: sourceLabels[value], type: value === 'server' ? 'warning' : value === 'admin' ? 'primary' : 'danger',
  }))
  if (item.notice) list.push({ label: '失败提示', type: 'info' })
  if (item.background) list.push({ label: '页面在后台', type: 'info' })
  if (item.failure === 'offline') list.push({ label: '设备离线', type: 'info' })
  return list
}

function partLabel(part: ErrorOccurrencePart) {
  return part.side === 'server' ? '服务端记录' : `${sourceLabels[part.source]}看到的${part.kind === 'notice' ? '失败提示' : kindLabels[part.kind]}`
}

function sessionLink(runId: string) {
  return { path: '/sessions', query: { runId, from: 'error-records' } }
}

const hiddenText = computed(() => {
  const parts = [
    hidden.value.offline ? `设备离线 ${hidden.value.offline} 条` : '',
    hidden.value.notice ? `只有失败提示的 ${hidden.value.notice} 条` : '',
  ].filter(Boolean)
  return parts.length ? `已隐藏${parts.join('、')}` : ''
})

function filter(cursor?: string) {
  return {
    range: range.value,
    ...(source.value === 'all' ? {} : { source: source.value }),
    includeOffline: includeOffline.value,
    includeNotice: includeNotice.value,
    ...(search.value ? { q: search.value } : {}),
    ...(sameGroup.value ? { groupId: sameGroup.value.id } : {}),
    ...(cursor ? { cursor } : {}),
  }
}

async function loadOccurrences() {
  const current = ++listRequest
  loading.value = true
  try {
    const query = search.value
    const [page, related] = await Promise.all([
      adminApi.getErrorOccurrences(filter()),
      query && /^[A-Za-z0-9_.:-]{1,128}$/.test(query) ? adminApi.lookupErrorRecords(query).catch(() => undefined) : Promise.resolve(undefined),
    ])
    if (current !== listRequest) return
    items.value = page.items
    nextCursor.value = page.nextCursor
    hidden.value = page.hidden
    lookup.value = related?.runs.length ? related : undefined
  } catch (cause) {
    if (current === listRequest) error.value = cause instanceof Error ? cause.message : '错误记录加载失败'
  } finally {
    if (current === listRequest) loading.value = false
  }
}

async function loadMore() {
  if (!nextCursor.value) return
  const current = listRequest
  loadingMore.value = true
  try {
    const page = await adminApi.getErrorOccurrences(filter(nextCursor.value))
    if (current !== listRequest) return
    items.value = [...items.value, ...page.items]
    nextCursor.value = page.nextCursor
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '错误记录加载失败'
  } finally {
    loadingMore.value = false
  }
}

async function loadRunProblems() {
  loading.value = true
  try {
    runProblems.value = await adminApi.getRunProblems(range.value)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '运行问题加载失败'
  } finally {
    loading.value = false
  }
}

function reload() {
  void (view.value === 'issues' ? loadOccurrences() : loadRunProblems())
}

function switchView(mode: ViewMode) {
  view.value = mode
  void router.replace({ query: { ...route.query, view: mode === 'runs' ? 'runs' : undefined } })
  reload()
}

/** 周期与隐藏项写回地址，免得之后搜索或切标签时地址监听按旧参数改回去。 */
function changeFilters() {
  void router.replace({ query: {
    ...route.query,
    range: route.query.range === undefined && range.value === '7d' ? undefined : range.value,
    offline: includeOffline.value ? '1' : undefined,
    notice: includeNotice.value ? '1' : undefined,
  } })
  reload()
}

function runSearch() {
  search.value = searchInput.value.trim().slice(0, 128)
  if (view.value !== 'issues') view.value = 'issues'
  // 去掉 `view`：否则地址仍是 `view=runs`，下面的地址监听会切回“运行问题”。
  void router.replace({ query: { ...route.query, view: undefined, q: search.value || undefined } })
  void loadOccurrences()
}

function clearSearch() {
  searchInput.value = ''
  runSearch()
}

async function openOccurrence(item: ErrorOccurrence) {
  drawerOpen.value = true
  detail.value = undefined
  detailLoading.value = true
  try {
    detail.value = await adminApi.getErrorOccurrence(item.id, range.value)
  } catch (cause) {
    drawerOpen.value = false
    error.value = cause instanceof Error ? cause.message : '错误详情加载失败'
  } finally {
    detailLoading.value = false
  }
}

function showSameGroup() {
  if (!detail.value) return
  sameGroup.value = { id: detail.value.groupId, label: titleOf(detail.value) }
  drawerOpen.value = false
  void loadOccurrences()
}

function clearSameGroup() {
  sameGroup.value = undefined
  void loadOccurrences()
}

onMounted(reload)
// 已在本页时从运营概览、Session 详情等处带参数进入，按新参数切换视图、周期与搜索。
watch(() => [route.query.view, route.query.range, route.query.q, route.query.offline, route.query.notice], ([nextView, nextRange, nextQuery, nextOffline, nextNotice]) => {
  if ([nextView, nextRange, nextQuery, nextOffline, nextNotice].every(value => value === undefined)) return
  const targetView: ViewMode = nextView === 'runs' ? 'runs' : 'issues'
  const targetRange = ['7d', '30d', '90d'].includes(String(nextRange)) ? nextRange as ErrorRange : range.value
  const targetQuery = queryText(nextQuery)
  const targetOffline = nextOffline === '1' || (nextOffline === undefined && includeOffline.value)
  const targetNotice = nextNotice === '1' || (nextNotice === undefined && includeNotice.value)
  if (targetView === view.value && targetRange === range.value && targetQuery === search.value
    && targetOffline === includeOffline.value && targetNotice === includeNotice.value) return
  view.value = targetView
  range.value = targetRange
  search.value = targetQuery
  searchInput.value = targetQuery
  includeOffline.value = targetOffline
  includeNotice.value = targetNotice
  reload()
})
</script>

<template>
  <div class="ops-page error-records-page">
    <el-alert v-if="error" :title="error" type="error" show-icon @close="error = ''" />

    <section class="content-panel content-panel--flush" aria-label="错误记录">
      <div class="status-tabs" role="tablist" aria-label="视图">
        <button class="status-tab" :class="{ active: view === 'issues' }" type="button" role="tab" :aria-selected="view === 'issues'" @click="switchView('issues')">错误</button>
        <button class="status-tab" :class="{ active: view === 'runs' }" type="button" role="tab" :aria-selected="view === 'runs'" @click="switchView('runs')">运行问题</button>
      </div>

      <form class="error-search" role="search" aria-label="搜索错误记录" @submit.prevent="runSearch">
        <el-input
          v-model="searchInput"
          class="error-search__input"
          aria-label="搜索链路编号、运行编号、员工或接口"
          placeholder="链路编号（trace-http-…）、运行编号、员工姓名或接口"
          clearable
          @clear="clearSearch"
        />
        <el-button type="primary" native-type="submit" :icon="Search">搜索</el-button>
        <span class="error-hint">员工报错提示里的“链路编号”可以直接粘贴到这里；员工姓名与接口按开头匹配。</span>
      </form>

      <div class="error-filters">
        <el-radio-group v-model="range" aria-label="时间范围" @change="changeFilters">
          <el-radio-button v-for="option in rangeOptions" :key="option.value" :value="option.value">{{ option.label }}</el-radio-button>
        </el-radio-group>
        <template v-if="view === 'issues'">
          <el-radio-group v-model="source" aria-label="来源" @change="loadOccurrences">
            <el-radio-button v-for="option in sourceOptions" :key="option.value" :value="option.value">{{ option.label }}</el-radio-button>
          </el-radio-group>
          <el-checkbox v-model="includeOffline" @change="changeFilters">显示“设备离线”</el-checkbox>
          <el-checkbox v-model="includeNotice" @change="changeFilters">显示员工看到的失败提示</el-checkbox>
          <span v-if="hiddenText" class="error-hint" role="status">{{ hiddenText }}</span>
        </template>
      </div>

      <template v-if="view === 'issues'">
        <div v-if="sameGroup || search" class="error-active-filters">
          <span v-if="sameGroup" class="error-chip">只看同类：{{ sameGroup.label }}<el-button link type="primary" aria-label="清除同类筛选" @click="clearSameGroup">清除</el-button></span>
          <span v-if="search" class="error-chip">搜索：<span class="mono">{{ search }}</span><el-button link type="primary" aria-label="清除搜索" @click="clearSearch">清除</el-button></span>
        </div>
        <section v-if="lookup" class="error-related" aria-label="关联运行">
          <div v-for="run in lookup.runs" :key="run.runId" class="error-related__run">
            <span>关联运行 <span class="mono">{{ run.runId }}</span> · {{ run.agentName ?? '—' }} · {{ run.requestedBy ?? '—' }} ·
              <span :class="{ 'is-danger': run.status === 'failed' }">{{ runStatusLabels[run.status] ?? run.status }}{{ run.errorCode ? ` · ${run.errorCode}` : '' }}</span></span>
            <router-link class="error-link" :to="sessionLink(run.runId)">在 Session 列表中打开该运行</router-link>
          </div>
        </section>
        <el-table v-loading="loading" class="data-table error-table" :data="items" row-key="id" empty-text="当前筛选范围内没有错误记录" @row-click="openOccurrence">
          <el-table-column label="时间" width="128"><template #default="scope"><span class="nowrap">{{ time(scope.row.occurredAt, true) }}</span></template></el-table-column>
          <el-table-column label="员工 · 终端" width="170">
            <template #default="scope"><div class="stack-cell"><span>{{ userText(scope.row) }}</span><small>{{ scope.row.client ?? '—' }}</small></div></template>
          </el-table-column>
          <el-table-column label="发生了什么" min-width="340">
            <template #default="scope">
              <div class="stack-cell">
                <el-button link class="error-title" :aria-label="`查看错误详情：${titleOf(scope.row)}`" @click.stop="openOccurrence(scope.row)">{{ titleOf(scope.row) }}</el-button>
                <small v-if="scope.row.endpoint" class="mono">{{ scope.row.endpoint }}{{ scope.row.elapsedMs !== null ? ` · ${elapsedText(scope.row.elapsedMs)}` : '' }}</small>
                <small>{{ pageLine(scope.row) }}</small>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="来源" width="170">
            <template #default="scope"><div class="error-tags"><el-tag v-for="tag in tags(scope.row)" :key="tag.label" :type="tag.type" effect="light" size="small">{{ tag.label }}</el-tag></div></template>
          </el-table-column>
          <el-table-column label="关联" width="100">
            <template #default="scope"><router-link v-if="scope.row.runId" class="error-link" :to="sessionLink(scope.row.runId)" @click.stop>打开运行</router-link><span v-else class="is-muted">—</span></template>
          </el-table-column>
        </el-table>
        <div v-if="nextCursor" class="error-more"><el-button :loading="loadingMore" @click="loadMore">加载更多</el-button></div>
      </template>

      <template v-else>
        <div v-loading="loading" class="run-problems">
          <div class="run-problems__cards" aria-label="运行问题概况" role="region">
            <div v-for="card in runCards" :key="card.label" class="run-problems__card">
              <span>{{ card.label }}</span>
              <strong>{{ card.value }}</strong>
              <small>{{ card.sub }}</small>
            </div>
          </div>
          <div class="run-problems__tables">
            <section aria-label="按原因">
              <h3>按原因</h3>
              <el-table class="data-table" :data="runProblems?.reasons ?? []" empty-text="本周期没有运行问题">
                <el-table-column label="原因" min-width="200"><template #default="scope"><div class="stack-cell"><span>{{ scope.row.label }}</span><small class="mono">{{ scope.row.code }}</small></div></template></el-table-column>
                <el-table-column prop="runs" label="运行数" min-width="90" />
                <el-table-column prop="people" label="员工" min-width="80" />
                <el-table-column label="最近" min-width="120"><template #default="scope">{{ time(scope.row.lastAt) }}</template></el-table-column>
              </el-table>
            </section>
            <section aria-label="工具调用失败或被拒绝">
              <h3>工具调用失败或被拒绝</h3>
              <el-table class="data-table" :data="runProblems?.tools ?? []" empty-text="本周期没有工具调用失败">
                <el-table-column label="工具" min-width="140"><template #default="scope"><span class="mono">{{ scope.row.tool }}</span></template></el-table-column>
                <el-table-column prop="failed" label="失败" min-width="80" />
                <el-table-column prop="denied" label="被拒绝" min-width="90" />
                <el-table-column label="主要原因" min-width="160"><template #default="scope"><span class="mono">{{ scope.row.topReason }}</span></template></el-table-column>
              </el-table>
            </section>
          </div>
        </div>
      </template>
    </section>

    <el-drawer v-model="drawerOpen" size="min(600px, 100vw)" title="错误详情">
      <div v-loading="detailLoading" class="error-detail">
        <template v-if="detail">
          <div class="error-detail__hero">
            <div class="error-tags"><el-tag v-for="tag in tags(detail)" :key="tag.label" :type="tag.type" effect="light" size="small">{{ tag.label }}</el-tag></div>
            <h2>{{ titleOf(detail) }}</h2>
            <p>{{ pageLine(detail) }}</p>
          </div>
          <dl class="error-facts">
            <div><dt>时间</dt><dd>{{ time(detail.occurredAt, true) }}{{ detail.repeatCount > 1 ? `（1 分钟内重复 ${detail.repeatCount} 次）` : '' }}</dd></div>
            <div><dt>员工 · 终端</dt><dd>{{ userText(detail) }} · {{ detail.client ?? '—' }}</dd></div>
            <div v-if="detail.endpoint"><dt>接口</dt><dd>{{ detail.endpointName ?? '—' }} <span class="mono">{{ detail.endpoint }}</span></dd></div>
            <div><dt>结果</dt><dd>{{ detail.message }}{{ detail.elapsedMs !== null ? ` · 耗时 ${elapsedText(detail.elapsedMs)}` : '' }}</dd></div>
            <div><dt>页面</dt><dd>{{ detail.route && detail.route !== detail.endpoint ? detail.route : '—' }}{{ detail.background ? '（失败时页面在后台）' : '' }}</dd></div>
            <div><dt>版本</dt><dd>{{ detail.release ?? '—' }}</dd></div>
            <div><dt>链路编号</dt><dd class="mono">{{ detail.traceId ?? '—' }}</dd></div>
            <div><dt>运行编号</dt><dd><span class="mono">{{ detail.runId ?? '—' }}</span>
              <router-link v-if="detail.runId" class="error-link" :to="sessionLink(detail.runId)">在 Session 列表中打开该运行</router-link></dd></div>
          </dl>
          <section v-if="detail.parts.length > 1" aria-label="同一次失败的两端">
            <h3>同一次失败的两端</h3>
            <div v-for="part in detail.parts" :key="part.id" class="error-card">
              <div class="error-card__row"><strong>{{ partLabel(part) }}</strong><small>{{ time(part.occurredAt, true) }}</small></div>
              <span>{{ part.message }}</span>
              <small v-if="part.endpoint || part.failure" class="mono">{{ [part.endpoint, part.failure ? failureLabels[part.failure] : '', elapsedText(part.elapsedMs)].filter(Boolean).join(' · ') }}</small>
            </div>
          </section>
          <section v-if="detail.stack" aria-label="堆栈">
            <h3>堆栈 <small v-if="!detail.sources.includes('server')" :class="detail.stackResolved ? 'is-success' : 'is-muted'">{{ detail.stackResolved ? '已按源码映射还原' : '未还原（缺少该版本的源码映射）' }}</small></h3>
            <pre class="error-stack">{{ detail.stack }}</pre>
          </section>
          <section class="error-same" aria-label="同类记录">
            <span>同类记录 {{ detail.sameGroupCount }} 条（{{ rangeOptions.find(option => option.value === range)?.label }}）</span>
            <el-button @click="showSameGroup">在列表中只看同类</el-button>
          </section>
        </template>
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.error-records-page { display: flex; flex-direction: column; gap: var(--space-4, 16px); }
.error-search { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 12px 16px 0; }
.error-search__input { width: min(460px, 100%); }
.error-active-filters { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 16px 0; }
.error-chip { display: inline-flex; gap: 6px; align-items: center; padding: 4px 10px; border-radius: 6px; background: var(--color-primary-light); color: var(--color-primary); font-size: var(--font-size-caption); }
.error-related { display: flex; flex-direction: column; gap: 6px; padding: 10px 16px 0; font-size: var(--font-size-caption); }
.error-related__run { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; color: var(--color-text-secondary); }
.error-tags { display: flex; flex-wrap: wrap; gap: 4px; }
.error-more { display: flex; justify-content: center; padding: 12px; }
.error-facts { display: grid; grid-template-columns: 1fr; gap: 0; margin: 0; border: 1px solid var(--color-border); border-radius: 8px; }
.error-facts > div { display: grid; grid-template-columns: 96px 1fr; gap: 12px; padding: 8px 12px; border-bottom: 1px solid var(--color-border); font-size: var(--font-size-caption); }
.error-facts > div:last-child { border-bottom: 0; }
.error-facts dt { color: var(--color-text-secondary); }
.error-facts dd { margin: 0; display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; word-break: break-all; }
.error-same { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; padding-top: 12px; border-top: 1px solid var(--color-border); font-size: var(--font-size-caption); }
.run-problems h3, .error-detail h3 { margin: 0 0 8px; font-size: var(--font-size-title); color: var(--color-text-heading); }
.error-hint { margin: 0; color: var(--color-text-secondary); font-size: var(--font-size-caption); }
.error-card { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; border: 1px solid var(--color-border); border-radius: 8px; margin-bottom: 8px; font-size: var(--font-size-caption); }
.error-card small { color: var(--color-text-secondary); word-break: break-all; }
.error-card__row { display: flex; justify-content: space-between; gap: 8px; }
.error-filters { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; padding: 12px 16px; border-bottom: 1px solid var(--color-border); }
.error-title { white-space: normal; text-align: left; height: auto; font-weight: 600; color: var(--color-text-heading); }
.stack-cell { display: flex; flex-direction: column; gap: 2px; align-items: flex-start; }
.stack-cell small { color: var(--color-text-secondary); }
.nowrap { white-space: nowrap; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
.error-card .is-danger, .is-danger { color: var(--color-danger); }
.error-link { color: var(--color-primary); font-size: var(--font-size-caption); }
.error-records-page :deep(.el-table th .cell) { white-space: nowrap; }
.is-success { color: var(--color-success); font-weight: 400; }
.is-muted { color: var(--color-text-secondary); font-weight: 400; }
.run-problems { display: flex; flex-direction: column; gap: 16px; padding: 16px; }
.run-problems__cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
.run-problems__card { display: flex; flex-direction: column; gap: 4px; padding: 14px 16px; border: 1px solid var(--color-border); border-radius: 12px; }
.run-problems__card span, .run-problems__card small { color: var(--color-text-secondary); font-size: var(--font-size-caption); }
.run-problems__card strong { font-size: var(--font-size-metric, 30px); color: var(--color-text-heading); font-weight: 600; }
.run-problems__tables { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 16px; }
.error-detail { display: flex; flex-direction: column; gap: 16px; min-height: 120px; }
.error-detail__hero h2 { margin: 8px 0 4px; font-size: var(--font-size-section); color: var(--color-text-heading); word-break: break-word; }
.error-detail__hero p { margin: 0; color: var(--color-text-secondary); font-size: var(--font-size-caption); }
.error-stack { margin: 0; padding: 12px; border-radius: 8px; background: var(--color-bg-subtle); color: var(--color-text-primary); border: 1px solid var(--color-border); font-size: 12px; line-height: 1.6; white-space: pre-wrap; word-break: break-all; }
</style>
