# DSH 0.4 升级适配方案

**状态：** 2027-01-02 DU1～DU10 全部按建议确认，DU-S0 实测完成，决策不变；2027-01-03 DU-S1 完成；DU-S2、DU-S3 未实施，运行锁仍为 `0.1.2-rc.1`。<br>
**更新日期：** 2027-01-03 DU-S1 实施<br>
**依据：** DSH `0.1.2-rc.1`（`76fda729`）与 `0.4.0-rc.2`（`29eacede0b60be1d4943f53ab40854d55a207ffd`）的源码对照，以及 DU-S0 在本机临时目录用假模型上游的实测（第 6 节）。**没有用真实模型，也没有在生产主机验证。**<br>
**关联：** [DSH Runtime 交付基线](../release/dsh-runtime-delivery.md)、[Runtime 执行优化方案](runtime-execution-optimization-plan.md)、[架构总览第 9 节](../development/overview.md#9-身份安全与数据边界)。

## 1. 目标与边界

把运行锁从 `0.1.2-rc.1` 换到 `0.4.0-rc.2`，员工和管理员看到的行为不变，数据防护、工具授权与执行隔离不放宽。

不做：

- 不启用新版新增的能力（连接器、Agent Team、MCP 资源、按需加载 MCP 工具、会话搜索等），以后各自单独立项；
- 不追 `0.4.1-alpha`：npm `latest` 指向 `0.4.0-rc.2`，alpha 仍在改动搜索默认值等接口；
- 不 Fork、不修改 DSH 源码，不改变 Run/Attempt → Runtime Adapter → DSH 的执行链路。

`0.4.0-rc.2` 仍是预发布版本，上游没有正式稳定版。

## 2. 差异

### 2.1 静默失效

这些变化不会让 DSH 启动失败，预检与握手发现不了。

| 差异 | 不处理的后果 |
| --- | --- |
| 未指定搜索提供方时，名称不是 `deepseek-official`、`deepseek-account` 的路由改用 `deepseek-search-api`；平台路由名为 `dshw-*` | `DSH_HOME` 中有 DeepSeek Key 时，搜索直接发往 `api.deepseek.com`，绕过模型网关、数据防护与计量（外发实测已复现；按源码，请求默认附带员工最近一次提问）；没有 Key 时模型看不到搜索工具 |
| `system-prompt` 的 `persona` 改为 `personaPrefix`、`personaSuffix`，未知键不报错 | Agent 说明、全局规则与平台安全规则整段丢失 |
| `dsh-settings-file` 已删除；补丁行的包名与目标不一致时跳过，只有警告。新的 `settings` 首次启动把 `$DSH_HOME/settings.yaml` 改名为 `.imported` 并写入共享 profile | 每 Attempt 的设置隔离不再生效；共享目录被改写，退回旧版时读不到原设置 |
| `web-fetch-http` 不再校验解析后的地址，可访问本机、内网与云元数据地址；平台的 `web-fetch-check.ts` 只拦 IP 字面量，域名一直依赖 DSH 校验 | 员工消息或搜索结果中的域名（含 `localhost`）只要解析到内网，`web_fetch` 就能读到内部服务 |
| base 默认停用 `fs-observation-policy` | `write`、`edit` 不再要求先读，也不检查文件是否已被改动，可能覆盖较新的内容 |
| `web_search`、`web_fetch` 按 Agent 判断就绪后才可见，且不触发 `tools/change` | 裁剪先执行时看不到它们，未授权的工具仍会展示给模型（调用仍被拒绝）；目录探测误报缺失 |
| MCP 失败文字改为 `MCP tool "…" failed: …`，超时为 `REQUEST_TIMEOUT: Request timed out`，不再含 `MCP error -32001` | 超时的调用由“结果未知”变成“失败”，员工或模型可能重复执行写操作 |
| `llm-pi-ai` 默认上下文窗口由 262,144 改为 1,000,000 | 平台只为 DeepSeek 官方路由写容量，其他路由压缩过晚，长对话超出模型上限 |
| 新增 Agent 协作工具，首轮消息注入“You are the root agent … use send_message” | 提示模型使用未授权的工具（调用仍被拒绝） |
| 会话日志格式 v0 → v4，文件名 `session.jsonl` → `session.v4.jsonl`；`tool/result` 的 `toolCallId`、`isError` 从 `message.content[0]` 移到 `message` | 用量、工具与 MCP 调用证据、审批恢复检查点读不到；`scripts/runtime/probe.ts` 的探针同样失败 |

### 2.2 明确失败

| 差异 | 不处理的后果 |
| --- | --- |
| `agent/session-start`、`ctx.tools.schemas()`、`ctx.tools.executionMode()` 已移除 | 工具目录不生成，启动检查失败，所有运行被拒；共享凭据的 MCP 工具校验抛错 |
| `glob`、`grep` 改为可并行 | `assertExclusiveToolScheduling` 判定不满足静止保证，执行容器不可用；只放行仍不够，一个慢搜索会使同批的只读工具失败（4.5） |
| `ctx.subagents.start()` 已移除，启动请求不再接受 `persona`、`toolFilter` | `delegate_task` 不可用 |
| base 不再挂载 `str_replace_editor`（包仍随 CLI 安装） | 平台登记的该工具缺失 |
| 引擎要求 `^24.22.3 \|\| >=26.13.1` | 现有预检放行 22.19+ 与任意 24+，CI 为 22.19.0、发布为 24.18.1，都不满足 |

### 2.3 已核对、无需改动

- ACP 协议仍用 `@agentclientprotocol/sdk` 1.4.0；`--profile acp --patch` 与源码入口不变，审批仍经 `session/request_permission`。
- `tools/pre-execute`、`tools.guard`（返回字符串即拒绝）、`tools/change`、`tools.register`、`agent.ctx.tools.restrict` 仍在。
- `DSH_TELEMETRY_DISABLED` 与 `DSH_TELEMETRY_MODE=DISABLED` 仍有效。
- pi-ai 路由使用的 `retryPolicy`、`reasoningEfforts`、`compat` 字段仍在；MCP 工具默认仍直接注册（`eager`）。
- `watchMcpStartup` 使用的 `internal/status` 事件与状态数值不变。
- `dsh-bash-local` 仍以收集模式调用 `ctx.subprocess`；`@vscode/ripgrep` 仍为 1.18.0，执行镜像不用重建。

## 3. 决策

| 编号 | 问题 | 结论 | 未采用 |
| --- | --- | --- | --- |
| DU1 | 目标版本 | `0.4.0-rc.2`，固定完整 Commit | 等上游正式版：无发布时间，差距继续扩大 |
| DU2 | 是否同时支持新旧两版 | 不同时支持；切换在一个 PR 内完成，回滚用旧 dsh-work 发布包加旧 DSH 目录 | 双版本分支：工具策略是安全边界，两套接口都要长期测试 |
| DU3 | `legacy-0.1.1-rc.2` 开发兼容模式 | 删除（它与主版本共用同一个工具策略文件） | 保留并另存一份旧工具策略 |
| DU4 | `DSH_HOME` | 新版使用新的平台专用目录，不放任何厂商密钥；旧目录原样保留供回滚 | 沿用旧目录：新版会改写其中的 profile 与设置 |
| DU5 | 联网搜索 | 固定 `deepseek-official` 并停用 `web-deepseek-api`，继续经网关 | 让网关支持新搜索接口：另需协议适配与数据防护设计 |
| DU6 | `glob`、`grep` 可并行 | 接受，加入 `PARALLEL_ALLOWED`：两者只运行只读的 `rg`，不会与 `bash`、写入同时运行 | 改回独占：没有配置项，只能改写 DSH 的工具定义 |
| DU7 | `str_replace_editor` | 在平台补丁中重新挂载，行为不变 | 下线该工具：已发布 Agent 的工具清单随之变化 |
| DU8 | Node | 开发、CI、发布与生产统一到 24.x（≥ 24.22.3） | 以 26.13.1+ 为基线；预检仍放行该版本 |
| DU9 | `web_fetch` 的内网防护 | 平台插件注册自己的取页提供方：解析域名后只接受公网地址，并把连接固定到已校验的地址，每次重定向重新校验 | 就绪前停用 `web_fetch`；只在调用前解析一次域名不可取，连接时会再次解析，可被绕过 |
| DU10 | 先读后写检查 | 重新启用 `fs-observation-policy`，保持现有行为 | 接受新默认：少一次读取，但失去防覆盖保护 |

## 4. 改动

### 4.1 部署补丁（`acp-managed-credentials.cordis.yml`）

- `system-prompt`：`persona` 改为 `personaPrefix`，取值不变。
- `web`：补丁会替换整段 `config`，须同时写 `searchProvider: deepseek-official` 与 `fetchProvider: dsh-work-public-http`（DU9，见 4.3），并停用 `web-fetch-http`。
- `fs-observation-policy` 写 `disabled: false`。
- 停用 `web-deepseek-api`、`settings`、`config-editor`、`plugin-manager`、`mcp-resources`、`agent-team`、`tool-agent-team`、`session-search-sqlite`，以及实测新增的 `tool-subagent-control`、`tool-subagent`、`tool-subagent-fork`（协作提示的来源）与 `session-projection-cache`（见下）。全部停用后 profile 能启动，委派子任务不受影响。
- 插入 `@deepseek-ai/dsh-tool-str-replace-editor`。

**会话缓存：** `session-projection-cache` 在共享的 `$DSH_HOME/storages/session_projcache/sessions/` 为每个会话留一个文件，含首条员工消息原文，不随 Attempt 删除。旧版实测也是如此，不是升级引入的；平台不使用 DSH 的会话列表，停用即可，新版实测停用后不再写入。已积累的文件是否删除由管理员决定。

`deepseek-official` 搜索沿用现有 `web-search-deepseek` 行，地址为网关、凭据为本 Attempt 令牌。

### 4.2 每 Attempt 补丁（`dsh-attempt-patch.ts`）

删除 `settings` 行。新版 `llm-pi-ai` 只读取自己那一行的配置，`--patch` 在 profile 与 `DSH_HOME` 补丁之后应用并替换整段 `config`，由此隔离共享配置。`settingsPath` 参数一并删除。

DeepSeek 官方以外的路由显式写 `contextWindow: 262144`，保持现有压缩时机。不写 `maxTokens`：写出后会成为每次请求的输出上限。

### 4.3 工具策略（`dsh-work-tool-policy.js`）

| 现用接口 | 改为 |
| --- | --- |
| `agent/session-start` | `agent/created`。它在 Agent 装配完成后、处理排队输入之前依次等待监听器，裁剪能赶在首个模型请求之前；监听器抛错会使创建失败 |
| `ctx.tools.schemas(scope)` | `ctx.tools.getAll(scope)`，只取 `name`、`description`、`parameters` |
| `ctx.tools.executionMode()` | 对 `getAll` 得到的定义调用 `isConcurrencySafe(args)`，仅严格等于 `true` 记为 `parallel`，缺失、抛错均为 `exclusive`，与 DSH 自身判定一致 |

裁剪名单取 `getAll()` 与 `getAll(scope)` 的名称并集，不依赖 `web_search`、`web_fetch` 是否已就绪；目录同样用并集生成。两者的实际可见性以首个模型请求中的工具清单为准，列入新增用例。

**取页提供方**（DU9）放在独立插件中，用 `ctx.web.registerFetchProvider` 注册，只依赖 Node 内置模块，沿用旧版的地址校验、重定向、大小与超时规则，以及拒绝时的错误文字（`web fetch failed` 等），受控用例与步骤显示按它判断。

MCP 输入 Schema 摘要的算法不变。实测两版摘要一致，已确认的工具不需要重新确认。

**委派子任务：**

1. 预先生成 `childId`，登记它对应的人设与禁用工具；
2. 调用 `startActivation({ provider: 'spawn', childId, label, prompt, parent, signal, maxDepth: 1, delivery: 'caller' })`；
3. 在 `agent/created` 中识别该 `childId`，用 `agent.ctx.systemPrompt.section` 覆盖 `deployment:persona-prefix`，用 `agent.ctx.tools.restrict` 隐藏 `CHILD_DENIED_TOOLS`；任一步失败即抛错，不启动子 Agent；
4. 发布后 `signal` 不再负责取消：监听 `execution.signal`，中止时调用 `activation.dispose()`；
5. 等 `activation.result` 与 `dispose()` 都结束后再返回，登记项在 `finally` 中清除。

子 Agent 仍受同一 `tools/pre-execute` 与 `guard` 约束，隐藏工具不是唯一防线。`CHILD_DENIED_TOOLS` 另须在 `pre-execute` 中按子 Agent 身份拒绝。

### 4.4 组合自检

2.1 节的问题都能通过现有预检，因此工具目录探测增加一项组合检查，工具策略经 `loader` 读取实际挂载结果并随目录写出：

- `web` 的搜索提供方为 `deepseek-official`，`web-deepseek-api` 未启用；
- 取页提供方为 `dsh-work-public-http`，`web-fetch-http` 未启用；
- `fs-observation-policy` 已启用；
- `settings`、`config-editor`、`plugin-manager`、`session-projection-cache` 与三个 `tool-subagent*` 未启用；
- `system-prompt` 的 `personaPrefix` 等于传入的探测标记。

任一项不符或没有报告时，平台判定 DSH 不可用，不接受运行。报告不含提示词正文或凭据，目录 `formatVersion` 升为 4。

### 4.5 平台侧

- **会话日志**（`dsh-acp-runtime-adapter.ts`）：识别 `session.jsonl` 与 `session.vN.jsonl`；同一目录有多个版本时只读最高版本，避免重复计数。`readToolResult` 同时支持两种结构。`scripts/runtime/probe.ts` 的 `findSessionLogs` 采用相同规则。
- **MCP 结果未知：** 会话日志按 `tool/result` 的 `error.code` 判断（实测保留），实时步骤没有错误码，按文字判断，两处口径须一致。旧版格式没有错误码和 `MCP tool "…" failed:` 前缀，只保留现有的 `MCP error -32001` 规则，下表只用于新版格式。

  | 情况 | 错误码 | 文字 | 记为 |
  | --- | --- | --- | --- |
  | 超时 | `MCP_TIMEOUT` | `REQUEST_TIMEOUT` | 未知 |
  | 在途时连接关闭 | `MCP_CONNECTION_CLOSED` | `CONNECTION_CLOSED`、`MCP connection closed`、`MCP transport closed`、`session expired; this call returned no result` | 未知 |
  | HTTP 传输中断 | `MCP_REQUEST_FAILED` | 带前缀，且为 `TypeError: fetch failed` 或 `TypeError: terminated` | 未知 |
  | 没有连上 | `MCP_REQUEST_FAILED` | 同上，但原因为 `ECONNREFUSED`、`ENOTFOUND` 等 | 失败 |
  | 会话过期、没有执行 | `MCP_SERVER_UNAVAILABLE` | `session expired; this call was not run` | 失败 |
  | 服务返回错误或明确拒绝 | `MCP_TOOL_ERROR` 及其余 | — | 失败 |

  待确认（DU-S2 前）：`MCP_INVALID_RESULT` 表示服务已应答但结果不符合 Schema，写操作可能已生效，现归入“其余 → 失败”，与旧版相同；评审建议改记“未知”。

  只有超时与响应前断开做过实测，其余来自源码。旧版把传输中断记为“失败”，新版改为“未知”是顺带修正。
- **日志缺失：** 运行正常结束却找不到会话日志时写入诊断（服务日志 `dsh session log missing`，终态事件 `session_log_missing: true`，工具调用数为空而不是 0），不再等同于“没有用量、没有工具调用”。
- **调度检查**（`attempt-execution-containers.ts`）：`PARALLEL_READ_TOOLS`（`builtin-tools.ts`）加入 `glob`、`grep`，并同时改等待与清扫。授权复核和命令启动前原来最多等在途命令 3 秒，超时即拒绝，因此一个慢搜索会使同批的搜索、`read`、`web_search` 等失败；搜索超时后的清扫还会杀掉容器内其他进程。DU-S1 改为：
  - 可并行的只读工具在授权复核和启动时都不等待在途搜索；
  - `bash`、`write`、`edit` 等独占工具与 Attempt 收尾，须等搜索和清扫都结束；
  - 同批搜索都结束后只清扫一次；清扫待执行或进行中时，新命令（含搜索）一律等待；
  - 排在搜索后面的命令不被后到的搜索越过；成功的搜索不等别人触发的清扫，直接返回；
  - 容器命令的等待放在命令排队中，以搜索自身的 30 秒时限为界；独占工具的授权复核另给搜索与清扫 25 秒，不套用 3 秒上限。
- **执行容器叠加层：** `dsh-work-remote-subprocess.js` 补 `control: undefined`，并让 `terminalEnvironment()` 明确报不支持；`permission` 与 `bash-sandbox` 的停用写法不变。
- **Node 判断：** `preflight.sh`、`install.sh`、`setup.mjs`、`local-setup.mjs` 及其测试、CI 与发布工作流、`README.md`、`development.md`、交付基线与部署手册。
- **版本锁：** `runtime-lock.json`、`deploy/runtime.env.example`、`.env.example`、`scripts/checks/runtime.mjs` 与交付基线。不新增迁移：`runtimes.runtime_version` 由健康检查回写，管理端优先显示实时版本；新增迁移反而会使发布失败后不能自动恢复旧版。

## 5. 切片

| 切片 | 内容 | 完成条件 |
| --- | --- | --- |
| DU-S0（已完成） | 临时目录安装并构建新版，做最小验证，不合入代码 | 第 6 节逐项有结论 |
| DU-S1（已完成） | 与版本无关、旧版下即可合入：两种会话日志（含探针）、MCP 新旧失败文字、日志缺失诊断、并行搜索的调度检查与容器等待、停用 `session-projection-cache`（先在旧版验证）、非官方路由的上下文窗口、CI 与发布工作流的 Node 版本、删除 `legacy` 模式 | 旧版受控 DSH 套件仍通过 |
| DU-S2 | 切换：补丁、工具策略、取页提供方、委派、组合自检、版本锁与 Node 预检，同一个 PR | 第 7 节全部通过 |
| DU-S3 | 更新交付基线与部署手册，同步下游并升级生产 | 维护窗口内完成预检与真实任务 |

Node 预检不在 DU-S1 收紧：生产的 Node 到 DU-S3 才升级，提前收紧会挡住期间的所有发版。

DU-S1 在 DSH `0.1.2-rc.1` 上的验证：受控套件（模型网关、用量、个人授权、取页、执行容器、出站）通过；停用 `session-projection-cache` 后能启动、执行和委派，`$DSH_HOME/storages/session_projcache` 不再出现，恢复该行则重新写入。旧版的 `glob`、`grep` 仍为独占调度，并行部分只有单元测试，真实并行在 DU-S2 复测。

DU-S2 不拆开合并：只换锁或只换插件，主分支都无法运行。

**资源：** 新版目录安装构建后约 3.3 GiB，另有 pnpm 缓存约 2.2 GiB；本机安装约 12 分钟、构建约 3 分钟。执行容器要求磁盘余量高于约 22.8 GiB。

## 6. 实测结果（DU-S0，2027-01-02）

环境为本机 macOS、Node 24.24.0、`0.4.0-rc.2` 源码构建、假模型上游；试验代码未合入。

| 项 | 结论 |
| --- | --- |
| 1. 联网搜索 | 固定 `deepseek-official` 后经 `http://127.0.0.1` 网关与 Attempt 令牌完成；`DSH_HOME` 放假 DeepSeek Key 时没有其他外发。对照：不固定时，凭据更新触发重新检查后，DSH 尝试连接 `api.deepseek.com`（已拦截） |
| 2. 停用各行 | 4.1 节各行按预期停用或启用，profile 能启动并完成任务；工具策略能经 `loader` 读到每行的启停状态；4.4 节所需的配置取值没有试读 |
| 3. 委派子任务 | 子 Agent 首个请求带新人设，不含禁用工具；取消后约 0.2 秒结束，之后没有新请求 |
| 4. MCP Schema 摘要 | 两版一致（含枚举、默认值与嵌套数组） |
| 5. 并行搜索 | 短搜索并行正常。一个搜索卡住时，同批其余搜索全部失败；试改等待与清扫后恢复正常，4 个搜索执行中取消也全部停止、无残留。慢搜索与 `read` 同批、`write` 等待清扫未试 |
| 6. 工具结果 | `read`、`write`、`edit` 文字相同，只是 `read` 显示解析符号链接后的真实路径；`str_replace_editor` 的参数错误多了 `invalid arguments:` 前缀，不影响归类。未读或读后已变的文件，`write` 被拒绝。`bash` 只经执行容器套件覆盖 |
| 7. 提示词与首个请求 | 11 个工具时，系统提示由 6,655 减为 4,594 字符，工具定义由 11,184 减为 10,010 字符。从开始执行到发出首个模型请求的中位数由约 1.9 秒增到 2.4 秒（各 10 次）。未用真实模型，没有 Token 与首字时间 |
| 8. 错误归类 | 重试、中途停住、断线与 400、401、402、429、5xx 都符合预期 |
| 9. 并发 | 6 个 Attempt 并发全部完成，无写入冲突；发现会话缓存问题（4.1） |
| 10. MCP 错误码 | 会话日志保留 `error.code`；HTTP 中途断开为 `MCP_REQUEST_FAILED`（4.5） |
| 11. 首个请求的工具 | 只授权 `read` 时清单只有 `read`；强行调用未授权的 `web_fetch` 被拒绝 |

受控套件：模型网关 13 项、用量 4 项、MCP 授权 6 项、执行容器 5 项、出站白名单 3 项通过。模型网关的 1 项改了夹具，并放宽了“对照运行必须完成”的断言：请求确实到达陷阱地址，但假上游格式不符，对照运行本身失败（第 7 节）。

读取网页 1 项**未通过**：试验用取页提供方的拒绝文字与用例期望不同（4.3）。本机代理把公网域名解析到保留地址，新提供方读取真实公网网页、重定向复核都没有验证；该用例停在第一组断言，后面对搜索文字中的网址和含个人信息网址的拒绝也没有执行到。都留给 DU-S2。

## 7. 验证

静态检查与无模型用例：`pnpm verify`、`pnpm lint`、`pnpm typecheck`、`pnpm test:scripts`、`pnpm test:unit`、`pnpm test:integration`。

受控 DSH 套件（在 `server/` 下执行，真实 DSH、假模型上游）：

| 命令 | 重点 |
| --- | --- |
| `pnpm test:model-gateway:e2e` | 路由隔离、重试、搜索与图片经网关 |
| `pnpm test:model-usage:e2e` | 用量与网关记录一致 |
| `pnpm test:ua:e2e` | 个人授权与共享凭据的 MCP |
| `pnpm test:web-fetch:e2e` | 读取网页的服务端复核 |
| `pnpm test:execution-container:e2e`、`pnpm test:egress:e2e` | 命令隔离、并行搜索、出站白名单 |

现有 `model-gateway` 用例“工具目录探测与 MCP 连接检查不发出模型请求”的对照组经 `settings.yaml` 改地址，`settings` 停用后失效，须改用追加补丁覆盖 `llm-deepseek`；该适配器现在请求 `/v1/messages`，假上游须按 Messages SSE 格式应答，并保留“对照运行必须完成”的断言。

会启动 Docker 或真实 DSH 的套件逐个运行，避免负载过高造成超时误判。

新增用例：

- `DSH_HOME` 放入假的 DeepSeek Key，把 DSH 进程的外发流量引到记录代理：联网搜索只到网关，没有其他外发请求。凭据比首个请求晚约 0.3 秒就绪，搜索须放在其后，并用“不固定提供方”的对照确认能记录到外发；
- 网关收到的系统提示词包含 Agent 说明、全局规则与平台安全规则；
- `web_fetch` 拒绝 `localhost`、解析到内网的域名，以及重定向到内网的公网网址；
- 未授权的 `web_search`、`web_fetch` 不出现在首个模型请求中；
- 未读取或读取后已被改动的文件，`write`、`edit` 被拒绝；
- 4.5 节 MCP 归类表逐行覆盖，实时步骤与会话日志结论相同；传输中断分响应前与响应正文中两种；
- 慢搜索与其他搜索、`read` 同批时，其余正常返回；同批超过 10 个搜索且有一个超时，后续搜索与命令不被清扫误杀、也不被误拒；
- 首个模型请求不含协作提示（`You are the root agent`）；
- `DSH_HOME` 运行后不留下会话缓存；
- 组合自检逐项被破坏时，平台拒绝运行；
- 子 Agent 的人设、禁用工具、不可再委派、取消与创建失败；
- v0 与 v4 会话日志各一份真实样本，用量、MCP 证据与审批检查点一致。

最后用真实模型在本机开发库副本上执行 `pnpm probe:handshake`、`probe:model`、`probe:tool`、`probe:artifact`、`probe:cancel`、`probe:concurrency`，再走一遍个人对话、项目空间、定时任务、审批恢复和委派子任务。P0 冒烟通过不代表以上任何一项通过。

## 8. 上线与回滚

**上线：**

1. 先把其他待执行的数据库迁移单独发版，使本次发布不含迁移；
2. 在生产主机安装符合 DU8 的 Node，新建独立的 DSH 目录与 `DSH_HOME`，完成构建；旧目录都不动；
3. 排空执行中的 Attempt，备份数据库与 `runtime.env`；
4. 更新 `DSH_RUNTIME_HOME`、`DSH_HOME`、`DSH_EXPECTED_VERSION`、`DSH_EXPECTED_COMMIT` 后发布；
5. 预检与组合自检通过后，各跑一个普通对话、联网搜索和文件成果任务。

发布监视器会自动部署新版本，运行锁不符时预检失败。因此第 1、2 步须先于本次下游发版完成，第 4 步在维护窗口内进行。

**回滚**，顺序不能颠倒：

1. 还原旧 `runtime.env`（旧 DSH 目录、旧 `DSH_HOME`、旧版本与 Commit）；
2. 执行 `rollback.sh <旧版本>`。

先回滚发布包会因版本与锁不符而无法启动。发布脚本失败时只会尝试重启旧发布包，不会还原 `runtime.env`，同样要先做第 1 步。Node 24.22.3+ 也满足旧版要求，不必退回。平台不跨 Attempt 恢复 DSH 会话，新旧会话日志不需要互相转换。
