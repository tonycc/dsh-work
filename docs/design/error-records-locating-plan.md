# 错误记录定位优化方案

**状态：** 草案，原型待确认（Design 画布“错误记录定位优化原型”：https://claude.ai/artifact/3NBpWk4hZxKc5M5BsB5KA2）；EL1～EL9 的范围与顺序已于 2026-12-03 确认（“全部按建议顺序”），第 3 节 EL-D1～EL-D4 待拍板。
**更新日期：** 2026-12-03（初稿）
**依据：** [错误记录与使用情况方案](error-tracking-usage-plan.md)（OBS-S1，#171 已合入）；2026-12-03 对本机错误记录与运行失败数据的盘点（第 4 节）。
**关联：** [功能规则第 13 节](../development/feature-rules.md#13-管理端模块权限amp-s1amp-s2)、[内部端口与契约](../development/internal-ports.md)、[数据模型](data-model.md)、[架构总览](../development/overview.md)“Agent 执行引擎统一”、验收目录 `e2e/catalog/admin-platform.md`。

## 1. 背景与目标

OBS-S1 让错误“被记下来”，但管理员打开错误记录后仍然**无法直接定位**：看得到“发生了什么”，看不到“是哪个接口、哪一次运行、为什么”。

目标：管理员从错误记录页的任意一条问题出发，**两次点击以内**能回答三件事：

1. 出错的是哪个接口或哪一步（接口模板、运行阶段、工具）；
2. 影响了谁、哪些运行，能跳到对应的 Session；
3. 可能原因与处理办法（错误码说明、当前系统健康）。

## 2. 边界

- 沿用原方案的不采集原则：不存请求体、对话正文、查询参数、完整网址、提示原文与完整 User-Agent；所有文本在服务端脱敏。
- 不引入第三方监控、不做告警、不做性能监控（原方案第 2 节不变）。
- **对原方案边界的两处修改：**
  - 原方案“不做问题处理流程”改为：只做“未处理 / 已处理 / 忽略”三种状态与自动“重新出现”（EL9），不做指派与评论。
  - 原方案“不涉及 Agent 执行链路”改为：Runtime Adapter 把 DSH 进程的诊断输出脱敏后写入**错误记录**（EL8）。这只是平台侧记录，不改 DSH、不改 Run/Attempt 状态流转、不新增执行逻辑，符合 AGENTS.md“Agent 执行统一使用 DSH”。DSH 版本仍锁在 0.1.2-rc.1。

## 3. 待拍板

| 编号 | 问题 | 可选做法 | 建议 |
| --- | --- | --- | --- |
| EL-D1 | 页面在后台或正在关闭时中断的请求（关标签页、电脑休眠、钉钉切后台） | (a) 不记录；(b) 记录但默认隐藏 | **(a)**。这类中断员工通常没有感知，记录只会稀释真正的网络问题；设备离线另记为“设备离线”（EL1） |
| EL-D2 | 已被服务端记录的接口失败（浏览器与服务端链路编号相同）怎么显示 | (a) 两边都在列表里，互相链接；(b) 浏览器那条默认隐藏，服务端问题上显示“员工端看到 N 次 / M 人” | **(b)**，筛选区提供“显示已由服务端记录的接口失败”开关 |
| EL-D3 | DSH 诊断输出保存什么 | (a) 只存结构化字段（JSON-RPC 错误码、DSH 错误分类、进程退出码与信号）；(b) 另存失败前最后 5 行诊断输出，逐行脱敏 | **(b)**。本机 8 次 `RUNTIME_EXECUTION_FAILED` 的原因都只有 “Internal error”，不看诊断输出无从判断；脱敏规则见 6.3 |
| EL-D4 | 谁能修改问题状态 | (a) 运营模块增加修改级 `admin:ops:write`，只用于问题状态；(b) 只有平台管理员；(c) 不做状态，只显示自动标记（本版本新出现、已停止发生） | **(a)**。`admin:write` 自动覆盖，按模块授权的角色需另行勾选；运营模块其余页面仍只读 |

## 4. 现状（2026-12-03 本机数据）

本机共 8 个问题组、21 条样本、25 次失败运行：

| 现象 | 数据 | 原因 |
| --- | --- | --- |
| 次数最多的问题无法定位 | “网络请求失败”39 次，拆成 3 个问题组；样本只有页面名（如 `collab-agent-chat`），没有接口、链路编号、失败类型 | `packages/ui-core/src/http.ts` 调用处有 `path` 与 `method`，但只上报 `{ networkError: true }`；指纹按“页面 + 消息”归并 |
| 有一条连页面都没有 | “接口返回 500 (request_failed)”，`route` 为空 | 同上，接口信息缺失 |
| 同一次失败显示成两个问题 | 员工端“接口返回 503”与服务端“503 EXECUTION_CONTAINER_UNAVAILABLE”共用链路编号（4 条全部对得上），列表中互不关联 | 列表与详情不按链路编号关联，只有“编号查询”会关联 |
| 服务端未预期异常没有根因 | 服务端样本 `stack` 全为空 | `server-failure-records.ts` 固定 `stack: null`；同一接口的 `internal_error` 不论根因都归为一组 |
| 运行问题只有计数 | 12 次 `RUN_TIMEOUT`（`run_events` 中有 `timeout_phase` 与耗时，页面未显示）；8 次 `RUNTIME_EXECUTION_FAILED`，原因只有 “Internal error” | 运行问题视图只做汇总；Runtime Adapter 的 `emitDiagnostic` 直接丢弃 DSH 的诊断输出 |
| 跳转是死路 | “前往 Session 列表”只到 `/sessions` | Session 列表只支持 `?user=` |
| 失败提示不带原错误 | `client_failure` 提示没有错误码、链路编号与接口 | 引发提示的不是 `ApiError`（如网络失败、脚本异常）时没有任何可带的信息 |
| 页面只有原始错误码 | 全是英文错误码，没有原因与建议 | 没有错误码说明 |

21 条样本都没有堆栈，但目前出现的只有“接口”与“提示”两类（本来就没有堆栈），源码映射目前不是瓶颈。

## 5. 优化项

按确认的顺序分为四个切片（第 8 节）。

| 编号 | 优化项 | 解决 |
| --- | --- | --- |
| EL1 | 接口失败带接口模板、失败类型与耗时，按“接口 + 错误码”归并 | 网络失败无法定位、缺页面 |
| EL2 | 浏览器与服务端按链路编号关联 | 一次失败两个问题 |
| EL3 | Session 列表支持按运行编号、会话编号定位，所有跳转带编号 | 死路跳转 |
| EL4 | 服务端未预期异常保留脱敏堆栈并参与归并 | 服务端没有根因 |
| EL5 | 运行问题可下钻到具体运行 | 运行问题只有计数 |
| EL6 | 失败提示带原错误的类型、接口模板与链路编号 | 提示没有原错误 |
| EL7 | 错误码说明与处理建议，相关错误显示当前系统健康 | 只有错误码 |
| EL8 | DSH 诊断输出脱敏后写入错误记录 | “Internal error” |
| EL9 | 问题状态与自动标记 | 无法排优先级、无法确认已修复 |

## 6. 方案

### 6.1 数据（迁移 `0150_error_records_locating`）

- `error_groups` 新增：`endpoint text`（接口模板，如 `POST /api/workbench/v1/sessions/:sessionId/runs`，≤256）、`first_release text`、`status text not null default 'open'`（`open` / `resolved` / `ignored`）、`status_changed_at`、`status_changed_by`、`resolved_release`。`source` 增加 `runtime`，`kind` 增加 `run`。
- `error_occurrences` 新增：`failure text`（`http` / `network` / `timeout` / `offline`）、`elapsed_ms integer`、`diagnostic text`（≤2,048，EL8）。
- 索引：`error_groups (tenant_id, endpoint)`、`error_groups (tenant_id, status, last_seen_at desc)`。
- 已有数据不回填：旧样本按 90 天保留期自然过期，旧问题组的 `endpoint` 为空，列表显示“—”。

### 6.2 采集与归并

**EL1 接口失败（`packages/ui-core/src/http.ts`、`error-reporting.ts`）：**

- 上报新增 `endpoint: { method, path }`（`path` 为去掉 `baseUrl` 前缀与查询参数后的请求路径）、`failure`、`elapsedMs`。
- 失败类型：`TimeoutError` → `timeout`；`navigator.onLine === false` → `offline`；其余抛出 → `network`；非 2xx → `http`。
- 页面隐藏中（`document.visibilityState === 'hidden'`）或 `pagehide` 之后发生的中断不上报（EL-D1）；`AbortError` 仍不上报。
- **服务端把路径换成接口模板：** 按服务端已注册的路由表匹配 `method + path`，只保存匹配到的模板；匹配不到存为“未登记接口”。原始路径（其中含会话、运行等编号）只用于匹配，不入库、不写日志。
- 指纹改为：端 + `api` + 接口模板 + （错误码，没有时为失败类型）。页面名留在样本中，详情里按页面分组计数。
- 消息改为可读文字：`发起运行 · 网络失败（离线）`、`发起运行 · 返回 503 EXECUTION_CONTAINER_UNAVAILABLE`。接口的中文名取自路由登记时的说明，没有说明时显示模板。
- 实时流（SSE）放弃重连时同样带上接口模板。

**EL2 链路关联：**

- 服务端问题组额外给出“员工端看到”：同期内与该组样本链路编号相同的浏览器样本次数与人数。
- 浏览器 `api` 问题组中，期内所有样本都能按链路编号对上服务端样本的，默认在列表隐藏（EL-D2），筛选区开关“显示已由服务端记录的接口失败”。
- 详情抽屉中，带链路编号的样本显示“对应的服务端失败”（服务端问题名，可点开）；反向亦然。

**EL4 服务端未预期异常：**

- `classifyHttpError` 判为未预期异常（非类型化错误、状态 500）时，把 `sanitizeStack(error.stack)` 写入样本，指纹在“路由模板 + 错误码”之后加上堆栈中第一个属于本项目源码的帧（`文件名:函数名`）。
- 类型化错误（如 `EXECUTION_CONTAINER_UNAVAILABLE`）仍按“路由模板 + 错误码”归并，不存堆栈。
- 消息带上错误类型名（如 `TypeError`），仍按 6.3 脱敏。

**EL6 失败提示：**

- `ApiError` 增加只读字段 `endpoint`（方法 + 路径），`reportNotice` 遇到 `ApiError` 时带上它，服务端同样换成接口模板。
- 引发提示的不是 `ApiError` 时，记录原因类型：`network`（网络失败）、`script`（脚本异常，带脱敏后的错误类型名），不再统一为 `client_failure`；网络失败时同时带上失败的接口模板。
- 失败提示的指纹改为：端 + `notice` + 页面 + 动作名 + 错误码或原因类型。

**EL8 DSH 诊断输出（Runtime Adapter）：**

- `emitDiagnostic` 改为在每个 Attempt 内保留最近 20 行诊断输出（只在内存，Attempt 结束即释放），**仍不作为 Run Event**（员工端可见运行事件，诊断不对员工展示）。
- Attempt 失败时（`run.failed`，含超时），平台向错误记录写入一条 `source: runtime`、`kind: run` 的样本：
  - `message`：错误码与中文说明，如 `RUNTIME_EXECUTION_FAILED · 运行时执行失败`；
  - `run_id`、`user_id`（发起人）、`release`；
  - `diagnostic`：JSON-RPC 错误码、DSH 错误分类（`AcpProtocolError.data.category`）、进程退出码与信号，以及（EL-D3 选 (b) 时）失败前最后 5 行诊断输出，逐行按 6.3 脱敏；
  - 指纹：`runtime` + 错误码 + 规范化后的第一行诊断（没有时为 DSH 错误分类）。这样同为 “Internal error” 但根因不同的失败会分开。
- 只写错误记录，不改 `run_attempts`、`run_events` 与运行状态；写入失败只写 stderr，不影响运行收尾。
- 用户取消与授权撤销（`AUTHORIZATION_REVOKED`）不写入。

### 6.3 脱敏（补充）

沿用原方案 6.3。新增：

- **诊断输出逐行处理：** `diagnosticMessage`（遮盖凭据、网址、结构化数据）→ `maskQuotedText`（引号内容替换为“[内容]”）→ `maskPersonalData`（数据防护内置规则）；绝对路径只留最后一段文件名；每行 ≤300 字符，总长 ≤2,048。
- **接口路径：** 只保存匹配到的模板，原始路径不入库。
- **错误类型名：** 只接受 `^[A-Za-z][A-Za-z0-9_]{0,40}$`，其余丢弃。

### 6.4 管理端页面

**问题列表（问题视图）：**

- 列：问题（中文消息，下一行接口模板或页面）、来源 · 类型、次数、影响人数、首次 / 最近、状态。
- 标记：`新`（首次出现的版本是当前最新版本）、`重新出现`（已处理后又发生）、`服务端已记录 N 次`（EL2）。
- 筛选新增：状态（默认“未处理”）、接口（按模板搜索）；来源增加“运行”（`runtime`）。
- 默认隐藏“设备离线”类与已由服务端记录的接口失败，各有开关。

**详情抽屉：**

- 顶部：中文消息、标记、次数与人数、接口模板、**错误码说明与处理建议**（EL7）。
- “可能原因与处理”：取自错误码说明；错误码属于执行与运行时类（如 `EXECUTION_CONTAINER_UNAVAILABLE`、`RUNTIME_EXECUTION_FAILED`、`RUN_TIMEOUT`、`RUNTIME_WORKER_CRASH`）时，显示**当前**系统健康摘要（磁盘余量、执行镜像、DSH 可用性），并链接到“系统健康”；明确标注是“当前状态”，不代表发生时。
- “分布”：按页面、按客户端、按版本的次数。
- “对应的服务端失败 / 员工端看到”（EL2）。
- 样本：时间、员工、页面、客户端、版本、失败类型与耗时、链路编号、运行编号；运行编号直接跳到 Session 列表并打开该运行（EL3）。
- 运行类问题显示脱敏后的诊断输出（EL8）；服务端未预期异常显示堆栈（EL4）。
- 状态操作（EL9）：“标为已处理”（记录当前最新版本为 `resolved_release`）、“忽略”、“重新打开”；只对有修改权限的管理员显示（EL-D4）。

**运行问题（EL5）：**

- 原因表与工具表的每一行可点开，右侧抽屉列出该原因下最近 50 次运行：时间、员工、AI 同事、入口（个人对话 / 项目空间 / 定时任务）、耗时、超时阶段（`timeout_phase`）、最后一次工具调用（工具名与结果）、诊断摘要（EL8 有记录时），每行跳到 Session 列表并打开该运行。
- “成功但没有回答”同样可点开。
- 原因名称使用错误码说明（EL7）。

**Session 列表（EL3）：**

- 支持 `?runId=` 与 `?sessionId=`：定位并直接打开该会话详情、选中该运行；找不到或无权查看时提示“未找到该运行”。
- 错误记录页、编号查询、运行问题中的所有运行跳转都带编号。

### 6.5 错误码说明（EL7）

- 新增 `server/src/domain/error-explanations.ts`：错误码 → 中文名、可能原因、处理建议、相关页面（系统健康、Runtimes、模型治理、平台配置等）。服务端返回给错误记录接口，前端不维护第二份。
- 第一批覆盖：运行失败码（`RUN_TIMEOUT`、`RUNTIME_EXECUTION_FAILED`、`RUNTIME_WORKER_CRASH`、`MODEL_INVOCATION_FAILED`、`MODEL_UPSTREAM_UNAVAILABLE`、`NETWORK_UNAVAILABLE`、`TOOL_TIMEOUT`、`SERVICE_RESTARTED`、`AUTHORIZATION_REVOKED`）、工具失败码（含 `TOOL_PERMISSION_DENIED`）、常见接口错误码（`EXECUTION_CONTAINER_UNAVAILABLE`、`internal_error`、`request_failed` 等）与网络失败类型。
- 未登记的错误码显示原码与“暂无说明”；单元测试检查运行失败码全部有说明。

### 6.6 问题状态（EL9）

- 状态：`open`（未处理）、`resolved`（已处理）、`ignored`（忽略）。
- 自动重新出现：`resolved` 的问题再次发生时改回 `open` 并标记“重新出现”；`ignored` 的问题继续计数但不改状态。
- “新”标记由 `first_release` 计算，不需要人工操作。
- 状态修改写审计（`error_group.status_changed`），记录操作人与前后状态。
- 权限按 EL-D4：选 (a) 时新增权限码 `admin:ops:write`，`READ_ONLY_MODULES` 移除 `ops`，但运营模块中只有问题状态这一项修改操作；角色弹窗的“运营”显示“查看 / 修改”。

## 7. 风险

| 风险 | 处理 |
| --- | --- |
| 接口路径中的编号泄露 | 只保存服务端路由表匹配出的模板；原始路径不入库、不写日志 |
| DSH 诊断输出含路径、模型供应商信息或员工内容片段 | 只写错误记录，不进运行事件；逐行脱敏并限长；只对有运营查看权限的管理员可见 |
| 运行失败写错误记录拖慢运行收尾 | 异步写入，失败只写 stderr |
| 运营模块不再是纯只读（EL-D4 (a)） | 修改级只覆盖问题状态，并写审计；`admin:write` 角色自动覆盖，按模块授权的角色默认没有 |
| 隐藏已由服务端记录的接口失败后漏看浏览器侧问题 | 只隐藏期内**全部**样本都能对上的组，并在服务端问题上显示员工端次数；开关可显示 |
| 新旧指纹并存导致同一问题出现两组 | 旧组的样本随保留期过期；上线后的版本说明中注明 |

## 8. 实施切片

先做可点击原型（错误记录列表、问题详情抽屉、运行问题下钻、Session 定位），确认后进入实施。

| 切片 | 内容 | 依赖 |
| --- | --- | --- |
| EL-S1 定位基础 | EL1、EL2、EL3、EL4；迁移 `0150` 中与之相关的列 | — |
| EL-S2 运行下钻与说明 | EL5、EL6、EL7 | EL-S1（跳转与接口模板） |
| EL-S3 DSH 诊断 | EL8 | EL-S2（错误码说明、运行问题抽屉） |
| EL-S4 问题状态 | EL9、权限码与角色弹窗 | EL-S1 |

## 9. 验收

只做本机验证。

- **单元：** 失败类型判定与页面隐藏时不上报；路由模板匹配（含未登记接口、不保存原始路径）；新指纹；未预期异常的堆栈帧选取；诊断输出逐行脱敏（凭据、网址、引号内容、个人信息、绝对路径）与限长；错误码说明覆盖全部运行失败码；状态自动重新出现。
- **P1（PostgreSQL 集成）：** 浏览器与服务端按链路编号关联、默认隐藏规则；运行问题下钻列表与 Session 定位；运行失败写入 `runtime` 样本且不改运行状态；状态修改的权限与审计。
- **P1 受控 DSH：** 让 DSH 返回 “Internal error” 并在 stderr 输出可识别的诊断行，核对错误记录中的诊断为脱敏后的内容，运行事件中没有诊断。
- **P0 浏览器冒烟：** 列表、筛选、详情抽屉、运行问题下钻、Session 定位可用；员工端触发一次网络失败后上报包含接口与失败类型。
- 验收旅程先写入 `e2e/catalog/admin-platform.md`（Spec 先行）。

## 10. 同步清单

- 迁移 `0150_error_records_locating`；[数据模型](data-model.md)。
- `docs/development/openapi-admin.json`（错误记录、运行问题下钻、问题状态、Session 定位参数）、`openapi-auth.json`（上报新增字段）。
- [内部端口与契约](../development/internal-ports.md)：上报字段、错误记录写入端口（Runtime Adapter → 错误记录）。
- [功能规则](../development/feature-rules.md)：错误记录可见内容（诊断输出）、第 13 节运营模块权限（EL-D4）。
- [架构总览](../development/overview.md)：Runtime Adapter 写入错误记录（不改执行链路）。
- [错误记录与使用情况方案](error-tracking-usage-plan.md)：第 2 节两处边界改动指向本方案。
- 管理端角色弹窗与 `apps/admin-web/src/App.test.ts`（EL-D4）；验收目录 `e2e/catalog/admin-platform.md`；P0 冒烟服务的确定性数据。
