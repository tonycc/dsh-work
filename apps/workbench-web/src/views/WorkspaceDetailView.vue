<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowRight, Close } from '@element-plus/icons-vue'

import { useContentStore } from '@/stores/content'
import { workbenchApi } from '@/api/client'
import type {
  ProjectTask,
  TeamMemberRole,
  Workspace,
  WorkspaceFile,
} from '@/types/domain'
import ProjectBriefCard from '@/components/ProjectBriefCard.vue'
import ProjectTaskPanel from '@/components/ProjectTaskPanel.vue'
import ProjectTaskEditorDialog from '@/components/ProjectTaskEditorDialog.vue'
import WorkspaceFilesTab from '@/components/WorkspaceFilesTab.vue'
import WorkspaceArtifactsTab from '@/components/WorkspaceArtifactsTab.vue'
import WorkspaceAgentMemberDialog from '@/components/WorkspaceAgentMemberDialog.vue'
import WorkspaceMemberDialog from '@/components/WorkspaceMemberDialog.vue'
import AddGroupMembersDialog from '@/components/AddGroupMembersDialog.vue'
import WorkspaceSettingsDialog from '@/components/WorkspaceSettingsDialog.vue'
import WorkspaceUsageDialog from '@/components/WorkspaceUsageDialog.vue'
import WorkspaceInfoPanel from '@/components/WorkspaceInfoPanel.vue'
import { notifyActionFailure } from '@/utils/feedback'
import { useProjectSpace } from '@/composables/useProjectSpace'
import { useWorkspaceActivity } from '@/composables/useWorkspaceActivity'
import { useWorkspaceUsage } from '@/composables/useWorkspaceUsage'
import { spaceRoutes, spaceView } from '@/composables/space-routes'
import { PROJECT_PLANNER_AGENT_ID } from '@/utils/project-planner'

type WorkspaceTab = 'tasks' | 'conversation' | 'files' | 'artifacts'
const WORKSPACE_TABS: WorkspaceTab[] = ['tasks', 'conversation', 'files', 'artifacts']
/** 只有项目空间才有的页签；个人空间深链到这些页签时退回默认页签。 */
const TEAM_ONLY_TABS: WorkspaceTab[] = ['tasks']

/**
 * 当前操作人角色可由路由宿主注入（测试与后续服务端返回角色字段时使用）；
 * 缺省时使用服务端名册返回的身份。
 */
const props = withDefaults(
  defineProps<{
    currentUserRole?: TeamMemberRole | null
    /** 信息栏是否展开（宿主的“群信息”按钮控制）。 */
    infoOpen?: boolean
    /** 群组头部“＋”每次加一，打开“添加成员”（与新建群组同一个成员选择器）。 */
    addMembersRequest?: number
    /** 标题行“新建任务”每次加一，在当前页签打开新建任务弹窗。 */
    createTaskRequest?: number
  }>(),
  { currentUserRole: undefined, infoOpen: false, addMembersRequest: 0, createTaskRequest: 0 },
)
const emit = defineEmits<{
  'update:infoOpen': [value: boolean]
  /** 文件页签“引用到对话”交给宿主的群聊输入区。 */
  'use-file': [file: WorkspaceFile]
}>()

const route = useRoute()
const router = useRouter()
const contentStore = useContentStore()
const panelCollapsed = ref(!props.infoOpen)
/** 右栏只在宽屏显示（≤1180px 时改为信息抽屉）：任务信息卡片据此决定传送到右栏还是就地显示。 */
const wideQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(min-width: 1181px)')
  : null
const wideLayout = ref(wideQuery?.matches ?? true)
function onWideChange(event: MediaQueryListEvent) {
  wideLayout.value = event.matches
}
wideQuery?.addEventListener?.('change', onWideChange)
onBeforeUnmount(() => wideQuery?.removeEventListener?.('change', onWideChange))
const mobileInfoOpen = ref(false)
const memberDialogOpen = ref(false)
const agentDialogOpen = ref(false)
const addMembersDialogOpen = ref(false)
const settingsDialogOpen = ref(false)

/** 群组默认进入“对话”页签（D30）；`?tab=` 深链由下方 watch 按空间类型校正。 */
const requestedTab = fromQueryTab(route.query.tab)
const activeTab = ref<WorkspaceTab>(
  WORKSPACE_TABS.includes(requestedTab as WorkspaceTab) && !TEAM_ONLY_TABS.includes(requestedTab as WorkspaceTab)
    ? (requestedTab as WorkspaceTab)
    : 'conversation',
)
/** 项目任务数（页签计数），由任务面板加载后回传。 */
const projectTaskCount = ref(0)
/** 空间内对话视图：子路由 …/conversations/:target 命中时，对话页签正文切换为内嵌线程（router-view）。 */
const isConversationThreadRoute = computed(() => spaceView(route) === 'conversation')
/** 项目任务详情（含其任务线程子路由）：始终停留在“任务”页签。 */
const taskDetailId = computed(() =>
  spaceView(route) === 'task' || spaceView(route) === 'task-thread' ? String(route.params.taskId ?? '') : null)
