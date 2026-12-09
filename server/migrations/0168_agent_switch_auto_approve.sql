-- 开启即批准（RO6，2026-12-08 修订）补齐旧数据：能力开关任何编辑人都能批准，开启即批准。
-- 0158 之后、开启即批准上线之前开启的开关（以及 0158 之后新增的开关）一直挂着“待批准”；
-- 本迁移把所有 Agent 当前版本与工作草稿中已开启的能力开关记为已批准。
-- Skill 与 MCP 受编辑人自身权限约束，迁移没有编辑人，不处理；平台预置的 Skill 创建专家按设计仍由平台管理员批准。

with versions as (
  select av.tenant_id, av.agent_id, av.agent_spec
    from agent_versions av
    join agents a on a.tenant_id = av.tenant_id and a.id = av.agent_id
   where (av.id = a.active_version_id or av.id = a.draft_version_id)
     and a.id <> 'agent-skill-creator'
),
declared as (
  select distinct v.tenant_id, v.agent_id, 'switch:' || flag.key as capability_key
    from versions v
    cross join lateral jsonb_each(coalesce(v.agent_spec -> 'capabilities', '{}'::jsonb)) as flag(key, value)
   where flag.key in ('webSearch', 'projectTasks', 'agentRecommendation', 'skillCreation', 'webFetch', 'planning', 'subagents', 'askUser')
     and flag.value = 'true'::jsonb
),
inserted as (
  insert into agent_capability_approvals (tenant_id, agent_id, capability_key, approved_by)
  select tenant_id, agent_id, capability_key, null from declared
  on conflict do nothing
  returning tenant_id, agent_id
)
update agents a
   set access_revision = a.access_revision + 1
  from (select distinct tenant_id, agent_id from inserted) changed
 where a.tenant_id = changed.tenant_id and a.id = changed.agent_id;
