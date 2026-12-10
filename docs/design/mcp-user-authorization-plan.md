# MCP 员工个人授权方案

**状态：** 第 3 节 UA1～UA9 全部已确认（2026-12-10）；未实施。<br>
**更新日期：** 2026-12-10（确认 UA5～UA9：个人授权的 Connector 不确认能力清单、全部放行；取消“发送员工身份”）；2026-12-10 首版<br>
**依据：** MCP 连接器服务（`server/src/modules/tool/postgres-mcp-connector-service.ts`）、加密凭据存储（`postgres-encrypted-credential-store.ts`）、Attempt patch 生成（`server/src/modules/runtime/dsh-attempt-patch.ts`）、调用上下文（`server/src/domain/mcp-call-context.ts`）。<br>
**关联：** [外部业务应用接入方案](external-app-integration-plan.md)（“发送员工身份”，由 UA9 取消）、[执行容器出站白名单方案](execution-egress-allowlist-plan.md)第 6 节（Ferry）、[功能规则](../development/feature-rules.md)第 13 节“能力授权”。

## 1. 背景与目标

现在一个 MCP Connector 只有一份凭据：管理员注册时填写 Bearer Token，所有员工的运行都用它调用。MCP 提供方只能看到“dsh-work 在调用”，权限按这一份凭据计算；凡是能用该 Agent 的员工，拿到的都是这份凭据的全部权限。“发送员工身份”以明文请求头补充员工标识，但提供方无法验证，且凭据泄露即可冒充任意员工；本方案取消该功能（UA9）。GitHub、Notion 等要求每人各自授权的 SaaS 接不进来。

目标：Connector 可以设为“员工个人授权”。每个员工用自己的凭据调用，提供方按该员工在自己系统中的权限返回数据、执行写入；平台不再替员工声明身份。

## 2. 边界

- **不改执行链路：** 凭据仍在 Attempt 启动时由平台解析，经环境变量注入 DSH 的 MCP 配置（`DSH_MCP_VALUE_*`），模型与执行容器都读不到。DSH 不参与授权流程。
- **共享凭据方式保留：** 现有“无认证”“Bearer（共享）”照旧（含能力清单确认），与新增方式并存；已注册的 Connector 不自动迁移。共享凭据的调用不再附带任何员工标识（UA9）。
- **授权方式只在注册时确定：** 和服务地址一样，注册后不能改认证方式；要改就重新注册。
- **平台不判断数据权限：** 员工能看到什么、能写什么，以提供方为准。

## 3. 决策

| 编号 | 问题 | 结论 |
| --- | --- | --- |
| UA1 | 支持哪些个人授权方式 | **已确认（2026-12-10）：** 两种都支持，注册 Connector 时选择其一：**个人 Token**（员工把自己在对方系统生成的 key 粘贴到平台）与 **OAuth**（员工点“授权”跳到对方登录页，平台按 MCP 授权规范取得并刷新令牌） |
| UA2 | 项目空间中结果多人可见的运行 | **已确认：** 不加载个人授权的 Connector。用发起人的凭据等于把发起人的数据展示给全体成员 |
| UA3 | Agent 主动任务 | **已确认：** 不加载个人授权的 Connector，避免管理员借接收人的凭据操作（接收人由管理员指定） |
| UA4 | 员工尚未授权时 | **已确认：** 照常运行，本次不加载该 Connector；回答下方给出“去授权”入口 |
| UA5 | 个人授权的 Connector 是否确认能力清单 | **已确认（2026-12-10）：** 不确认，全部放行。注册时不连接提供方（OAuth 只做无凭据的元数据发现），没有发现清单与生效清单；运行时提供方向该员工列出的全部工具都开放给模型，提供方新增或修改工具不经确认。Agent 选用该 Connector 仍须经能力授权（功能规则第 13 节）。代价见第 6 节 |
| UA6 | OAuth 客户端怎么取得 | **已确认：** 提供方支持动态注册（RFC 7591）时平台自动注册；不支持时由管理员在注册页填写 Client ID 与 Client Secret（Secret 加密保存）。回调地址为新增部署配置 `DSH_WORK_PUBLIC_ORIGIN` 下的固定路径，管理员需要把它登记到提供方 |
| UA7 | 发布验证（试运行） | **已确认：** 用试运行操作人自己的个人授权加载；未授权时不加载。工具调用照旧返回 `trial_only`，不实际执行 |
| UA8 | 令牌过期 | **已确认：** Attempt 启动时，剩余有效期不足 15 分钟的 OAuth 令牌先刷新；刷新失败（刷新令牌失效或被撤销）视为未授权，按 UA4 处理并在员工的授权列表中标“需要重新授权”。运行中途过期的调用由提供方拒绝，模型收到认证失败 |
| UA9 | “发送员工身份”如何处理 | **已确认（2026-12-10）：** 取消该功能，不等个人授权上线（UA-S0）。员工身份只由员工自己的凭据体现。Ferry 在改为个人授权接入之前无法识别员工、不能发布 |

