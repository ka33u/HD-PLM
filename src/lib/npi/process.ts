// SPDX-License-Identifier: AGPL-3.0-or-later
export const processKinds = { process: '新工艺', tooling: '新工装' } as const
export const processStatuses = {
  planned: '待开展',
  working: '进行中',
  verifying: '待验证',
  rework: '待整改',
  completed: '已完成',
  voided: '已作废',
} as const
export type ProcessKind = keyof typeof processKinds
export type ProcessStatus = keyof typeof processStatuses
export type ProcessAction = 'save' | 'follow' | 'reopen' | 'void'
export type ProcessRecord = {
  id: string
  programId: string
  kind: ProcessKind
  title: string
  part: string
  description: string
  ownerId: string
  ownerName: string
  dueDate: string
  toolingId: string | null
  status: ProcessStatus
  latestNote: string
  followDate: string | null
  completedDate: string | null
  version: number
  overdue: boolean
  updatedAt: string
  updatedByName: string
}
export type ProcessProject = {
  id: string
  code: string
  name: string
  motorModel: string
  stage: string
  owner: string
  count: number
  open: number
  overdue: number
  rework: number
}
export type ProcessDetail = {
  project: ProcessProject
  canWrite: boolean
  actorId: string
  actorName: string
  owners: { id: string; name: string; role: string }[]
  tools: {
    id: string
    name: string
    specification: string
    ownerName: string
    requiredDate: string | null
    currentCommittedDate: string | null
    actualCompleteDate: string | null
  }[]
  records: ProcessRecord[]
}
export type ProcessHistoryEntry = {
  id: string
  actorName: string
  createdAt: string
  action: ProcessAction
  note: string
  record: ProcessRecord
}
