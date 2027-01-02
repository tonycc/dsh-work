# DSH 0.4 升级适配方案

**状态：** 2027-01-02 DU1～DU10 全部按建议确认；未实施，运行锁仍为 `0.1.2-rc.1`。<br>
**更新日期：** 2027-01-02 首版<br>
**依据：** DSH `0.1.2-rc.1`（`76fda729`）与 `0.4.0-rc.2`（`29eacede0b60be1d4943f53ab40854d55a207ffd`）的源码对照。**没有安装或运行新版**，标“待实测”的结论须在 DU-S0 核实。<br>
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
| 未指定搜索提供方时，名称不是 `deepseek-official`、`deepseek-account` 的路由改用 `deepseek-search-api`；平台路由名为 `dshw-*` | `DSH_HOME` 中有 DeepSeek Key 时，查询词连同员工最近一次提问直接发往 DeepSeek，绕过模型网关、数据防护与计量；没有 Key 时搜索失败 |
| `system-prompt` 的 `persona` 改为 `personaPrefix`、`personaSuffix`，未知键不报错 | Agent 说明、全局规则与平台安全规则整段丢失 |
| `dsh-settings-file` 已删除；补丁行的包名与目标不一致时跳过，只有警告。新的 `settings` 首次启动把 `$DSH_HOME/settings.yaml` 改名为 `.imported` 并写入共享 profile | 每 Attempt 的设置隔离不再生效；共享目录被改写，退回旧版时读不到原设置 |
| `web-fetch-http` 不再校验解析后的地址，可访问本机、内网与云元数据地址；平台的 `web-fetch-check.ts` 只拦 IP 字面量，域名一直依赖 DSH 校验 | 员工消息或搜索结果中的域名（含 `localhost`）只要解析到内网，`web_fetch` 就能读到内部服务 |
| base 默认停用 `fs-observation-policy` | `write`、`edit` 不再要求先读，也不检查文件是否已被改动，可能覆盖较新的内容 |
| `web_search`、`web_fetch` 按 Agent 判断就绪后才可见，且不触发 `tools/change` | 裁剪先执行时看不到它们，未授权的工具仍会展示给模型（调用仍被拒绝）；目录探测误报缺失 |
| MCP 失败文字改为 `MCP tool "…" failed: …`，不再含 `MCP error -32001` | 超时、断线等“结果未知”的调用被记为“失败”，员工或模型可能重复执行写操作 |
| `llm-pi-ai` 默认上下文窗口由 262,144 改为 1,000,000 | 平台只为 DeepSeek 官方路由写容量，其他路由压缩过晚，长对话超出模型上限 |
| 会话日志格式 v0 → v4，文件名 `session.jsonl` → `session.v4.jsonl`；`tool/result` 的 `toolCallId`、`isError` 从 `message.content[0]` 移到 `message` | 用量、工具与 MCP 调用证据、审批恢复检查点读不到；`scripts/runtime/probe.ts` 的探针同样失败 |

### 2.2 明确失败

| 差异 | 不处理的后果 |
| --- | --- |
| `agent/session-start`、`ctx.tools.schemas()`、`ctx.tools.executionMode()` 已移除 | 工具目录不生成，启动检查失败，所有运行被拒；共享凭据的 MCP 工具校验抛错 |
| `glob`、`grep` 改为可并行 | `assertExclusiveToolScheduling` 判定不满足静止保证，执行容器不可用 |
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
| DU6 | `glob`、`grep` 可并行 | 接受，加入 `PARALLEL_ALLOWED`：两者只运行只读的 `rg`，不会与 `bash`、写入同时运行 | 无配置可改回独占，只能改写 DSH 的工具定义 |
| DU7 | `str_replace_editor` | 在平台补丁中重新挂载，行为不变 | 下线该工具：已发布 Agent 的工具清单随之变化 |
| DU8 | Node | 开发、CI、发布与生产统一到 24.x（≥ 24.22.3） | 允许 26.13.1+：预检同样放行，但不作为基线 |
| DU9 | `web_fetch` 的内网防护 | 平台插件注册自己的取页提供方：解析域名后只接受公网地址，并把连接固定到已校验的地址，每次重定向重新校验 | 就绪前停用 `web_fetch`；只在调用前解析一次域名不可取，连接时会再次解析，可被绕过 |
| DU10 | 先读后写检查 | 重新启用 `fs-observation-policy`，保持现有行为 | 接受新默认：少一次读取，但失去防覆盖保护 |

## 4. 改动

### 4.1 部署补丁（`acp-managed-credentials.cordis.yml`）

- `system-prompt`：`persona` 改为 `personaPrefix`，取值不变。
- `web`：补丁会替换整段 `config`，须同时写 `searchProvider: deepseek-official` 与 `fetchProvider: dsh-work-public-http`（DU9，见 4.3），并停用 `web-fetch-http`。
- `fs-observation-policy` 写 `disabled: false`。
- 停用 `web-deepseek-api`、`settings`、`config-editor`、`plugin-manager`、`mcp-resources`、`agent-team`、`tool-agent-team`、`session-search-sqlite`。有依赖而不能停用的，在 DU-S0 记录原因与替代限制。
- 插入 `@deepseek-ai/dsh-tool-str-replace-editor`。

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

**取页提供方**（DU9）放在独立插件中，用 `ctx.web.registerFetchProvider` 注册，只依赖 Node 内置模块，沿用旧版的地址校验、重定向、大小与超时规则。

