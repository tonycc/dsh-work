/** 员工端“知识库”（功能规则第 11 节，WK-S2），与工作台 OpenAPI 的 Knowledge* 结构一致。 */
export type KnowledgeLevel = 'none' | 'view' | 'bases'

export interface KnowledgeStatus {
  enabled: boolean
  level: KnowledgeLevel
}

export interface KnowledgeDepartmentOption {
  id: string
  name: string
  primary: boolean
}

export interface KnowledgeGrant {
  id: string
  departmentId: string
  departmentName: string
  includeDescendants: boolean
  grantedVia: 'employee' | 'admin'
}

export interface KnowledgeBase {
  id: string
  name: string
  description: string
  ownerDepartmentId: string
  ownerDepartmentName: string
  canManageDocuments: boolean
  canManageBase: boolean
  documentCount: number
  processingCount: number
  updatedAt: string | null
  grants: KnowledgeGrant[]
}

export type KnowledgeDocumentStatus = 'parsing' | 'completed' | 'failed'

export interface KnowledgeDocument {
  id: string
  title: string
  fileName: string
  fileSize: number | null
  status: KnowledgeDocumentStatus
  errorMessage: string | null
  uploadedBy: string | null
  updatedAt: string | null
}

export interface KnowledgeDocumentPage {
  items: KnowledgeDocument[]
  total: number
  page: number
  pageSize: number
}

export interface SessionKnowledgeBase {
  id: string
  name: string
  available: boolean
}

/** 群里的知识库（GC-S4）。`paused`：有成员看不到，暂停检索。 */
export interface WorkspaceKnowledgeBase {
  id: string
  name: string
  paused: boolean
}

export interface WorkspaceKnowledgeBases {
  items: WorkspaceKnowledgeBase[]
  /** 本人看不到的个数：必然处于暂停，不给名称。 */
  hiddenCount: number
}

/** 可以添加到群里的知识库；`available` 为 false 时有成员看不到。 */
export interface WorkspaceKnowledgeCandidate {
  id: string
  name: string
  available: boolean
}