/**
 * 任务信息卡片的传送目标：任务详情且右栏可见时为右栏里的占位元素。用元素本身而不是选择器：
 * 右栏与卡片在同一次更新里出现时，选择器还找不到目标（Teleport 报错且卡片留在主区）；
 * 占位元素挂载后 ref 才有值，卡片在下一次更新移过去。
 */
const taskInfoAnchor = ref<HTMLElement | null>(null)
const taskInfoTarget = computed(() =>
  taskDetailId.value && !panelCollapsed.value && wideLayout.value && taskInfoAnchor.value ? taskInfoAnchor.value : null)

/**
 * 任务详情（D37）：右栏默认打开并显示“任务信息”，任务对话与任务信息并列；右栏顶部可切到
 * “群信息”。宿主的“群信息”按钮（infoOpen）对应切到群信息，关闭时回到任务信息。
 */
const collabTaskDetail = computed(() => Boolean(taskDetailId.value))
const asideView = ref<'task' | 'space'>(props.infoOpen ? 'space' : 'task')
// 窄屏变宽时同样按进入任务详情处理：窄屏期间右栏不显示，变宽后应回到“任务信息并列”的默认。
watch([collabTaskDetail, wideLayout], ([inDetail, wide]) => {
  if (!wide) return
  if (inDetail) {
    asideView.value = props.infoOpen ? 'space' : 'task'
    panelCollapsed.value = false
  } else {
    panelCollapsed.value = !props.infoOpen
  }
}, { immediate: true })

function openTaskInfo() {
  asideView.value = 'task'
  panelCollapsed.value = false
}

const workspaceId = computed(() => String(route.params.id ?? ''))
const {
  workspace,
  isPersonal,
  isTeam,
  isArchived,
  agentMembers,
  workspaceMembers,
  currentUserRole,
  isOwner,
  startableMentionOptions,
  colleagueOptions,
  workspaceFiles: activityFiles,
  workspaceArtifacts,
  canWriteTeamContent,
  canUploadFileVersions,
  canReferenceFileVersion,
  canEditBrief,
  canViewUsage,
  loadAgentMembers,
  loadWorkspaceMembers,
  refreshTeamMembers,
  resetMembers,
} = useProjectSpace({ workspaceId, roleOverride: () => props.currentUserRole })
const {
  activitySummaryItems,
  activityLoading,
  activityError,
  activityUnread,
  activityMuted,
  notificationError,
  activityDrawerOpen,
  activityDrawerItems,
  activityDrawerRows,
  activityDrawerCursor,
  activityDrawerLoading,
  activityDrawerLoadingMore,
  activityDrawerError,
  loadActivitySummary,
  loadNotificationState,
  retryActivity,
  markActivityRead,
  toggleActivityMute,
  openActivityDrawer,
  loadActivityPage,
  loadMoreActivity,
  reset: resetActivity,
} = useWorkspaceActivity({ workspace, isTeam, files: activityFiles })
const {
  usageSummary,
  usageLoading,
  usageError,
  usageDialogOpen,
  retryUsage,
  openUsageDialog,
} = useWorkspaceUsage({ workspace, workspaceId, canViewUsage })
const defaultTab: WorkspaceTab = 'conversation'

/** 查询参数把“对话”页签写作 chat（12.5），其余页签同名。 */
function fromQueryTab(raw: unknown): string {
  const value = String(raw ?? '')
  return value === 'chat' ? 'conversation' : value
}
const workspaceTabs = computed(() => [
  ...(isTeam.value ? [{
    id: 'tasks' as const,
    label: '任务',
    count: projectTaskCount.value,
  }] : []),
  {
    id: 'conversation' as const,
    label: '对话',
    count: workspace.value?.sessionCount ?? 0,
  },
  {
    id: 'files' as const,
    label: isPersonal.value ? '文件' : '共享文件',
    count: workspace.value?.files.length ?? 0,
  },
  {
    id: 'artifacts' as const,
    label: '成果',
    count: workspaceArtifacts.value.length,
  },
])

function useWorkspaceFile(file: WorkspaceFile) {
  // 评审低1：团队文件引用资格由服务端显式判定，缺省/否决一律不放行。
  if (isTeam.value && file.canReference !== true) return
  emit('use-file', file)
}

