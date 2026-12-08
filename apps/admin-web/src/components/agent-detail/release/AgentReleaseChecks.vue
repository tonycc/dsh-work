<script setup lang="ts">
import { computed, ref } from 'vue'

import type { AgentReleaseCheck } from '@/types/domain'

/** 验证前检查：逐项显示是否通过，以及不阻断验证的提示（MCP、企业知识）。 */
const props = defineProps<{
  version: string
  checks: AgentReleaseCheck[]
  usesMcp: boolean
  knowledgeEnabled: boolean
}>()

const passed = computed(() => props.checks.filter(check => check.passed).length)
/** 全部通过且没有提示时默认收起，只显示一行结果；有未通过或提示时展开。 */
const allClear = computed(() => props.checks.length > 0 && passed.value === props.checks.length && !props.checks.some(check => check.warning))
const expanded = ref(false)
</script>

<template>
  <section class="content-panel validation-card" aria-label="验证前检查">
    <div class="card-head">
      <div class="card-head__title"><h3>验证前检查</h3><span :class="{ 'checks-clear': allClear }">{{ allClear ? `✓ ${checks.length} 项全部通过` : `${passed}/${checks.length} 项通过` }}</span></div>
      <el-button v-if="allClear" link type="primary" :aria-expanded="expanded" data-action="toggle-release-checks" @click="expanded = !expanded">{{ expanded ? '收起' : '查看' }}</el-button>
    </div>
    <ul v-if="!allClear || expanded" class="check-list">
      <li v-for="check in checks" :key="check.id" :class="check.passed ? 'check-list__item--passed' : 'check-list__item--failed'">
        <span class="check-list__mark" aria-hidden="true">{{ check.passed ? '✓' : '✕' }}</span>
        <strong>{{ check.label }}</strong>
        <span class="check-list__detail">{{ check.detail }}</span>
        <span v-if="check.warning" class="check-list__warning" data-testid="release-check-warning">{{ check.warning }}</span>
      </li>
    </ul>
    <el-alert v-if="usesMcp" class="section-alert" type="info" :closable="false" show-icon title="验证运行不调用 MCP 连接器" description="MCP 的上游权限由连接器凭据决定；发布时会复核连接范围，正式运行才会调用。" />
    <el-alert
      v-if="knowledgeEnabled"
      class="section-alert"
      type="info"
      :closable="false"
      show-icon
      title="验证不覆盖企业知识"
      description="验证运行不检索企业知识库。员工在对话中添加知识库后，回答会引用知识库内容，这部分效果需要在员工端实际对话中确认。"
    />
  </section>
</template>

<style scoped src="./release-card.css"></style>
<style scoped>
.checks-clear { color: var(--color-success-strong); }
.check-list { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.check-list li { display: grid; grid-template-columns: 20px minmax(90px, auto) minmax(0, 1fr); align-items: baseline; gap: 8px; padding: 7px 10px; border-radius: var(--radius-button); background: var(--color-bg-subtle); font-size: var(--font-size-caption); }
.check-list__detail { color: var(--color-text-secondary); overflow-wrap: anywhere; }
.check-list__warning { grid-column: 3; color: var(--color-warning-strong); overflow-wrap: anywhere; }
.check-list__item--passed .check-list__mark { color: var(--color-success); }
.check-list__item--failed .check-list__mark { color: var(--color-danger); }
@media (max-width: 700px) {
  .check-list li { grid-template-columns: 20px minmax(0, 1fr); }
  .check-list__detail, .check-list__warning { grid-column: 2; }
}
</style>
