/**
 * Agent 能力开关注册表：每个开关在这里占一行，定义、API、指纹、内置工具装配与管理端开关列表都按本表遍历。
 *
 * 新增一个开关：在本表末尾加一行；开关影响运行时装配时，再在派发处加装配逻辑。不再新增迁移列，也不改 SQL。
 * 顺序即管理端开关的展示顺序，也是配置指纹中的键顺序：只在末尾追加，调整顺序会让编辑中的草稿修订失效一次。
 */

export interface AgentCapabilityDefinition {
  /** `agent_spec.capabilities` 中的键。 */
  key: string
  /** API 与管理端表单字段，保持既有字段名不变。 */
  apiField: string
  /** 管理端能力页的标题、开关文字与说明。 */
  label: string
  switchLabel: string
  description: string
  /**
   * 晚于既有定义与验证证据加入的开关：关闭时不写入 spec、也不进配置指纹，升级不改变已有定义的形状。
   * 早期开关（联网搜索、项目任务）始终写入。
   */
  introducedAfterEvidence: boolean
  /** 开启后由 Agent 版本装配的内置工具（注册表中 assembly 为 agent-opt-in 的工具）。 */
  builtinTools: readonly string[]
  /**
   * 过渡期的扁平列：写入时由定义派生，只供尚未改读 agent_spec 的外部读取方使用；扁平列删除后去掉。
   * 新开关不需要扁平列。
   */
  legacyColumn?: string
}

export const AGENT_CAPABILITIES = [
  {
    key: 'webSearch', apiField: 'webSearchEnabled', label: '联网搜索', switchLabel: '允许联网搜索',
    description: '开启后 Agent 可使用 web_search 检索公开网页，查询内容会发送到外部搜索服务。读取与生成工作区文件等基础工具始终由平台提供；需要联网搜索的 Skill 只能在开启后引用。',
    introducedAfterEvidence: false, builtinTools: ['web_search'], legacyColumn: 'web_search_enabled',
  },
  {
    key: 'projectTasks', apiField: 'projectTasksEnabled', label: '项目任务管理', switchLabel: '允许查看与维护项目任务',
    description: '开启后，该 Agent 在其所在的项目空间（群组）中可由成员发起运行时查看与维护项目任务；写入按发起人权限执行，Agent 新建的 Agent 任务执行规则为手动。个人对话与系统运行不装配这些工具。',
    introducedAfterEvidence: false, builtinTools: [], legacyColumn: 'project_tasks_enabled',
  },
  {
    key: 'agentRecommendation', apiField: 'agentRecommendationEnabled', label: '推荐其他 AI 同事', switchLabel: '可推荐其他 AI 同事',
    description: '开启后，员工在个人对话中问“该找谁”或问题更适合其他 AI 同事时，该 Agent 可在回复下推荐同事卡片，员工点击后与该同事开始新对话。只推荐员工本人可用的 AI 同事；团队空间、定时任务与发布验证不装配。',
    introducedAfterEvidence: true, builtinTools: [], legacyColumn: 'agent_recommendation_enabled',
  },
  {
    key: 'skillCreation', apiField: 'skillCreationEnabled', label: '创建 Skill', switchLabel: '可创建 Skill',
    description: '开启后，该 Agent 可在员工个人对话中查看员工已能使用的 Skill，并把写好的 Skill 保存为草稿；草稿作为卡片显示在回复下，由员工决定是否提交平台管理员审核。团队空间、定时任务与发布验证不装配。',
    introducedAfterEvidence: true, builtinTools: [], legacyColumn: 'skill_creation_enabled',
  },
  {
    key: 'webFetch', apiField: 'webFetchEnabled', label: '读取网页', switchLabel: '允许读取网页',
    description: '开启后 Agent 可打开公网网页读取正文，但只能打开员工在对话中给出的网址，以及联网搜索结果中的网址；网址含密钥、个人信息或保密词时不会打开，每次运行的读取次数有上限，在管理端“平台配置”中设定（默认 10 次）。内网页面与需要登录的页面打不开，请改用附件或知识库。',
    introducedAfterEvidence: true, builtinTools: ['web_fetch'], legacyColumn: 'web_fetch_enabled',
  },
] as const satisfies readonly AgentCapabilityDefinition[]