watch(
  () => [fromQueryTab(route.query.tab), isTeam.value, isConversationThreadRoute.value, taskDetailId.value] as const,
  ([tab, , isThread]) => {
    // 项目任务线程以子路由打开（openThread 只写路径，不带 ?tab=），必须切到对话页签；
    // 线程内再次导航（如发送后续消息）也要保持，不能被默认页签覆盖。
    if (isThread) {
      activeTab.value = 'conversation'
      return
    }
    if (taskDetailId.value) {
      activeTab.value = 'tasks'
      return
    }
    const value = tab === undefined || tab === null || tab === '' ? defaultTab : String(tab)
    // 个人空间没有任务页签；已下线的档案页签（?tab=archive，方案 14.5）同样退回默认页签。
    if (value === 'archive' || (TEAM_ONLY_TABS.includes(value as WorkspaceTab) && !isTeam.value)) {
      activeTab.value = defaultTab
      return
    }
    if (WORKSPACE_TABS.includes(value as WorkspaceTab)) activeTab.value = value as WorkspaceTab
  },
  { immediate: true },
)

/**
 * 恢复空间（design §2.7，仅创建人）：恢复不重新添加已移除成员、不扩大授权，
 * 仅把空间置回 active，写入口随后按当前权限重新出现。确认前置，失败沿用
 * 结构化反馈（design §3 错误映射）。
 */