## 4. 现状

| 项 | 现状 |
| --- | --- |
| 认证方式 | `connectors.auth_type` 只有 `none` 与 `bearer`；`bearer` 的凭据存于 `credential_refs` + `credential_secrets`（AES-256-GCM，主密钥 `DSH_CREDENTIAL_MASTER_KEY`），每个 Connector 一份 |
| 运行时解析 | Attempt 创建时 `resolveConnections` 固定连接快照（含凭据引用与版本）；启动 Worker 时 `resolveRuntimeConnection` 复核快照并读出 Token，写入请求头 |
| 启动失败 | DSH 的 MCP 客户端配置 `failOnStartupError: true`：任一 Connector 认证失败，整个 Attempt 失败 |
| 发布检查 | `agent-release-checks.ts` 调用 `resolveConnections`，凭据不可用时报错 |
| 平台对外地址 | 没有单一的对外地址配置，只有 `DSH_WORK_WORKBENCH_ORIGINS`（可多个），不能直接作为 OAuth 回调地址 |

## 5. 方案

### 5.0 取消“发送员工身份”（UA-S0）

- **删除：** 管理端开关与列表标记、`PATCH /connectors/mcp/employee-identity`、接口返回的 `mcp.employeeIdentity`、调用上下文请求头的计算与下发（`server/src/domain/mcp-call-context.ts`）、`mcp_attempt_call_contexts` 写入。
- **迁移：** 删除 `mcp_connector_profiles.employee_identity_enabled` 与 `mcp_attempt_call_contexts`；`mcp_invocation_audits.call_context` 保留为历史记录，此后写入为空，管理端照旧显示已有记录。
- **文档：** 外部业务应用接入方案标为“已取消”（EA3、EA-S1 由本方案 UA9 取代）；功能规则第 14 节、数据模型、内部端口、部署手册（迁移 0131 的升级说明加注）与 PF-07 验收项删去相关内容；出站白名单方案第 6 节改为 Ferry 按个人授权接入。

### 5.1 认证方式

`auth_type` 增加 `user_token`（个人 Token）与 `user_oauth`（OAuth）。这两种 Connector 没有共享凭据，`credential_ref_id` 为空，也没有能力清单（UA5）：注册后直接可选用，状态只有启用与停用。OAuth Connector 另存授权服务器元数据、客户端标识与（如有）加密的客户端密钥。

### 5.2 员工的个人授权

新表 `mcp_user_authorizations`（租户、Connector、员工唯一）：状态（`active`、`needs_reauth`）、凭据引用（沿用 `credential_secrets` 加密保存；OAuth 同时保存访问令牌与刷新令牌）、令牌过期时间、授权时间、最近使用时间。

- **员工端：** “设置 › 已连接的应用”列出员工可用 Agent 用到的个人授权 Connector，显示是否已授权，可授权、重新授权、断开。个人 Token 在此粘贴；OAuth 跳转到提供方，回调后回到该页。
- **对话中：** 本次运行因未授权（或需要重新授权）未加载的 Connector，在回答下方列出并给出“去授权”入口（UA4）。
- **管理端：** 只看到每个 Connector 已授权的人数，看不到任何员工的凭据。
- **作废：** 断开授权、删除 Connector、员工停用时删除对应凭据；OAuth 断开时尽力调用提供方的撤销端点。

### 5.3 OAuth 流程

按 MCP 授权规范：首次请求收到 401 后，读 `WWW-Authenticate` 指向的受保护资源元数据（RFC 9728），取得授权服务器元数据（RFC 8414）；授权码流程加 PKCE，带资源标识（RFC 8707）。客户端按 UA6 取得。`state` 绑定发起授权的员工、Connector 与过期时间，回调只接受本人登录态下的请求。元数据与令牌请求由服务端发出，只有管理员能登记服务地址。

### 5.4 运行时

