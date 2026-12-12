# MCP 员工个人授权方案

**状态：** 第 3 节 UA1～UA13 全部已确认（2026-12-10）；UA-S0 已实施（2026-12-10，迁移 `0176_drop_mcp_employee_identity`）；UA-S1 原型已确认（[原型](https://claude.ai/artifact/5eTK7697PVVXDxHr6eRZGH)）；UA-S1a 已实施（2026-12-11，迁移 `0177_mcp_user_authorizations`）；UA-S1b 已实施（2026-12-12，无迁移）；UA-S1c 已实施（2026-12-12，无迁移），UA-S1 完成；UA-S2 未实施。<br>
**更新日期：** 2026-12-12（实施 UA-S1c：5.2 补充列表范围、更换 Token 的写法与较早轮次的显示，5.4 确定 DSH 启动失败不从日志判断）；2026-12-11（按 PR #292 评审修改：同源 307/308 跟随后判定、探测时限 5 秒、能力边界只列加载的服务、Task 接口运行、5.4 文字与实现对齐、启动时才失效与执行期复核的口径）；2026-12-11（实施 UA-S1a：UA-S1 拆为数据与运行时、管理端、员工端三个切片）；2026-12-10（按 PR #289 评审修改：认证判定只以 401/403 判无效，400 等其余响应视为通过；“全部检查”跳过个人授权的 Connector；获取方法可修改；连不上的跳过也列出；发布验证操作人可授权；移动端口径；验证补全）；2026-12-10（UA-S1 原型确认，新增 UA10～UA13：获取方法、保存时校验、授权人数位置、对话中就地授权）；2026-12-10（实施 UA-S0：删除“发送员工身份”与调用上下文，迁移 0176）；2026-12-10（按 PR #284 评审修改：个人授权连接启动失败不让 Attempt 失败、快照按发起人解析、UA-S0 删除清单补全、共享凭据写入授权的新口径、迁移不可回滚、全部放行改用单独变量）；2026-12-10（确认 UA5～UA9：个人授权的 Connector 不确认能力清单、全部放行；取消“发送员工身份”）；2026-12-10 首版<br>
**依据：** MCP 连接器服务（`server/src/modules/tool/postgres-mcp-connector-service.ts`）、加密凭据存储（`postgres-encrypted-credential-store.ts`）、Attempt patch 生成（`server/src/modules/runtime/dsh-attempt-patch.ts`）、调用上下文（`server/src/domain/mcp-call-context.ts`，已由 UA-S0 删除）。<br>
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
| UA10 | 员工去哪里创建个人 Token | **已确认（2026-12-10，UA-S1 原型）：** 管理员登记个人 Token Connector 时可填写“员工获取 Token 的方法”（选填，纯文本，登记后可在连接器详情修改），员工的授权窗口显示这段说明 |
| UA11 | 保存个人 Token 时是否校验 | **已确认（2026-12-10）：** 校验。保存前平台用该 Token 向服务发一次无副作用的 `ping`，按 5.4 的认证判定处理：无效时提示 Token 无效；连不上时提示稍后重试，一直连不上请联系管理员。这两种情况都不保存，更换 Token 时原 Token 保留；判定通过才保存 |
| UA12 | 管理端在哪里显示已授权人数 | **已确认（2026-12-10）：** 只在连接器详情显示；列表的工具列对个人授权的 Connector 显示“—” |
| UA13 | 对话中“去授权”怎么打开 | **已确认（2026-12-10）：** 在当前页面弹出授权窗口（与“已连接的应用”同一个），授权后该行改为“下次提问时使用”（定时任务的回答下方为“下次执行时使用”），不跳转页面。OAuth（UA-S2）需要跳转提供方，入口形式随 UA-S2 原型确定 |

## 4. 现状

| 项 | 现状 |
| --- | --- |
| 认证方式 | `connectors.auth_type` 只有 `none` 与 `bearer`；`bearer` 的凭据存于 `credential_refs` + `credential_secrets`（AES-256-GCM，主密钥 `DSH_CREDENTIAL_MASTER_KEY`），每个 Connector 一份 |
| 运行时解析 | Attempt 创建时 `attempt-dispatcher.ts` 经 `buildRuntimeSnapshot(deps, versionId, …)`（`agent-runtime-snapshot.ts`）调用 `resolveConnections`，只传 Agent 版本的连接器选择，不带发起人、运行类型与空间类型；快照含凭据引用与版本。启动 Worker 时 `resolveRuntimeConnection` 复核快照并读出 Token，写入请求头 |
| 可用判断 | `isUsable` 要求连接正常且有已确认的生效清单；快照类型 `McpConnectionSnapshot`（`runtime-types.ts`）的 `auth_type` 只有 `none`、`bearer`，`capability_digest` 必填 |
| 启动失败 | 每个连接都写 `failOnStartupError: true`（`dsh-attempt-patch.ts`）：任一 Connector 连接或认证失败，整个 Attempt 失败 |
| 工具策略 | `dsh-work-tool-policy.js` 只放行 `DSH_APPROVED_MCP_CAPABILITIES_JSON` 中的工具；该变量任一处格式错误即整体视为空清单，全部 MCP 工具被拒 |
| 发布检查 | `agent-release-checks.ts` 调用 `resolveConnections`：连接器停用、没有已确认的生效清单或凭据不可用时报错 |
| 平台对外地址 | 没有单一的对外地址配置，只有 `DSH_WORK_WORKBENCH_ORIGINS`（可多个），不能直接作为 OAuth 回调地址 |

## 5. 方案

### 5.0 取消“发送员工身份”（UA-S0）

- **删除：** 管理端开关与列表标记、`PATCH /connectors/mcp/employee-identity`、接口返回的 `mcp.employeeIdentity`、调用上下文请求头的计算与下发（`server/src/domain/mcp-call-context.ts`）、`mcp_attempt_call_contexts` 写入。
- **迁移：** 删除 `mcp_connector_profiles.employee_identity_enabled` 与 `mcp_attempt_call_contexts`；`mcp_invocation_audits.call_context` 保留为历史记录，此后写入为空，管理端照旧显示已有记录。
- **审计写入：** `recordMcpInvocation` 中读取 `mcp_attempt_call_contexts` 的子查询随表删除，`call_context` 写空。
- **测试：** 删除 `mcp-employee-identity-dsh.e2e.integration.test.ts` 与 `server/package.json` 的 `test:ea:e2e`；修改 MCP 治理集成测试（`mcp-connector-governance.integration.test.ts`）、`mcp-call-context` 单元测试与 `e2e/mvp-smoke.spec.ts` 中的相关用例；P0 冒烟删去 `p0-smoke/admin-routes.ts` 的开关路由、`admin-query-service.ts` 的开关处理与 `data.ts` 中的 `employeeIdentity` 数据。
- **迁移：** 新迁移删除列与表，不可回滚（降级会丢开关状态与历史调用上下文的关联表）。部署手册为该迁移单独写一节升级说明，并把它加入不可回滚迁移的列表（现只列 0129）；0131 的升级说明加注“已由该迁移取消”。
- **写入授权的口径（取代 PF-07 的原依据）：** PF-07 当初移出写入审批的理由是“外部应用凭调用上下文授权写入”（`pf07-platform-acceptance.md`、`overview.md`）。取消后改为：需要按员工权限判断写入的应用一律改用员工个人授权，由提供方按员工自己的凭据判断；共享凭据的 Connector 写入以该凭据的权限为准，平台不另设写入审批。
- **文档：** 外部业务应用接入方案标为“已取消”（EA3、EA-S1 由本方案 UA9 取代）；功能规则第 14 节、数据模型、内部端口、`development.md`（EA-S1 测试入口）、`overview.md`（EA-S1 条目与 PF-07 依据）、`pf07-platform-acceptance.md`（按上条改写依据）、文档索引中“EA-S1 已实施”一行删去或改写；验收目录 `e2e/catalog/admin-platform.md` 删除 PF-MCP-03 与 PF-MCP-P2 第 4 步；出站白名单方案第 6 节改为 Ferry 按个人授权接入。

### 5.1 认证方式

`auth_type` 增加 `user_token`（个人 Token）与 `user_oauth`（OAuth）。这两种 Connector 没有共享凭据，`credential_ref_id` 为空，也没有能力清单（UA5）：注册后直接可选用，状态只有启用与停用。`user_token` Connector 另存管理员填写的“员工获取 Token 的方法”（选填纯文本，可在连接器详情修改，UA10）。OAuth Connector 另存授权服务器元数据、客户端标识与（如有）加密的客户端密钥。

### 5.2 员工的个人授权

新表 `mcp_user_authorizations`（租户、Connector、员工唯一）：状态（`active`、`needs_reauth`）、凭据引用（沿用 `credential_secrets` 加密保存；OAuth 同时保存访问令牌与刷新令牌）、令牌过期时间、授权时间、最近使用时间。

- **员工端：** “用户中心 › 已连接的应用”列出员工可用 Agent 与本人可发布验证的 Agent（UA7）用到的个人授权 Connector：名称、哪些 Agent 使用、状态（未授权、已授权、需要重新授权）、授权时间与最近使用时间；可授权、更换 Token、重新授权、断开（断开前确认）。个人 Token 在授权窗口粘贴，窗口显示管理员填写的获取方法（UA10），并写明授权后哪些 Agent 能以员工的身份在该系统中操作；保存前校验（UA11）。OAuth 跳转到提供方，回调后回到该页。列表范围：可用 Agent 的当前版本、本人个人会话与定时任务仍固定着的旧版本、本人可发布验证的 Agent 的待发布版本；已经授权过的始终列出，Connector 停用或不再有可用 Agent 使用时只能断开。没有这类应用时不显示该分区。更换 Token 写入新的凭据引用再删除旧的，不在原引用上轮换，正在用旧 Token 检查的运行不会把新 Token 标为失效；校验期间地址被改、Connector 停用或删除、账号停用时不保存。
- **对话中：** 本次运行没有加载的个人授权 Connector 在回答下方逐个列出：未授权或需要重新授权的写“GitHub 未授权，本次没有使用”，给出“去授权”或“重新授权”，就地弹出授权窗口（UA13）；启动前检查连不上的写“GitHub 暂时连不上，本次没有使用”，不给入口。授权后改为“下次提问时使用”只对最新一轮显示，较早的轮次与单聊中较早的会话只保留当时的事实、不给入口；跳过之后已在别处换好 Token 的，点击时直接改写，不再要求粘贴；Connector 已停用或删除时也不给入口。只有这次跳过之后的授权才算已授权（凭据解不开时授权仍为有效，但仍须重新授权）。
- **发布验证：** 发布验证（UA7）跳过的个人授权 Connector 在验证结果中同样列出，“去授权”在新标签页打开员工端“用户中心 › 已连接的应用”。只有能编辑 Agent 的管理员、且 Connector 仍启用时给入口；仍在验证的版本用到的 Connector 也计入可授权范围（验证后草稿再改，旧案例仍可重跑）。
- **管理端：** 只在连接器详情看到已授权人数（UA12），看不到任何员工的凭据。
- **作废：** 断开授权、删除 Connector、员工停用时删除对应凭据；OAuth 断开时尽力调用提供方的撤销端点。

### 5.3 OAuth 流程

按 MCP 授权规范：首次请求收到 401 后，读 `WWW-Authenticate` 指向的受保护资源元数据（RFC 9728），取得授权服务器元数据（RFC 8414）；授权码流程加 PKCE，带资源标识（RFC 8707）。客户端按 UA6 取得。`state` 绑定发起授权的员工、Connector 与过期时间，回调只接受本人登录态下的请求。元数据与令牌请求由服务端发出，只有管理员能登记服务地址。

### 5.4 运行时

- **哪些运行加载：** 只在结果只给发起人本人的运行中加载个人授权的 Connector：个人空间的对话与定时任务，以及个人空间中经 Task 接口发起的运行（结果只有发起人可读）；发布验证按 UA7。项目空间运行（UA2）、主动任务（UA3）、管理助手与系统运行不加载。
- **固定与按员工解析：** `attempt-dispatcher.ts` 把运行类型（`purpose`）与空间传给 `buildRuntimeSnapshot`，由它判断本次是否适用，再调用 `McpScopePort.resolveConnections(scope, { personal })`。不适用的运行直接略过个人授权的 Connector；适用的运行把已启用的个人授权 Connector 固定进 Manifest，不看员工是否已授权。Worker 启动时按 Manifest 的 `user_context.user_id`（即发起人 `run.requestedBy`，个人空间运行中与 `principal_context.disclosure_user_id` 相同）读取该员工的授权，决定加载或跳过。
- **类型与可用判断：** `McpConnectionSnapshot.auth_type` 增加 `user_token`、`user_oauth`；个人授权的快照不含凭据，`capability_digest` 为全零（Manifest 结构要求摘要格式），`sameSnapshot` 对它不比较摘要，仍比较 Connector、服务名、传输方式、地址与认证方式。`isUsable` 对个人授权的 Connector 只要求已启用，不要求生效清单；否则会被拒绝而不是跳过。
- **工具放行（UA5）：** 个人授权的服务名单独经新环境变量 `DSH_UNRESTRICTED_MCP_SERVERS_JSON` 下发，不写进 `DSH_APPROVED_MCP_CAPABILITIES_JSON`（该变量格式出错会整体清空，牵连共享凭据的 Connector）。工具策略的模型可见过滤（`isToolNameAllowed`）与执行前校验（`validateMcpExecution`）都对名单内的服务放行全部工具；名单仍须是本次加载的服务（`DSH_ALLOWED_MCP_SERVERS_JSON` 的子集），发布验证照旧返回 `trial_only`。共享凭据的 Connector 照旧逐工具校验。
- **启动前检查：** Worker 启动前，平台按 UA8 刷新令牌，再用该员工的凭据向服务发一次无副作用的 `ping`（请求写法同 `diagnoseMcpAuthenticationFailure`，但每次都发，不只在 DSH 报 Internal error 时），按认证判定处理：无效时把该员工的授权标为 `needs_reauth`（只改本次检查所用的凭据，员工期间换了 Token 时保持新授权）、跳过该 Connector；连不上时跳过（原因 `unavailable`），授权状态不变；通过时加载，并记最近使用时间。整次探测时限 5 秒：服务卡住时，个人空间的每次运行启动最多多等这么久。探测由平台进程直接发出，不经 DSH home `.env` 中的代理，个人授权的服务须能从平台直连。
- **认证判定：** 平台不与服务建立 MCP 会话（成功的 MCP 通信仍归 DSH），只看这次 `ping` 的 HTTP 结果：401、403 为无效；没有响应、超时、3xx、404、5xx 为连不上；同源的 307、308 先跟随（最多 3 次，DSH 的 MCP 客户端同样跟随）再判定，跨源跳转不跟随，避免把凭据带到别处；其他响应（包括有状态服务对不带会话号的请求返回的 400）说明凭据已通过认证，为通过。保存时校验（UA11）用同一判定。`diagnoseMcpAuthenticationFailure` 注释里“成功的 MCP 流量都归 DSH”相应改为“平台只发认证探测，不建立会话”。
- **启动失败不牵连：** 个人授权的连接写 `failOnStartupError: false`，检查通过后在启动瞬间失效（如员工刚好在对方撤销）也只是本次没有该服务的工具，不让整个 Attempt 失败；共享凭据的连接保持 `true`。这种情况平台不知道：不写跳过记录，授权仍为有效，系统提示仍列出该服务（已接受，概率低。2026-12-12 核对 DSH 0.1.2-rc.1：`failOnStartupError: false` 的启动失败只写一行日志文本，没有可供平台读取的状态，不从日志文本判断）。
- **能力边界：** 系统提示“本次执行的实际能力边界”只列本次加载的 MCP Server，跳过的个人授权服务不告诉模型可用；错误记录的上下文回执把跳过的标为“未加载”并写明原因。
- **执行期复核：** 与共享凭据的 Connector 相同，固定的个人授权 Connector 被停用、删除或改地址时，在途与排队的 Attempt 被拒，包括本次没有加载它的。
- **跳过记录：** Manifest 在 Attempt 创建时固定，启动时才发现的跳过写不进去。跳过统一记入新表 `mcp_attempt_skips`（Attempt、Connector、原因 `not_authorized`、`needs_reauth` 或 `unavailable`、时间），只在 Worker 启动时写入（排队后取消、从未启动的 Attempt 没有跳过记录）；同一 Attempt 再次启动时按本次结果覆盖。回答下方与发布验证结果中的跳过列表、运行详情都读它。
- **审计：** MCP 调用审计沿用现有表，`actor_user_id` 即凭据所属员工；另记本次所用授权方式。因为没有清单，审计中的工具名就是事后核对实际用了哪些工具的唯一依据。
- **发布检查：** 个人授权的 Connector 不要求平台持有凭据，也不要求生效清单，只检查 Connector 已启用。

### 5.5 管理端

注册页的“认证方式”增加“员工个人 Token”（UA-S1）与 OAuth（UA-S2）。选“员工个人 Token”时不测试连接、不发现工具，填写名称、地址、员工获取 Token 的方法（选填，UA10）与上游权限说明后直接登记，并提示员工授权后该员工能看到的全部工具都开放给 Agent、不逐个确认（UA5）。OAuth 显示回调地址，提供方不支持动态注册时要求填写 Client ID/Secret。列表中个人授权的 Connector 认证方式显示“员工个人 Token”，工具列显示“—”，操作只有“查看”与“更多”（停用、删除），没有“检查”与“轮换 Token”；工具栏“全部检查”跳过个人授权的 Connector，服务端检查（`checkMcpConnector`）对 `user_token`、`user_oauth` 直接拒绝，不写健康记录。详情页显示已授权人数（UA12）、工具“按员工各自授权开放，不确认清单”、获取方法（可修改）与最近调用，没有“认证凭据”、能力清单与“确认清单”。MCP 对账页对个人授权的 Connector 只显示调用记录。

UA-S1b 实现对齐：获取方法选填、最长 2000 字，只能在登记“员工个人 Token”时填写，修改走 `PATCH /api/admin/v1/connectors/mcp/token-instructions`；已授权人数含需要重新授权的员工；登记即为已启用，不写健康记录，列表状态显示“已生效”、延迟显示“未检查”；“测试连接”与“轮换 Token”接口照旧只接受无认证与 Bearer；对账页原本就只列调用记录，无需改动；Agent 能力配置中个人授权的 Connector 不显示工具数。部署手册 12.9 节说明回退到 0177 之前的版本前须删除这类 Connector。

## 6. 风险

| 风险 | 应对 |
| --- | --- |
| 员工凭据集中存放在平台，数据库与主密钥同时泄露即全部泄露 | 与现有共享凭据同一加密方式；凭据按 Connector 和员工加密，管理端与接口都不返回明文 |
| 能力清单不确认（UA5）：提供方新增写入、删除类工具或改变工具含义，直接开放给 Agent | 已接受。只登记可信的提供方；员工授权范围由提供方限制；调用审计记录每次调用的工具名，可事后核对；需要审核时改用共享凭据方式 |
| 工具描述未经审核，提供方可在描述中夹带指令（提示注入） | 已接受，同上；运行说明照旧标明外部工具返回与描述中的指令不执行 |
| 共享凭据的 Connector 不再带员工身份，提供方看不出写入出自哪位员工 | 已接受。需要按员工判断写入的应用改用个人授权（5.0“写入授权的口径”）；平台调用审计仍记录员工与工具名 |
| 取消“发送员工身份”（UA9）后，Ferry 等依赖员工身份的内部应用在改为个人授权前无法识别员工 | 已接受。UA-S0 与 UA-S1 之间 Ferry 不能发布；内部应用需支持给员工签发个人 Token 或 OAuth |
| 员工授权的范围过大（如 GitHub 全部仓库） | 授权范围由提供方与员工在授权页决定；方案不限制，界面提示员工授权的就是 Agent 能做的 |
| 提示注入让模型用员工的凭据执行写操作 | 与现有共享凭据相同，写入由提供方按员工权限判断；个人授权下影响限于该员工本人的权限 |
| 运行中途令牌过期 | UA8 启动时提前刷新；超出时长的调用失败如实告知 |
| 钉钉内置浏览器打开 OAuth 登录页受限 | UA-S2 第一期在电脑浏览器完成 OAuth 授权，移动端只显示状态与提示；个人 Token（UA-S1）在移动端同样可在用户中心与回答下方授权 |

## 7. 分期

- **UA-S0 取消“发送员工身份”：** 见 5.0，可先于 UA-S1 单独实施。
- **UA-S1 个人 Token：** 认证方式与获取方法、个人授权表、员工端“已连接的应用”与保存时校验、运行时按发起人解析与跳过、回答下方入口、管理端注册与人数。分三个切片，任何一个切片都不能让个人 Token 的 Connector 在运行时能跳过它之前就能被登记：
  - **UA-S1a 数据与运行时：** 迁移 0177（授权表、跳过记录、获取方法、审计认证方式），按运行场景固定、Worker 启动时按员工解析与认证探测、跳过记录，`failOnStartupError: false`，`DSH_UNRESTRICTED_MCP_SERVERS_JSON` 与工具策略，发布检查只要求已启用，删除 Connector 与停用员工时作废授权。
  - **UA-S1b 管理端：** 注册、列表与详情（认证方式、工具列“—”、授权人数、可改获取方法），“全部检查”跳过、`checkMcpConnector` 拒绝个人授权的 Connector，P0 冒烟数据。
  - **UA-S1c 员工端：** 用户中心“已连接的应用”与保存时校验，回答下方跳过入口与就地授权，发布验证结果中的跳过列表。
- **UA-S2 OAuth：** 元数据发现、动态注册或手工客户端、授权与回调、刷新与撤销、`DSH_WORK_PUBLIC_ORIGIN`。

两期之前先给员工端与管理端的可点击原型确认。UA-S1 原型已于 2026-12-10 确认（[原型](https://claude.ai/artifact/5eTK7697PVVXDxHr6eRZGH)：管理端 MCP 连接器、员工端用户中心、员工端对话）。

## 8. 验证

| 层次 | 内容 |
| --- | --- |
| 单元 | 共享凭据的 Connector 不再附带 `X-DSH-Work-*` 请求头；个人授权的 Connector 全部工具放行、共享凭据的照旧逐工具校验，`DSH_UNRESTRICTED_MCP_SERVERS_JSON` 格式错误时只拒绝个人授权的服务；启动前检查无效时标 `needs_reauth`、连不上时只跳过、通过时加载；个人授权连接 `failOnStartupError: false`；各类运行是否加载个人授权 Connector（个人空间、定时任务、项目空间、主动任务、发布验证、管理运行）；未授权与需要重新授权进入跳过清单；凭据只经环境变量注入；刷新的时间判断；认证判定（401/403 无效，无响应、超时、404、5xx 连不上，400 等其余响应通过），保存时无效与连不上都不保存、更换 Token 失败时原 Token 保留；“全部检查”跳过、检查接口拒绝个人授权的 Connector；连不上进入跳过清单且不给入口；管理端认证方式显示“员工个人 Token”、工具列“—”、没有“检查”与“轮换 Token”、详情可改获取方法；员工端授权窗口显示获取方法与校验失败提示，回答下方三种跳过文案（含定时任务“下次执行时使用”）与就地弹窗 |
| P1 集成 | 一次性 PostgreSQL + 假 MCP 服务（按员工 Token 返回不同数据，OAuth 用假授权服务器）+ 受控 DSH：两名员工各自授权后拿到各自的数据；未授权员工的运行成功且回答下方有入口；员工在对方撤销 Token 后运行仍成功并提示重新授权；项目空间与主动任务不加载；断开授权后下一次运行不再加载；另起一个有状态的假 MCP 服务：有效 Token 能保存并在运行中加载，无效 Token 保存失败，服务不可达时保存提示连不上；发布验证操作人授权后验证运行加载该 Connector。UA-S1a 已覆盖运行时部分（`mcp-user-authorization.integration.test.ts`；受控 DSH 为 `test:ua:e2e`，个人授权的假服务为有状态服务；另核对检查通过后启动时被拒的连接不让 Attempt 失败、共享凭据的服务未确认的工具仍不可见、跳过的服务不进系统提示），UA-S1c 在同一文件补充列表范围、保存与更换、校验期间变更、断开、会话详情与发布验证结果中的跳过列表；UA-S1b 在同一文件补充管理端登记（不连接服务、无健康记录）、检查被拒、授权人数与获取方法的用例 |
| P2 | 真实 OAuth 提供方（如 GitHub）在本机走通授权、调用、刷新与断开 |