async function restoreWorkspace() {
  const current = workspace.value
  if (!current || !isOwner.value) return
  try {
    await ElMessageBox.confirm(
      `恢复后写入口按当前权限重新出现；不会重新添加已移除成员，也不扩大授权。“${current.name}”将恢复为活动空间。`,
      '恢复空间？',
      { confirmButtonText: '恢复空间', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return
  }
  try {
    await workbenchApi.restoreWorkspace(current.id)
    await contentStore.refresh()
    ElMessage.success('已恢复该空间')
  } catch (error) {
    notifyActionFailure('恢复空间', `工作空间“${current.name}”`, error, '稍后重试；若仍失败，请联系管理员。')
  }
}

/**
 * 空间设置保存（3-T3 依赖的 `PATCH /workspaces/:id`）：把服务端返回的空间摘要
 * 同步进列表，避免重新拉取整页。名称/说明的写入由设置弹窗直接调用接口。
 */
function onWorkspaceSettingsSaved(updated: Workspace) {
  const index = contentStore.workspaces.findIndex((item) => item.id === updated.id)
  if (index >= 0) contentStore.workspaces.splice(index, 1, updated)
  else contentStore.workspaces.push(updated)
}

/** 归档/恢复后刷新服务端状态（含 archivedAt 与当前创建人）。 */
function onWorkspaceStatusChanged() {
  void contentStore.refresh()
}

/**
 * 任务或档案写入被拒绝：页面不实时推送空间状态，可能是空间已在别处归档或本人角色已变化。
 * 刷新空间与成员名册，只读态与写入口随服务端状态收敛（人工验收 7.2）。
 */
/** 标题行“新建任务”在任何页签下都可用；保存后刷新任务列表，“保存并立即执行”时打开该任务。 */
const taskEditor = ref<InstanceType<typeof ProjectTaskEditorDialog> | null>(null)
const taskPanel = ref<InstanceType<typeof ProjectTaskPanel> | null>(null)
watch(() => props.createTaskRequest, (request, previous) => {
  if (request > (previous ?? 0) && canWriteTeamContent.value) taskEditor.value?.openCreate()
})
function onHeaderTaskSaved(created: ProjectTask | null, startNow: boolean) {
  if (created && startNow && workspace.value) {
    void router.push(spaceRoutes.task(workspace.value.id, created.id))
    return
  }
  void taskPanel.value?.reload()
}

function onProjectContentStale() {
  void contentStore.refresh()
  void loadWorkspaceMembers()
}

onMounted(() => {
  // 与壳层冷启动的 load() 合并为一轮请求；已初始化时照常重新拉取，保证进入空间看到最新状态。
  void contentStore.sync()
})

/**
 * 空间详情依赖 Store 里的空间对象：解析结果可能是团队或个人。团队分支在
 * 对象就绪后再加载 Agent 成员；个人空间分支不产生任何新请求（AC-23）。
 */
/** 上一次真正加载过的空间 id：同 id 的对象替换不重复请求（规格评审 F1）。 */
let loadedWorkspaceId: string | null = null

watch(workspace, (value) => {
  const nextId = value?.id ?? ''
  // `onMounted` 的 `contentStore.refresh()` 会用新对象替换 store 数组，`workspace`
  // computed 因此再次触发。同一个 id 只是同一空间的新对象，重复加载没有意义（评审
  // F1 实测摘要与提醒状态各发 2 次请求）；只有真正的空间切换才重置状态并加载。
  // 与 3-T3 列表筛选的「同参去重」同一思路。
  if (nextId && nextId === loadedWorkspaceId) return
  loadedWorkspaceId = nextId || null
  // 先作废在途请求，再清空本地状态：否则旧响应会在清空之后落回来（评审 P1-2）。
  resetActivity()
  // 用量状态由 useWorkspaceUsage 在空间或角色门禁变化时自行作废与重载。
  // 名册/Agent 成员同样作废（评审 M7）：旧空间的迟到响应不得覆盖新空间状态。
  resetMembers()
  memberDialogOpen.value = false
  agentDialogOpen.value = false
  settingsDialogOpen.value = false
  if (value?.type === 'team') {
    void loadAgentMembers(value.id)
    void loadWorkspaceMembers(value.id)
    // 团队动态与通知只在团队分支加载；个人空间零请求（AC-23）。
    void loadActivitySummary(value.id)
    void loadNotificationState(value.id)
  }
}, { immediate: true })

// 信息栏由宿主的“群信息”按钮控制；宽屏为右栏，窄屏为抽屉。收起后回传给宿主。
watch(() => props.infoOpen, (open) => {
  if (!wideLayout.value) {
    mobileInfoOpen.value = open
    return
  }
  // 任务详情里右栏常开：群信息按钮只在“任务信息 / 群信息”之间切换（D37）。
  if (collabTaskDetail.value) {
    asideView.value = open ? 'space' : 'task'
    if (open) panelCollapsed.value = false
    return
  }
  panelCollapsed.value = !open
})
const collabInfoShown = computed(() => wideLayout.value
  ? !panelCollapsed.value && (!collabTaskDetail.value || asideView.value === 'space')
  : mobileInfoOpen.value)
watch(collabInfoShown, (open) => {
  if (open !== props.infoOpen) emit('update:infoOpen', open)
})
watch(() => props.addMembersRequest, (request, previous) => {
  if (request > (previous ?? 0)) addMembersDialogOpen.value = true
})
/** 头部插槽：成员、页签与计数来自本组件同一份状态。 */
/** 内置规划助手成员（方案 14.4）：可发起执行时头部显示“拆解项目”。 */
const plannerMember = computed(() => agentMembers.value.find(member =>
  member.agentId === PROJECT_PLANNER_AGENT_ID && member.status === 'available'
  && member.allowedActions.includes('start_conversation')))
const headerScope = computed(() => ({
  workspace: workspace.value,
  // 页签顺序为“对话 / 任务 / 文件 / 成果”（D30），对话在前。
  tabs: [...workspaceTabs.value]
    .sort((a, b) => Number(b.id === 'conversation') - Number(a.id === 'conversation'))
    .map(tab => ({ id: tab.id === 'conversation' ? 'chat' : tab.id, label: tab.id === 'files' ? '文件' : tab.label, count: tab.count })),
  activeTab: activeTab.value === 'conversation' ? 'chat' : activeTab.value,
  canManageMembers: canWriteTeamContent.value,
  canCreateTask: canWriteTeamContent.value,
  plannerName: canWriteTeamContent.value ? plannerMember.value?.name ?? null : null,
}))
/** 对话插槽：群聊输入区的写权限与可 @ 的 Agent。 */
const chatScope = computed(() => ({
  workspace: workspace.value,
  canWrite: canWriteTeamContent.value,
  archived: isArchived.value,
  roleKnown: currentUserRole.value !== null,
  mentionOptions: startableMentionOptions.value,
  colleagueOptions: canWriteTeamContent.value ? colleagueOptions.value : [],
  hasAgentMembers: agentMembers.value.length > 0,
  plannerMemberId: plannerMember.value?.id ?? null,
}))
</script>

<template>
  <div v-if="contentStore.loading && !workspace" class="workspace-context-state">
    <el-skeleton :rows="8" animated />
  </div>

  <el-result
    v-else-if="!workspace"
    icon="warning"
    title="工作空间不存在或你没有访问权限"
      >
    <template #extra>
      <el-button type="primary" @click="router.push('/c/groups')">返回群组</el-button>
    </template>
  </el-result>

  <div
    v-else
    class="workspace-context-page"
    :class="{ 'workspace-context-page--collapsed': panelCollapsed }"
  >
    <main class="workspace-context-page__main">
      <slot name="header" v-bind="headerScope" />
      <el-alert
        v-if="isArchived"
        data-testid="workspace-archived-alert"
        class="workspace-context-page__archive"
        type="warning"
        :closable="false"
        show-icon
      >
        <template #title>
          <span class="workspace-context-page__archive-text">该空间已归档，仅保留有权限的只读查看与下载</span>
          <el-button
            v-if="isOwner"
            data-testid="workspace-restore"
            type="primary"
            plain
            size="small"
            @click="restoreWorkspace"
          >
            恢复空间
          </el-button>
        </template>
      </el-alert>

      <div class="workspace-context-page__content">
        <ProjectTaskPanel
          v-if="isTeam && activeTab === 'tasks'"
          ref="taskPanel"
          :workspace-id="workspace.id"
          :workspace-name="workspace.name"
          :can-write="canWriteTeamContent"
          :members="workspaceMembers"
          :agent-members="agentMembers"
          :files="workspace.files"
          :detail-task-id="taskDetailId"
          :task-info-target="taskInfoTarget"
          :can-open-info="wideLayout"
          @open-info="openTaskInfo"
          @count="projectTaskCount = $event"
          @stale="onProjectContentStale"
        />

        <section
          v-show="activeTab === 'conversation'"
          id="workspace-panel-conversation"
          class="workspace-conversation-pane"
          role="tabpanel"
          aria-labelledby="workspace-tab-conversation"
        >
          <div class="workspace-conversation-pane__body">
            <RouterView v-if="isConversationThreadRoute" />
            <slot v-else name="chat" v-bind="chatScope" />
          </div>
        </section>

        <section
          v-if="activeTab === 'files'"
          id="workspace-panel-files"
          class="workspace-tab-pane"
          role="tabpanel"
          aria-labelledby="workspace-tab-files"
        >
          <WorkspaceFilesTab
            :workspace="workspace"
            :is-team="isTeam"
            :is-personal="isPersonal"
            :is-archived="isArchived"
            :can-upload-file-versions="canUploadFileVersions"
            :can-reference-file-version="canReferenceFileVersion"
            @use-file="useWorkspaceFile"
          />
        </section>

        <section
          v-if="activeTab === 'artifacts'"
          id="workspace-panel-artifacts"
          class="workspace-tab-pane"
          role="tabpanel"
          aria-labelledby="workspace-tab-artifacts"
        >
          <WorkspaceArtifactsTab :artifacts="workspaceArtifacts" />
        </section>
      </div>
    </main>

    <aside v-if="!panelCollapsed" class="workspace-context-page__aside">
      <!-- 任务详情（D37）：右栏在“任务信息 / 群信息”之间切换；任务信息的占位元素常驻，切到群信息时只隐藏。 -->
      <div v-if="collabTaskDetail" class="workspace-aside-switch">
        <div class="workspace-aside-switch__tabs" role="tablist" aria-label="信息栏内容">
          <button
            type="button"
            role="tab"
            data-testid="aside-tab-task"
            :aria-selected="asideView === 'task'"
            :class="{ 'is-active': asideView === 'task' }"
            @click="asideView = 'task'"
          >
            任务信息
          </button>
          <button
            type="button"
            role="tab"
            data-testid="aside-tab-space"
            :aria-selected="asideView === 'space'"
            :class="{ 'is-active': asideView === 'space' }"
            @click="asideView = 'space'"
          >
            群信息
          </button>
        </div>
        <button class="workspace-aside-switch__collapse" type="button" aria-label="收起信息栏" @click="panelCollapsed = true">
          <el-icon><ArrowRight /></el-icon>
        </button>
      </div>
      <div
        v-if="collabTaskDetail"
        v-show="asideView === 'task'"
        ref="taskInfoAnchor"
        class="workspace-context-page__task-pane"
        data-testid="task-info-pane"
      ></div>
      <WorkspaceInfoPanel
        v-if="!collabTaskDetail || asideView === 'space'"
        class="workspace-context-page__info"
        :workspace="workspace"
        :current-user-role="currentUserRole"
        :agent-members="agentMembers"
        :activity-items="activitySummaryItems"
        :activity-loading="activityLoading"
        :activity-error="activityError"
        :notification-error="notificationError"
        :unread-count="activityUnread"
        :muted="activityMuted"
        :can-view-usage="canViewUsage"
        :usage-summary="usageSummary"
        :usage-loading="usageLoading"
        :usage-error="usageError"
        title="群信息"
        :headerless="collabTaskDetail"
        collapsible
        @collapse="panelCollapsed = true"
        @manage-members="memberDialogOpen = true"
        @manage-agents="agentDialogOpen = true"
        @open-settings="settingsDialogOpen = true"
        @view-all-activity="openActivityDrawer"
        @mark-activity-read="markActivityRead"
        @toggle-activity-mute="toggleActivityMute"
        @retry-activity="retryActivity"
        @view-usage-detail="openUsageDialog"
        @retry-usage="retryUsage"
      >
        <template v-if="isTeam" #lead>
          <ProjectBriefCard
            :workspace-id="workspace.id"
            :workspace-name="workspace.name"
            :can-edit="canEditBrief"
          />
        </template>
      </WorkspaceInfoPanel>
    </aside>

    <el-drawer
      v-model="mobileInfoOpen"
      class="workspace-context-drawer"
      direction="rtl"
      size="min(360px, 100vw)"
      :with-header="false"
    >
      <!-- 仅在抽屉打开时挂载：桌面端不会打开它，避免与右栏 aside 同时挂载产生重复请求与 DOM id。 -->
      <template v-if="mobileInfoOpen">
        <WorkspaceInfoPanel
          class="workspace-context-page__info"
          :workspace="workspace"
          :current-user-role="currentUserRole"
          :agent-members="agentMembers"
          :activity-items="activitySummaryItems"
          :activity-loading="activityLoading"
          :activity-error="activityError"
          :notification-error="notificationError"
          :unread-count="activityUnread"
          :muted="activityMuted"
          :can-view-usage="canViewUsage"
          :usage-summary="usageSummary"
          :usage-loading="usageLoading"
          :usage-error="usageError"
          @manage-members="memberDialogOpen = true"
          @manage-agents="agentDialogOpen = true"
          @open-settings="settingsDialogOpen = true"
          @view-all-activity="openActivityDrawer"
          @mark-activity-read="markActivityRead"
          @toggle-activity-mute="toggleActivityMute"
          @retry-activity="retryActivity"
          @view-usage-detail="openUsageDialog"
          @retry-usage="retryUsage"
        >
          <template v-if="isTeam" #lead>
            <ProjectBriefCard
              :workspace-id="workspace.id"
              :workspace-name="workspace.name"
              :can-edit="canEditBrief"
            />
          </template>
        </WorkspaceInfoPanel>
      </template>
    </el-drawer>

    <el-drawer
      v-model="activityDrawerOpen"
      class="workspace-activity-drawer"
      direction="rtl"
      size="min(420px, 100vw)"
      :with-header="false"
      aria-label="全部动态"
      :aria-labelledby="undefined"
    >
      <div class="workspace-activity-drawer__body" data-testid="activity-drawer">
        <header class="workspace-activity-drawer__header">
          <div>
            <span>项目上下文</span>
            <strong>全部动态</strong>
          </div>
          <button
            data-testid="activity-drawer-close"
            class="workspace-activity-drawer__close"
            type="button"
            aria-label="关闭全部动态"
            @click="activityDrawerOpen = false"
          >
            <el-icon><Close /></el-icon>
          </button>
        </header>

        <div class="workspace-activity-drawer__actions">
          <el-button
            v-if="activityUnread > 0 && !activityMuted"
            data-testid="activity-drawer-mark-read"
            size="small"
            @click="markActivityRead"
          >
            标记全部已读
          </el-button>
          <el-button
            data-testid="activity-drawer-mute"
            size="small"
            plain
            @click="toggleActivityMute"
          >
            {{ activityMuted ? '恢复提醒' : '关闭提醒' }}
          </el-button>
        </div>

        <el-skeleton v-if="activityDrawerLoading && !activityDrawerItems.length" :rows="6" animated />

        <div
          v-else-if="activityDrawerError && !activityDrawerItems.length"
          data-testid="activity-drawer-error"
          class="workspace-activity-drawer__error"
        >
          <p>动态加载失败</p>
          <el-button @click="loadActivityPage()">重试</el-button>
        </div>

        <el-empty v-else-if="!activityDrawerItems.length" description="暂无项目动态" />

        <div v-else-if="activityDrawerItems.length" class="workspace-activity-drawer__list">
          <article
            v-for="row in activityDrawerRows"
            :key="row.id"
            data-testid="activity-drawer-row"
            class="workspace-activity-drawer__row"
          >
            <p>{{ row.description }}</p>
            <time :datetime="row.occurredAt">{{ row.time }}</time>
          </article>
        </div>

        <!--
          分页脚与列表分开渲染：只要服务端还给了游标就必然给出「加载更多」出口，
          因此空首页带游标时不会出现「有游标却无处可点」的死角；首页加载后若条目
          为空则游标已被清空，这里也不会承诺还有更多。
        -->
        <div
          v-if="!activityDrawerLoading && !activityDrawerError && (activityDrawerItems.length > 0 || activityDrawerCursor)"
          class="workspace-activity-drawer__pager"
        >
          <el-button
            v-if="activityDrawerCursor"
            data-testid="activity-drawer-load-more"
            :loading="activityDrawerLoadingMore"
            @click="loadMoreActivity"
          >
            加载更多
          </el-button>
          <span v-else data-testid="activity-drawer-end">已加载全部</span>
        </div>
      </div>
    </el-drawer>

    <template v-if="isTeam">
      <WorkspaceMemberDialog
        v-model:open="memberDialogOpen"
        :workspace-id="workspace.id"
        :workspace-name="workspace.name"
        :current-user-role="currentUserRole"
        :members="workspaceMembers"
        :archived="isArchived"
        @refresh="refreshTeamMembers"
      />

      <ProjectTaskEditorDialog
        ref="taskEditor"
        :workspace-id="workspace.id"
        :workspace-name="workspace.name"
        :members="workspaceMembers"
        :agent-members="agentMembers"
        :files="workspace.files"
        @saved="onHeaderTaskSaved"
        @write-failed="onProjectContentStale"
      />

      <AddGroupMembersDialog
        v-model:open="addMembersDialogOpen"
        :workspace-id="workspace.id"
        :workspace-name="workspace.name"
        @added="refreshTeamMembers"
      />

      <!-- 管理 Agent 独立入口（TW-10）：右栏 Agent 区块触发。 -->
      <WorkspaceAgentMemberDialog
        v-model:open="agentDialogOpen"
        :workspace-id="workspace.id"
        :workspace-name="workspace.name"
        :current-user-role="currentUserRole"
        :agent-members="agentMembers"
        :load-agent-members="false"
        :archived="isArchived"
        @refresh="refreshTeamMembers"
      />

      <WorkspaceSettingsDialog
        v-model:open="settingsDialogOpen"
        :workspace-id="workspace.id"
        :workspace-name="workspace.name"
        :workspace-description="workspace.description"
        :workspace-status="workspace.status"
        :current-user-role="currentUserRole"
        :members="workspaceMembers"
        @saved="onWorkspaceSettingsSaved"
        @archive-changed="onWorkspaceStatusChanged"
        @transferred="refreshTeamMembers"
        @exited="router.push('/c/groups')"
      />

      <!--
        空间用量详情（4-T2）：只在空间成员时挂载，身份未解析时连组件都不存在
        （零请求）；个人空间外层 isTeam 已排除（AC-30 / AC-23）。
      -->
      <WorkspaceUsageDialog
        v-if="canViewUsage"
        v-model:open="usageDialogOpen"
        :workspace-id="workspace.id"
        :workspace-name="workspace.name"
      />
    </template>

  </div>
</template>

<style scoped>
.workspace-context-state {
  min-height: 100vh;
  padding: 80px 10%;
  background: #fff;
}

.workspace-context-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 336px;
  height: 100%;
  overflow: hidden;
  background: #fff;
}

.workspace-context-page--collapsed {
  grid-template-columns: minmax(0, 1fr);
}

.workspace-context-page__main {
  display: flex;
  min-width: 0;
  height: 100%;
  flex-direction: column;
  overflow: hidden;
}

.workspace-context-page__content {
  min-height: 0;
  flex: 1;
  overflow: hidden;
  background: #fff;
}

/* 归档只读提示条（design §2.7）：页头下、内容之上，创建人可在条内恢复空间。 */
.workspace-context-page__archive {
  flex: 0 0 auto;
  margin: 10px 20px 0;
  border-radius: 10px;
}

.workspace-context-page__archive :deep(.el-alert__title) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: var(--dsh-font-size-caption);
}