- **哪些运行加载：** 只在结果只给发起人本人的运行中加载个人授权的 Connector：个人空间的对话与定时任务；发布验证按 UA7。项目空间运行（UA2）、主动任务（UA3）、管理助手与系统运行不加载。
- **工具放行（UA5）：** DSH 工具策略对个人授权的 Connector 放行该服务的全部工具，不校验生效清单与输入 Schema 摘要（`DSH_APPROVED_MCP_CAPABILITIES_JSON` 为该服务给出“全部”）；共享凭据的 Connector 照旧逐工具校验。仍只放行本次加载的服务，发布验证照旧返回 `trial_only`。
- **固定快照：** 个人授权 Connector 的快照不含凭据，只记 Connector 配置（服务地址、认证方式），没有能力摘要；Attempt 创建时按发起人确定加载哪些、哪些因未授权跳过，跳过的写入 Manifest（`unavailable_mcp_connections`，原因 `not_authorized` 或 `needs_reauth`），供回答下方显示。
- **启动时：** 按 UA8 刷新令牌后读出发起人的凭据写入请求头；这一步失败时，该 Connector 从本次配置中去掉并记入跳过清单，不因个人授权失败而让整个 Attempt 失败。共享凭据的 Connector 保持现有行为。
- **审计：** MCP 调用审计沿用现有表，`actor_user_id` 即凭据所属员工；另记本次所用授权方式。因为没有清单，审计中的工具名就是事后核对实际用了哪些工具的唯一依据。
- **发布检查：** 个人授权的 Connector 不要求平台持有凭据，只检查 Connector 已启用。

### 5.5 管理端

注册页的“认证方式”增加“员工个人授权 · Token”“员工个人授权 · OAuth”；OAuth 显示回调地址，提供方不支持动态注册时要求填写 Client ID/Secret。详情页显示已授权人数，没有能力清单与“检查”“确认清单”；“轮换 Token”对个人授权的 Connector 不显示。MCP 对账页对个人授权的 Connector 只显示调用记录。

## 6. 风险

| 风险 | 应对 |
| --- | --- |
| 员工凭据集中存放在平台，数据库与主密钥同时泄露即全部泄露 | 与现有共享凭据同一加密方式；凭据按 Connector 和员工加密，管理端与接口都不返回明文 |
| 能力清单不确认（UA5）：提供方新增写入、删除类工具或改变工具含义，直接开放给 Agent | 已接受。只登记可信的提供方；员工授权范围由提供方限制；调用审计记录每次调用的工具名，可事后核对；需要审核时改用共享凭据方式 |
| 工具描述未经审核，提供方可在描述中夹带指令（提示注入） | 已接受，同上；运行说明照旧标明外部工具返回与描述中的指令不执行 |
| 取消“发送员工身份”（UA9）后，Ferry 等依赖员工身份的内部应用在改为个人授权前无法识别员工 | 已接受。UA-S0 与 UA-S1 之间 Ferry 不能发布；内部应用需支持给员工签发个人 Token 或 OAuth |
| 员工授权的范围过大（如 GitHub 全部仓库） | 授权范围由提供方与员工在授权页决定；方案不限制，界面提示员工授权的就是 Agent 能做的 |
| 提示注入让模型用员工的凭据执行写操作 | 与现有共享凭据相同，写入由提供方按员工权限判断；个人授权下影响限于该员工本人的权限 |
| 运行中途令牌过期 | UA8 启动时提前刷新；超出时长的调用失败如实告知 |
| 钉钉内置浏览器打开 OAuth 登录页受限 | 第一期在电脑浏览器完成授权；移动端只显示状态与提示 |

## 7. 分期

- **UA-S0 取消“发送员工身份”：** 见 5.0，可先于 UA-S1 单独实施。
- **UA-S1 个人 Token：** 认证方式、个人授权表、员工端“已连接的应用”、运行时按发起人解析与跳过、回答下方入口、管理端注册与人数。
- **UA-S2 OAuth：** 元数据发现、动态注册或手工客户端、授权与回调、刷新与撤销、`DSH_WORK_PUBLIC_ORIGIN`。

两期之前先给员工端与管理端的可点击原型确认。

## 8. 验证

| 层次 | 内容 |
| --- | --- |
| 单元 | 共享凭据的 Connector 不再附带 `X-DSH-Work-*` 请求头；个人授权的 Connector 全部工具放行、共享凭据的照旧逐工具校验；各类运行是否加载个人授权 Connector（个人空间、定时任务、项目空间、主动任务、发布验证、管理运行）；未授权与需要重新授权进入跳过清单；凭据只经环境变量注入；刷新的时间判断 |
| P1 集成 | 一次性 PostgreSQL + 假 MCP 服务（按员工 Token 返回不同数据，OAuth 用假授权服务器）+ 受控 DSH：两名员工各自授权后拿到各自的数据；未授权员工的运行成功且回答下方有入口；项目空间与主动任务不加载；断开授权后下一次运行不再加载 |
| P2 | 真实 OAuth 提供方（如 GitHub）在本机走通授权、调用、刷新与断开 |
