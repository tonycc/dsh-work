# 团队工作空间 E2E 验收目录

这里记录面向用户的关键旅程。测试代码在页面交互稳定、通过浏览器预演后再固化；本目录中的“通过”必须注明运行层级，不能把 P0 冒烟当成真实 DSH、真实登录或生产权限验收。

## 环境与证据层级

| 层级 | 环境 | 能证明什么 | 不能证明什么 |
| --- | --- |
| P0 | 测试专用冒烟服务（测试身份、内存合成数据）、Playwright Chromium | 页面启动、路由、核心展示与基本交互 | PostgreSQL 持久化、真实 DSH、真实登录、多账号授权 |
| P1 | 专用可丢弃 PostgreSQL、受控测试身份与 Runtime/Worker | 团队空间读写、版本、失败和权限契约 | 生产身份、企业连接器和生产容量 |
| P2 | 真实 DSH Run/Attempt、Runtime Adapter、真实账号与多账号 | 真实执行、收权和目标环境验收 | 未实际执行的环境或未覆盖的角色 |

## 写法

- 条目标题行写 `### <ID> <名称>`，紧接优先级、角色、运行层级、前置数据、spec 字段（`pnpm verify` 检查分册登记、ID 唯一、字段齐全与 spec 文件存在；尚未编写的 spec 标“待建”）。
- 验收标准用业务语言，不预设尚未成型的 DOM 选择器。
- 每次实施的运行结果写进 PR/发布说明或仓库外受控证据，不写进旅程条目；[验证记录](catalog/verification-log.md)仅说明留证约定，不堆积长文。

## 分册

| 分册 | 范围 |
| --- | --- |
| [个人工作台](catalog/workbench.md) | 对话、成果、结果核验、Skill 广场与 AI 同事目录、列表页统一页头、跨轮成果延续、推荐 AI 同事。 |
| [项目空间](catalog/project-space.md) | 团队空间导航与共享讨论、项目空间 S0–S4、Agent 维护项目任务（S6）。 |
| [员工端双模式（S5）](catalog/collab-mode.md) | A 工作模式与 B 协作模式：模式切换、协作壳层、对话列表、单聊、群聊、群组任务详情、群组与成员选择、@ 同事提醒、从 Skill 广场选用 Skill。 |
| [Agent](catalog/agents.md) | Agent 定义与能力、详情与发布、岗位权限、轻量自动任务、经验迭代与主动记忆。 |
| [管理端与平台](catalog/admin-platform.md) | 冒烟环境、登录与身份、管理端、内置工具与操作计划、MCP、持久化等待与审批、平台内置 Skill、错误记录与使用情况、错误记录定位优化、平台配置。 |
| [Skill 创建专家与可见范围](catalog/skill-creator.md) | Skill 可见范围、员工经 Skill 创建专家生成草稿并提交、管理员审核发布、Skill 广场“创建 Skill”入口、专家草稿预置。 |
| [站内通知](catalog/notifications.md) | 与本人相关事件的通知记录、读取时权限解析、未读、已读与静音；员工端通知入口与面板。 |
| [组织架构](catalog/organization.md) | 管理端部门树维护、成员与主部门、新建账号选择部门（ORG-S1）；按部门授予角色与角色来源（ORG-S2）。 |
| [企业知识库](catalog/knowledge.md) | 员工端“知识库”：按部门可见、三级操作权限、新建与授权调整、文档管理、对话中添加知识库、服务不可用（WK-S2）；管理端连接配置、全部知识库与跨部门授权、验证页提示（WK-S3）；真实 WeKnora 验收（WK-S4）。 |
| [钉钉接入](catalog/dingtalk.md) | 钉钉内登录即绑定与免登、`dingtalk` 会话、管理员代绑与解绑、钉钉集成页（含页面配置钉钉应用）与离职检查、个人设置 › 钉钉、钉钉容器内协作模式（DT-S1）；真实钉钉验收。 |
| [管理端模块权限](catalog/admin-permissions.md) | 管理端按模块授权：菜单与落地页、无权访问、只读提示（P0）；按模块新建角色、钉钉模块管理员在集成页内处理绑定与员工与权限、钉钉模块的防提权规则（P1）；平台配置的查看与保存权限。 |
| [产品对比测评](catalog/product-evaluation.md) | dsh-work 与 DeepSeek Harness 应用（`dsh web`）的效果对比：办公场景（A 类）与治理、安全行为（C 类）；方法见[产品对比测评方案](../docs/design/product-comparison-evaluation-plan.md)。 |
| [验证记录](catalog/verification-log.md) | 留证约定（非验收标准）；不在工作树堆积某次跑测长文。 |