.workspace-context-page__archive-text {
  min-width: 0;
}

.workspace-conversation-pane {
  display: flex;
  min-height: 0;
  height: 100%;
  flex-direction: column;
  background: #fff;
}

.workspace-conversation-pane__body {
  position: relative;
  min-height: 0;
  flex: 1;
  overflow: hidden;
}

.workspace-context-page__aside {
  display: flex;
  min-width: 0;
  height: 100%;
  flex-direction: column;
  overflow: hidden;
  border-left: 1px solid #ececee;
}

/* 任务详情（D37）：右栏顶部的“任务信息 / 群信息”切换与收起。 */
.workspace-aside-switch {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  padding: 12px 12px 10px;
}

.workspace-aside-switch__tabs {
  display: inline-flex;
  flex: 1 1 auto;
  padding: 2px;
  border-radius: 8px;
  background: #eceef1;
}

.workspace-aside-switch__tabs button {
  flex: 1 1 0;
  padding: 5px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #667085;
  font: inherit;
  font-size: var(--dsh-font-size-caption);
  cursor: pointer;
}

.workspace-aside-switch__tabs button.is-active {
  background: #fff;
  color: var(--dsh-color-ink);
  font-weight: 600;
  box-shadow: 0 1px 2px rgb(16 24 40 / 8%);
}