type Registry = typeof AGENT_CAPABILITIES
export type AgentCapabilityKey = Registry[number]['key']
export type AgentCapabilityField = Registry[number]['apiField']
/** 全部能力开关（API 字段名 → 是否开启）。 */
export type AgentCapabilityFlags = { [Field in AgentCapabilityField]: boolean }
type EarlyCapability = Extract<Registry[number], { introducedAfterEvidence: false }>
type LateCapability = Extract<Registry[number], { introducedAfterEvidence: true }>
/** `agent_spec.capabilities` 中的开关部分：早期开关必填，晚加入的开关只在开启时写入。 */
export type AgentSpecCapabilitySwitches =
  & { [Entry in EarlyCapability as Entry['key']]: boolean }
  & { [Entry in LateCapability as Entry['key']]?: boolean }

function field(source: object, name: string): unknown {
  return (source as Record<string, unknown>)[name]
}

/** 管理端能力页用到的字段（不含内部装配信息）。 */
export interface AgentCapabilityDescriptor {
  key: string
  apiField: string
  label: string
  switchLabel: string
  description: string
}

export function agentCapabilityDescriptors(
  registry: readonly AgentCapabilityDefinition[] = AGENT_CAPABILITIES,
): AgentCapabilityDescriptor[] {
  return registry.map(({ key, apiField, label, switchLabel, description }) => ({ key, apiField, label, switchLabel, description }))
}

/** 把输入中的开关规范为布尔值；未给出或非 true 即关闭。 */
export function normalizeCapabilityFlags(
  input: object,
  registry: readonly AgentCapabilityDefinition[] = AGENT_CAPABILITIES,
): AgentCapabilityFlags {
  return Object.fromEntries(registry.map(entry => [entry.apiField, field(input, entry.apiField) === true])) as AgentCapabilityFlags
}

/** 编辑时省略的开关保留当前值。 */
export function mergeCapabilityFlags(
  input: object,
  current: object,
  registry: readonly AgentCapabilityDefinition[] = AGENT_CAPABILITIES,
): AgentCapabilityFlags {
  return Object.fromEntries(registry.map(entry => [
    entry.apiField,
    (field(input, entry.apiField) === undefined ? field(current, entry.apiField) : field(input, entry.apiField)) === true,
  ])) as AgentCapabilityFlags
}

/** 由 `agent_spec.capabilities` 读出全部开关；缺省即关闭。 */
export function capabilityFlagsFromSpec(
  capabilities: object,
  registry: readonly AgentCapabilityDefinition[] = AGENT_CAPABILITIES,
): AgentCapabilityFlags {
  return Object.fromEntries(registry.map(entry => [entry.apiField, field(capabilities, entry.key) === true])) as AgentCapabilityFlags
}

/** 写入 `agent_spec.capabilities` 的开关部分：晚加入的开关只在开启时写入，关闭时定义保持原形状。 */
export function specCapabilitySwitches(
  flags: object,
  registry: readonly AgentCapabilityDefinition[] = AGENT_CAPABILITIES,
): AgentSpecCapabilitySwitches {
  return Object.fromEntries(registry.flatMap(entry => {
    const enabled = field(flags, entry.apiField) === true
    return entry.introducedAfterEvidence && !enabled ? [] : [[entry.key, enabled]]
  })) as AgentSpecCapabilitySwitches
}

/** 配置指纹中的开关部分：晚加入的开关关闭时不进入指纹，升级不作废已有修订。 */
export function capabilityFingerprint(
  flags: object,
  registry: readonly AgentCapabilityDefinition[] = AGENT_CAPABILITIES,
): Record<string, boolean> {
  return Object.fromEntries(registry.flatMap(entry => {
    const enabled = field(flags, entry.apiField) === true
    return entry.introducedAfterEvidence && !enabled ? [] : [[entry.apiField, enabled]]
  }))
}

/** 过渡期扁平列的写入值（列名 → 是否开启）。 */
export function capabilityLegacyColumnValues(
  flags: object,
  registry: readonly AgentCapabilityDefinition[] = AGENT_CAPABILITIES,
): Record<string, boolean> {
  return Object.fromEntries(registry.flatMap(entry => entry.legacyColumn ? [[entry.legacyColumn, field(flags, entry.apiField) === true]] : []))
}

/** 开启某个内置工具的能力开关；不由 Agent 开关装配的工具返回 undefined。 */
export function capabilityForBuiltinTool(
  toolName: string,
  registry: readonly AgentCapabilityDefinition[] = AGENT_CAPABILITIES,
): AgentCapabilityDefinition | undefined {
  return registry.find(entry => entry.builtinTools.includes(toolName))
}

/** 已开启的能力开关装配的内置工具。 */
export function enabledCapabilityTools(
  flags: object,
  registry: readonly AgentCapabilityDefinition[] = AGENT_CAPABILITIES,
): string[] {
  return registry.flatMap(entry => field(flags, entry.apiField) === true ? [...entry.builtinTools] : [])
}
