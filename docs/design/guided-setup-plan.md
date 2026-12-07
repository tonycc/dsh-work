# 引导式安装与初始化方案

**状态：** 第 3 节 GS1～GS8 已全部确认（2026-12-07）；GS-S1 已合入（#259），GS-S2 实施中。<br>
**更新日期：** 2026-12-07（首版；同日原型评审确认 GS1～GS4，随后确认 GS5～GS10；同日为减少工作量把向导缩为“运行环境、创建管理员”两步，模型、企业集成由管理员进入系统后在现有页面配置，删除原 GS9 试运行、GS10 模型厂商预设与原 S3 切片；同日按 PR #257 评审修正：DSH 由 `dev:setup` 获取并写入绝对路径、沿用现有 DSH 查找规则、初始化码不进查询串、入口关闭条件与现有判断一致、`dev:setup` 增加跳过管理员开关）。<br>
**依据：** dsh-work 以开源产品发布（2026-12-07 确定），参考 Tencent/LoopForge 的 `./start.sh` 一键安装；本地环境准备脚本 `pnpm dev:setup` / `pnpm dev:doctor`（PR #255）；现有首个管理员初始化 `auth:bootstrap`（[独立登录](../release/local-authentication.md)）；没有默认模型路由时拒绝运行并提示管理员配置（`server/src/modules/model/model-route-errors.ts`）。<br>
**原型：** [dsh-work 初始化向导原型](https://claude.ai/artifact/LMyeNrrQwsG3mNcxSqAJSj)（2026-12-07 确认）。

## 1. 背景与目标

现在新用户要跨三份文档手工准备数据库、`.env`、DSH checkout，再在终端里初始化管理员，才能登录管理端。PR #255 的 `pnpm dev:setup` 把环境准备合成了一条命令，但仍要求先手工安装 DSH，管理员只能在终端创建。

目标：

1. **终端一条命令装好环境**：`./install.sh` 检查依赖、安装项目依赖、下载并构建锁定版本的 DSH、准备数据库与执行镜像、启动服务，最后打印一次性初始化链接。
2. **浏览器创建管理员**：打开链接后确认运行环境、创建第一位管理员，随即登录并进入“模型治理”页。模型、企业知识库、钉钉等由管理员在现有页面自行配置。

不在本方案内：一键 Docker 部署（服务与 DSH 打进镜像、容器内启动执行容器的路径映射、镜像发布与国内镜像源），另行设计；在向导中配置模型、企业集成或试运行；员工账号与角色的批量创建。

## 2. 边界

- **执行链路不变：** 向导不发起运行、不调用模型。DSH 不可用时向导报告不可用并阻止继续，不降级。
- **DSH 不由用户配置：** DSH 的版本由 Runtime Lock 决定，脚本负责获取与核验；模型凭据由平台模型网关注入，向导只展示 DSH 状态。
- **业务配置留在现有页面：** 新增的只有初始化码校验、初始化前的环境状态与管理员创建三个入口。管理员未配置默认模型时，员工发起的运行沿用现有行为：被拒绝并提示管理员到模型路由页配置。
- **已有部署不受影响：** 已初始化的平台（判断见 GS3），初始化入口一律关闭；升级不改变现有登录与配置。
- **生产部署：** Mac mini 发布包沿用现有部署手册；本方案只保证发布包也能生成初始化码（GS7），首次部署可选用网页初始化。

## 3. 决策

| 编号 | 决策 | 可选做法 | 结论 |
| --- | --- | --- | --- |
| GS1 | 终端安装入口 | (a) 继续 `pnpm install` + `pnpm dev:setup`；(b) 单个 `./install.sh`；(c) `curl … \| bash` 一行命令（含 clone） | **已确认（2026-12-07）：** (b)。用户先 clone 再运行，能先看到脚本内容；脚本内部调用 `pnpm dev:setup`，可重复运行 |
| GS2 | 终端与浏览器的分工 | (a) 终端问答完成全部；(b) 终端装环境，浏览器创建管理员，业务配置在系统内完成 | **已确认（2026-12-07）：** (b)。终端只做环境；浏览器向导只确认运行环境并创建管理员；模型、企业集成由管理员登录后在现有页面配置 |
| GS3 | 浏览器里如何安全地创建第一位管理员 | (a) 第一个注册的账号成为管理员（LoopForge 做法）；(b) 终端打印一次性初始化码，凭码进入；(c) 只允许本机回环地址访问 | **已确认（2026-12-07）：** (b)。取代“没有公开 HTTP 初始化入口”的现行规则（[独立登录](../release/local-authentication.md)，在 GS-S2 同步修改）。初始化码只在数据库中保存哈希，30 分钟有效，创建管理员时作废。“已初始化”沿用 `LocalAuthService.bootstrap` 的现有判断：`local_identity_bootstrap` 有记录或 `local_user_credentials` 有任一账号；已初始化后入口永久关闭，`auth:setup-code` 与三个接口共用这一判断。终端 `auth:bootstrap` 保留，供无浏览器或自动化场景使用 |
| GS4 | 向导步骤与内容 | — | **已确认（2026-12-07）：** 两步，步骤导航在上、内容在下，浅色页面。① 运行环境：只读展示数据库、DSH 版本与提交、执行容器、磁盘、密钥加密五项，DSH 不可用时不能继续并提示 `pnpm dev:doctor`；② 创建管理员：登录账号（手机号或邮箱，对应代码的 `username`）、用户名（对应代码的显示名称 `name`，终端 `auth:bootstrap` 里叫“管理员姓名”）、密码与确认。创建成功页提醒备份数据库时同时备份服务器上的 `.env`，进入管理端后落在“模型治理”页。链接无效或过期、平台已初始化各有状态页 |
| GS5 | DSH 如何获得 | (a) 用户按 DSH Runtime 指南手工安装；(b) 脚本按 Runtime Lock 自动 clone、构建、核验 | **已确认（2026-12-07）：** (b)。由 `pnpm dev:setup` 在准备好 `.env` 之后执行：先按现有查找规则（`DSH_RUNTIME_COMMAND`，否则 `DSH_RUNTIME_HOME` / `DSH_REPOSITORY`，否则仓库旁的 `../deepseek-harness`）查找，找到且版本、提交与 Runtime Lock 一致，或设置了 `DSH_RUNTIME_COMMAND`，就不下载；否则 clone `deepseek-ai/deepseek-harness`（MIT）到仓库内 `.dsh/<version>/`（不放在平台数据根 `.runtime/` 下，避免随业务数据备份；GS-S1 把 `.dsh/` 加入 `.gitignore`），检出锁定提交、`pnpm install --frozen-lockfile`、`pnpm run build`、核验版本与提交，再把**绝对路径**写入 `.env` 的 `DSH_RUNTIME_HOME`（相对路径会按 `server/` 解析）。可用 `DSH_GIT_URL` 改用镜像地址。升级时新版本装到新目录，旧目录保留便于回退。安装后约 2 GB；`pnpm dev:doctor` 只检查不下载 |
| GS6 | 缺少 Node 或 Docker 时 | (a) 只打印安装方法并退出；(b) 询问后自动安装（LoopForge 自动安装 Docker） | **已确认（2026-12-07）：** (a)。两者都需要管理员权限，各平台安装方式不同，自动安装失败面大 |
| GS7 | 初始化码由谁生成 | (a) 服务启动时发现没有管理员就生成并打印到日志；(b) 独立命令生成，安装脚本调用 | **已确认（2026-12-07）：** (b)。新增 `pnpm --filter @dsh-work/server auth:setup-code`（发布包为 `node server/dist/modules/identity/setup-code.js`），每次运行作废旧码、生成新码并打印链接；平台已初始化（GS3）时拒绝。服务日志不出现初始化码 |
| GS8 | 管理员创建后 | — | **已确认（2026-12-07）：** 创建成功即签发正常的管理端会话，不再要求重新登录；向导到此结束，不保存额外的初始化进度 |

## 4. 现状

- `pnpm dev:setup` / `pnpm dev:doctor`（PR #255）：检查 Node、pnpm、Docker、磁盘；没有 `.env` 时按模板生成（数据库地址、Runtime Lock 目标、随机 Session Secret 与凭据主密钥），已有 `.env` 时只补两个密钥；启动开发 PostgreSQL，为空库执行迁移，在交互终端调用 `auth:bootstrap`，核对 DSH 版本，拉取执行镜像。
- `auth:bootstrap`：读取 `.env`、执行迁移、交互创建首位管理员；`LocalAuthService.bootstrap` 在事务中检查 `local_identity_bootstrap` 与 `local_user_credentials`，任一有记录即拒绝。
- 公开的 `/health/ready` 只返回状态；DSH 版本、提交与路径在管理端健康接口后面，没有管理员时无法查看。
- 没有默认模型路由时运行被拒绝，并提示管理员到“模型治理 → 模型路由”配置。
- 路由约束：所有接口在 `/api/{admin,workbench}/v1` 或 `/auth` 下，管理端接口必须登记权限归属（`route-registration.test.ts`）。生产 nginx 记录访问日志（含查询串）。

## 5. 方案

### 5.1 `install.sh` 与 `dev:setup`（GS-S1）

`install.sh`：

1. 检查 Node（22.19+ 或 24+）与 Docker（26+，守护进程在运行）；缺失或版本不符时打印安装方法并退出（GS6）。
2. `corepack enable` 并准备 `package.json` 指定的 pnpm 版本。
3. `pnpm install --frozen-lockfile`。
4. `pnpm dev:setup --no-admin`：生成或补全 `.env`、准备数据库、获取 DSH（GS5）、拉取执行镜像；不在终端创建管理员。
5. 后台启动服务（`pnpm dev:all`，单独的进程组，日志与进程号写入 `logs/dev/`，已被 `.gitignore` 忽略），等待 `/health/ready`。
6. 调用 `auth:setup-code`（GS7）：平台未初始化时打印初始化链接；已初始化时以退出码 3 结束，脚本只打印管理端地址。

`dev:setup` 的改动：

- 新增 `--no-admin`：没有管理员时只提示，不调用 `auth:bootstrap`。不带此参数时行为不变。
- DSH 检查改为“查找 → 核验 → 缺失时安装”（GS5），顺序在 `.env` 准备之后，安装结果写入 `.env`。显示进度，失败时说明如何改用镜像或手动指定。
- `pnpm dev:doctor` 同时检查 `.dsh/` 下的安装。

`install.sh` 可重复运行：已完成的步骤只做检查。

### 5.2 初始化入口与向导（GS-S2）

新增三个无需登录、凭初始化码访问的接口（均在 `/auth/setup` 下）。初始化码一律放在 POST 请求正文中，不进 URL 查询串，避免出现在 nginx 等访问日志里：

| 接口 | 作用 |
| --- | --- |
| `POST /auth/setup/verify` | 校验初始化码，返回是否可用；平台已初始化返回 409 |
| `POST /auth/setup/environment` | 返回运行环境五项（数据库、DSH 版本与提交、执行容器、磁盘余量、凭据主密钥是否配置） |
| `POST /auth/setup/admin` | 创建首位管理员（复用 `LocalAuthService.bootstrap`，同一事务内作废初始化码），成功后签发管理端会话 |

- 初始化码：三组四位、去掉易混字符的 Base32（约 60 位熵），数据库存 SHA-256 哈希与过期时间。初始化码只有一个，限流沿用登录的持久化限流器、用一个全局键（连续 10 次错误锁 15 分钟）；与登录一致，应用内不按来源地址限流（反向代理后所有请求同一来源）。
- 初始化链接：`http://<host>/setup#code=XXXX-XXXX-XXXX`。码在 URL 片段里，浏览器不发给服务器；前端读取后从地址栏清除。
- 数据：新增迁移建表 `local_setup_codes`（哈希、创建时间、过期时间、作废时间），只保留最新一条有效记录。
- 前端：管理端新增未登录可访问的 `/setup` 路由，进入两步向导；创建成功后显示备份提醒，进入 `/model-governance`。链接无效或已初始化时显示对应状态页。
- 同一切片内修改：[独立登录](../release/local-authentication.md) 的“没有公开 HTTP 初始化入口”规则与 `local-auth-service.ts` 中的对应注释；`model-route-errors.ts` 的报错改为指向“模型治理 → 模型路由 / Provider 与模型”。

### 5.3 文档（GS-S3）

- README 快速开始改为 `git clone` + `./install.sh` + 打开链接，并写明登录后先在“模型治理”配置模型；只维护中文版。
- [开发与测试](../development/development.md)：补 `install.sh`、`dev:setup --no-admin`、DSH 自动安装目录 `.dsh/` 与镜像变量。
- [DSH Runtime](../release/dsh-runtime-delivery.md)：本地开发改为默认由脚本安装，手工安装作为备用。
- 方案交付后按文档维护规则并入功能规则与上述文档，删除本方案。

## 6. 风险

| 风险 | 处理 |
| --- | --- |
| 初始化码泄露（终端历史、截图、访问日志） | 30 分钟有效、只能用一次；码只在 URL 片段和请求正文中，不进访问日志；创建管理员后入口永久关闭；重新运行 `auth:setup-code` 作废旧码 |
| 服务对外暴露时被抢先初始化 | 没有初始化码无法进入；初始化码只在服务器终端出现，不进日志与接口响应 |
| 管理员不知道要先配置模型 | 创建后直接进入“模型治理”页；未配置时员工运行被拒绝并提示管理员配置；README 写明 |
| 向导不做试运行，无法当场确认整条链路 | 运行环境一步已检查 DSH 与执行容器；配置模型后由管理员在管理助手或员工端发一条消息确认 |
| GitHub 访问慢或失败导致 DSH 下载失败 | 显示进度与超时提示；`DSH_GIT_URL` 改用镜像；`DSH_RUNTIME_HOME` 指向已有安装 |
| 已按现行文档手工装过 DSH 的开发者被重复下载 | 沿用现有查找规则，找到且核验通过就不下载 |
| DSH 构建需要较新 Node、占用约 2 GB | 安装前检查 Node 版本与磁盘余量 |
| 已有部署升级后出现初始化入口 | 已初始化时三个接口一律 409，`/setup` 显示已初始化 |

## 7. 分期

| 切片 | 内容 | 依赖 |
| --- | --- | --- |
| GS-S1 | `install.sh`；`dev:setup` 获取 DSH 与 `--no-admin`；`.dsh/` 加入 `.gitignore`；`dev:doctor` 检查 DSH 目录 | PR #255 |
| GS-S2 | 初始化码命令与表、`/auth/setup` 三个接口、管理端 `/setup` 两步向导；独立登录规则、相关注释与模型路由报错同步修改 | GS-S1（安装脚本调用初始化码命令） |
| GS-S3 | README 与相关文档 | GS-S2 |

## 8. 验证

| 层级 | 内容 |
| --- | --- |
| 单元 | 初始化码生成、哈希比对、过期与作废；DSH 查找与跳过下载的条件、写入绝对路径；`--no-admin` 不调用 `auth:bootstrap`；向导按钮可用条件 |
| PostgreSQL 集成 | 初始化码只能用一次；已初始化（有初始化记录或任一本地账号）时三个接口 409；并发两次创建只成功一次；创建管理员与作废初始化码在同一事务；创建后会话可访问管理端接口 |
| P0 冒烟 | 两步向导在测试夹具下走通并进入模型治理页；链接无效、已初始化、DSH 不可用各状态显示正确；初始化码不出现在请求 URL 中 |
| 手工验收 | 全新机器 clone 后运行 `./install.sh`，浏览器创建管理员，配置模型后在员工端发起一次真实对话；已有 `../deepseek-harness` 的机器不重复下载 |