.workspace-aside-switch__tabs button:focus-visible,
.workspace-aside-switch__collapse:focus-visible {
  outline: 2px solid var(--dsh-color-brand);
  outline-offset: 2px;
}

.workspace-aside-switch__collapse {
  display: inline-flex;
  width: 28px;
  height: 28px;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #667085;
  cursor: pointer;
}

.workspace-aside-switch__collapse:hover {
  background: #eceef1;
}

.workspace-context-page__task-pane {
  min-height: 0;
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 0 12px 12px;
}

.workspace-context-page__info {
  flex: 1 1 auto;
  min-height: 0;
}

.workspace-tab-pane {
  width: 100%;
  height: 100%;
  padding: 30px 32px 48px;
  overflow-y: auto;
  background: #f8faf8;
}

:deep(.workspace-context-drawer .el-drawer__body) {
  padding: 0;
}

/* 「查看全部」动态抽屉（design §2.9）：不占第四个主内容页签。 */
.workspace-activity-drawer__body {
  display: flex;
  height: 100%;
  flex-direction: column;
  background: #fafbf9;
}

.workspace-activity-drawer__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 18px 14px;
  border-bottom: 1px solid #e5e8e4;
}

.workspace-activity-drawer__header > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.workspace-activity-drawer__header span {
  color: #969b97;
  font-size: var(--dsh-font-size-micro);
  font-weight: 650;
  letter-spacing: 0.08em;
}

