# 项目工作规范

能机械判定的约定由 `pnpm verify`、`pnpm lint`、`pnpm typecheck` 和测试拦截（DSH 唯一执行链、前后端依赖边界、宿主判定位置、导航入口、Playwright 等待方式、验收目录格式等），失败信息会说明怎么改。这里只写检查判断不了的事。

按任务影响选择文档：涉及服务职责或 Agent 执行链路时读[架构总览](docs/development/overview.md)，涉及模块接口时读[内部端口与契约](docs/development/internal-ports.md)，选择本地运行或验证命令时读[开发与测试](docs/development/development.md)。

新增或调整 Agent 定义、能力依赖、发布与执行行为时，遵守[Agent 设计规范](docs/development/agent-design-standard.md)，按[通用 Agent 全生命周期模板](docs/development/agent-lifecycle-template.md)记录；未完成事项见[架构总览第 10 节](docs/development/overview.md#10-当前边界与独立开发)，不得把目标设计当作已支持能力。MCP、持久化等待、记忆、委派和无 Session 入口仅在模板触发条件成立后启动。

## 功能规则

修改项目空间、个人内容、管理助手、Skill 安装与 Python 执行、定时任务时，遵守[功能规则](docs/development/feature-rules.md)，规则变化时同步更新该文档。跨空间输入、执行前复核和试运行证据隔离等安全约束适用于个人与团队空间，任何产品范围约定都不能豁免。

## 界面设计

避免不必要的副标签和说明文字，让布局本身说明问题。

## Agent 执行统一使用 DSH

- Agent 对话、工具调用循环和多步推理只在 DSH 的单次 Attempt 内进行；平台负责身份、权限、业务状态、持久化、调度和受控工具。业务重试、恢复和工具事务不要演变成另一套模型执行循环。
- DSH 能力不足时完善现有适配链路或 DSH，不另建执行引擎；DSH 不可用时明确报告不可用，不降级为直接调用模型。测试替身不得成为生产备用执行引擎。

## 浏览器 E2E

- 关键用户旅程、跨页面交互、身份权限或高风险回归：实现前先在 `e2e/catalog/` 对应分册写旅程，页面成型后用浏览器预演，再固化 Playwright（优先 `getByRole`、`getByLabel` 等用户可感知定位），跑相关 spec；公共导航、认证或共享 fixture 变化时跑全部 `pnpm test:e2e`。纯文案、局部样式或已有单测足以覆盖的修改不强制新增 E2E。
- 证据分层不互相替代：P0 冒烟（内存数据）不证明 PostgreSQL、真实 DSH、真实登录或生产权限；P1 只连专用可丢弃 PostgreSQL；真实 DSH、钉钉容器和多账号收权要 P2 留证。运行结果写进 PR 或发布说明，不写进旅程条目。
- 不为测试引入生产旁路或隐藏开关；耗时或依赖外部系统的套件单独标记为受控环境任务，不降低断言、静默重试或绕过认证。
