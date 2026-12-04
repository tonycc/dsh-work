-- Agent 配置重构第 1 项收尾（PR8）：版本定义只存 agent_spec，删除与之重复的扁平列。
-- 0152 回填并要求 agent_spec 必填，0153 按扁平列对齐，PR6/PR7 起服务端只读写 agent_spec，
-- 本次同时把其余读取方（工作台、授权、推荐、发布同步、平台配置统计等）改为读 agent_spec。
-- mcp_scope 是平台字段，仍为版本列；agents 表上的 name/description/welcome_message 是展示副本，保留。
-- 删除列不改写行，已发布版本保护触发器不受影响。

alter table agent_versions
  drop column name,
  drop column description,
  drop column welcome_message,
  drop column example_prompts,
  drop column system_prompt,
  drop column max_output_bytes,
  drop column max_tool_calls,
  drop column timeout_seconds,
  drop column skill_refs,
  drop column web_search_enabled,
  drop column project_tasks_enabled,
  drop column agent_recommendation_enabled,
  drop column skill_creation_enabled,
  drop column web_fetch_enabled;