.workspace-activity-drawer__header strong {
  margin-top: 3px;
  color: #252825;
  font-size: var(--dsh-font-size-body);
  font-weight: 650;
}

.workspace-activity-drawer__close {
  display: grid;
  width: 30px;
  height: 30px;
  padding: 0;
  place-items: center;
  border: 0;
  border-radius: 8px;
  color: #747a75;
  background: transparent;
  cursor: pointer;
}

.workspace-activity-drawer__close:hover {
  color: #202420;
  background: #eceeeb;
}

.workspace-activity-drawer__close:focus-visible {
  outline: 2px solid #7bb8a6;
  outline-offset: -2px;
}

.workspace-activity-drawer__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 18px 0;
}

.workspace-activity-drawer__list {
  min-height: 0;
  flex: 1;
  margin: 12px 18px 18px;
  overflow-y: auto;
  border: 1px solid #e6e8e5;
  border-radius: 11px;
  background: #fff;
}

.workspace-activity-drawer__row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border-bottom: 1px solid #eef0ed;
}

.workspace-activity-drawer__row:last-of-type {
  border-bottom: 0;
}

.workspace-activity-drawer__row p {
  margin: 0;
  color: #454a46;
  font-size: var(--dsh-font-size-caption);
  line-height: 1.6;
  /* 文件名可能极长：必须就地折行，不能把抽屉撑破。 */
  overflow-wrap: anywhere;
  word-break: break-word;
}

.workspace-activity-drawer__row time {
  color: #9ba09c;
  font-size: var(--dsh-font-size-micro);
}

.workspace-activity-drawer__pager {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 54px;
  border-top: 1px solid #eef0ed;
}

.workspace-activity-drawer__pager span {
  color: #909691;
  font-size: var(--dsh-font-size-micro);
}

.workspace-activity-drawer__error {
  padding: 24px 18px;
  text-align: center;
}

.workspace-activity-drawer__error p {
  margin: 0 0 12px;
  color: #747a75;
  font-size: var(--dsh-font-size-caption);
}

:deep(.workspace-activity-drawer .el-drawer__body) {
  padding: 0;
}

@media (max-width: 640px) {
  .workspace-activity-drawer__actions {
    flex-wrap: wrap;
    padding: 12px 14px 0;
  }

  .workspace-activity-drawer__list {
    margin: 12px 14px 14px;
  }
}

@media (max-width: 1180px) {
  .workspace-context-page,
  .workspace-context-page--collapsed {
    grid-template-columns: minmax(0, 1fr);
  }

  .workspace-context-page__aside {
    display: none;
  }
}

@media (max-width: 640px) {
  .workspace-tab-pane {
    padding: 24px 14px 38px;
  }
}
</style>