MCP 输入 Schema 摘要的算法不变。须在 DU-S0 用同一 MCP 服务比对两版摘要：不一致时已确认的工具会全部被拒，需要管理员重新确认，应停下来先定处理方式。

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
- `settings`、`config-editor` 与 `plugin-manager` 未启用；
- `system-prompt` 的 `personaPrefix` 等于传入的探测标记。

任一项不符或没有报告时，平台判定 DSH 不可用，不接受运行。报告不含提示词正文或凭据，目录 `formatVersion` 升为 4。

### 4.5 平台侧

- **会话日志**（`dsh-acp-runtime-adapter.ts`）：识别 `session.jsonl` 与 `session.vN.jsonl`；同一目录有多个版本时只读最高版本，避免重复计数。`readToolResult` 同时支持两种结构。`scripts/runtime/probe.ts` 的 `findSessionLogs` 采用相同规则。
- **MCP 结果未知：** 会话日志按错误码 `MCP_TIMEOUT`、`MCP_CONNECTION_CLOSED` 判断，实时步骤同时识别新旧文字；日志是否保留错误码待实测。
- **日志缺失：** 运行正常结束却找不到会话日志时写入诊断，不再等同于“没有用量、没有工具调用”。
- **调度检查**（`attempt-execution-containers.ts`）：`PARALLEL_ALLOWED` 加入 `glob`、`grep`。授权复核会等待同一 Attempt 的在途命令，须实测并行搜索不会误报“执行容器仍在清理”。
- **执行容器叠加层：** `dsh-work-remote-subprocess.js` 补 `control: undefined`，并让 `terminalEnvironment()` 明确报不支持；`permission` 与 `bash-sandbox` 的停用写法待实测。
- **Node 判断：** `preflight.sh`、`install.sh`、`setup.mjs`、`local-setup.mjs` 及其测试、CI 与发布工作流、`README.md`、`development.md`、交付基线与部署手册。
- **版本锁：** `runtime-lock.json`、`deploy/runtime.env.example`、`.env.example`、`scripts/checks/runtime.mjs` 与交付基线。不新增迁移：`runtimes.runtime_version` 由健康检查回写，管理端优先显示实时版本；新增迁移反而会使发布失败后不能自动恢复旧版。

## 5. 切片

| 切片 | 内容 | 完成条件 |
| --- | --- | --- |
| DU-S0 | 临时目录安装并构建新版，做最小验证，不合入代码 | 第 6 节“待实测”逐项有结论；需要改变 DU1～DU10 的先停下来确认 |
| DU-S1 | 与版本无关、旧版下即可合入：两种会话日志（含探针）、MCP 新旧失败文字、日志缺失诊断、`PARALLEL_ALLOWED`、非官方路由的上下文窗口、CI 与发布工作流的 Node 版本、删除 `legacy` 模式 | 旧版受控 DSH 套件仍通过 |
| DU-S2 | 切换：补丁、工具策略、取页提供方、委派、组合自检、版本锁与 Node 预检，同一个 PR | 第 7 节全部通过 |
| DU-S3 | 更新交付基线与部署手册，同步下游并升级生产 | 维护窗口内完成预检与真实任务 |

Node 预检不在 DU-S1 收紧：生产的 Node 到 DU-S3 才升级，提前收紧会挡住期间的所有发版。

DU-S2 不拆开合并：只换锁或只换插件，主分支都无法运行。

**DU-S0 前置条件：** Node ≥ 24.22.3；磁盘余量在安装后仍高于约 22.8 GiB 的运行保护线。2027-01-02 本机余量约 20 GiB、Node 为 26.5.0，两项都不满足。旧版目录占 2.0 GiB，新版构建后的大小未知。

## 6. 待实测

1. `deepseek-official` 搜索能否以 `http://127.0.0.1` 网关和 Attempt 令牌完成，且没有其他外发请求；
2. 停用 4.1 节各行后 profile 能否启动，不缺少依赖；
3. 子 Agent 的首个模型请求已带新人设且不含禁用工具，取消时完全停下；
4. 两版的 MCP 输入 Schema 摘要是否一致；
5. 并行 `glob`、`grep` 在执行容器中的授权复核与取消；
6. `read`、`write`、`edit`、`bash` 的结果文字与错误码变化，是否影响平台的步骤显示与错误归类；
7. 系统提示词、工具说明变化带来的 Token 与首次响应差异；
8. 模型重试、供应商中途停住与 401、429、5xx 的错误归类；
9. 多个 Attempt 并发时，共享 `DSH_HOME` 是否有写入冲突；
10. 会话日志中 MCP 失败结果是否保留错误码；
11. 首个模型请求中的工具清单不含未授权的 `web_search`、`web_fetch`。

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

会启动 Docker 或真实 DSH 的套件逐个运行，避免负载过高造成超时误判。

新增用例：

- `DSH_HOME` 放入假的 DeepSeek Key，把 DSH 进程的外发流量引到记录代理：联网搜索只到网关，没有其他外发请求；
- 网关收到的系统提示词包含 Agent 说明、全局规则与平台安全规则；
- `web_fetch` 拒绝 `localhost`、解析到内网的域名，以及重定向到内网的公网网址；
- 未授权的 `web_search`、`web_fetch` 不出现在首个模型请求中；
- 未读取或读取后已被改动的文件，`write`、`edit` 被拒绝；
- MCP 超时与连接中断记为“结果未知”；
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
