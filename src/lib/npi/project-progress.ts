// SPDX-License-Identifier: AGPL-3.0-or-later
import { projectCompletion } from './project-dashboard'
import type { NpiDashboard } from './service'

type BoardRow = NpiDashboard['projects'][number]
type Derived = 'completion' | 'delivery' | 'todoCount' | 'todos'
export type ProgressProject = Omit<BoardRow, Derived> &
  Partial<Pick<BoardRow, Derived>>
type Task = {
  id: string
  name: string
  sourceType: string
  ownerId: string
  ownerName: string
  trackingEnabled: boolean
  affectsKit: boolean
  requiredDate: string
  actualCompleteDate: string | null
  currentCommittedDate: string | null
  status: string
}
type Focus = Pick<
  Task,
  | 'id'
  | 'name'
  | 'ownerName'
  | 'requiredDate'
  | 'currentCommittedDate'
  | 'status'
>

export type ProjectPeople = ReadonlyMap<string, string>
export type ProjectAction = {
  label: string
  detail: string
  tab: 'overview' | 'manufacturing' | 'issues' | 'bom' | 'kit' | 'process'
  itemId?: string
}
export const daysBetween = (start: string, end: string) =>
  Math.round((Date.parse(end) - Date.parse(start)) / 86400000)

export function isDeliveryTask(
  item: Pick<Task, 'trackingEnabled' | 'affectsKit' | 'sourceType'>,
) {
  return (
    (item.trackingEnabled || item.affectsKit) &&
    !['MANUFACTURING', 'LEGACY_NODE'].includes(item.sourceType)
  )
}
export function deliveryPercent(done: number, total: number) {
  if (!total) return null
  return done === total ? 100 : Math.min(99, Math.round((100 * done) / total))
}

function followUp(
  p: ProgressProject,
  delivery: ReturnType<typeof deliveryStats>,
  owner: string,
  day: string,
): ProjectAction {
  const completion = projectCompletion(p)
  if (p.currentNpiStage === 'completed')
    return {
      label: completion.actualDate
        ? completion.onTime
          ? '按期完成'
          : '延期完成'
        : '已结项',
      detail: completion.actualDate || '未记录整机完成日',
      tab: 'overview',
    }
  if (p.criticalIssueCount || p.overdueIssueCount)
    return {
      label: p.criticalIssueCount
        ? '重大问题 ' + p.criticalIssueCount + ' 项'
        : '逾期问题 ' + p.overdueIssueCount + ' 项',
      detail: '未关闭 ' + p.openIssueCount + ' 项',
      tab: 'issues',
    }
  if (p.lifecycle?.overdueCount || p.lifecycle?.failedCount)
    return {
      label: p.lifecycle.overdueCount
        ? '流程逾期 ' + p.lifecycle.overdueCount + ' 项'
        : '跟进整改复核',
      detail: [p.lifecycle.nextDate, owner].filter(Boolean).join(' · '),
      tab: 'overview',
    }
  if (p.bomReviewCount || p.untrackedBomCount)
    return {
      label: p.bomReviewCount
        ? 'BOM 待复核 ' + p.bomReviewCount + ' 项'
        : 'BOM 待分配 ' + p.untrackedBomCount + ' 项',
      detail: owner,
      tab: 'bom',
    }
  const tracking = p.processSummary
  if (tracking?.overdue || tracking?.rework)
    return {
      label: tracking.overdue
        ? '工艺工装逾期 ' + tracking.overdue + ' 项'
        : '工艺工装待整改 ' + tracking.rework + ' 项',
      detail: '待跟进 ' + tracking.open + ' 项',
      tab: 'process',
    }
  const { focus, unfinished } = delivery
  if (focus) {
    const note =
      focus.status === 'overdue'
        ? '超期 ' + daysBetween(focus.currentCommittedDate!, day) + ' 天'
        : focus.status === 'pending_reply'
          ? '待回复'
          : '预计延期'
    return {
      label: focus.name,
      detail: note + ' · ' + focus.ownerName,
      tab: 'manufacturing',
      itemId: focus.id,
    }
  }
  if (p.kit.bottleneck)
    return {
      label: p.kit.bottleneck.name,
      detail: '齐套瓶颈 · ' + (p.kit.bottleneck.ownerName || '未指定'),
      tab: 'kit',
      itemId: p.kit.bottleneck.id,
    }
  if (p.openIssueCount)
    return {
      label: '跟进未关闭问题',
      detail: p.openIssueCount + ' 项',
      tab: 'issues',
    }
  if (p.lifecycle?.pendingCount)
    return {
      label: p.lifecycle.nextLabel || '跟进流程记录',
      detail: p.lifecycle.nextDate || owner,
      tab: 'overview',
    }
  if (!p.activeBomImportId && p.currentNpiStage === 'design')
    return { label: '待导入 BOM', detail: owner, tab: 'bom' }
  return {
    label: unfinished ? '跟进交付任务' : '查看项目流程',
    detail: owner,
    tab: unfinished ? 'manufacturing' : 'overview',
  }
}

export function deliveryStats(
  items: Task[],
  untracked: number,
  manufacturingOwnerId: string,
) {
  let done = 0,
    pending = 0,
    late = 0
  for (const item of items) {
    if (item.actualCompleteDate) done++
    else if (!item.currentCommittedDate) pending++
    if (item.status === 'overdue') late++
  }
  const priorities: Record<string, number> = {
    overdue: 0,
    risk: 1,
    pending_reply: 2,
  }
  let focus: Task | undefined
  for (const item of items) {
    if (item.actualCompleteDate || !(item.status in priorities)) continue
    if (
      !focus ||
      priorities[item.status]! < priorities[focus.status]! ||
      (item.status === focus.status &&
        (item.currentCommittedDate || item.requiredDate) <
          (focus.currentCommittedDate || focus.requiredDate))
    )
      focus = item
  }
  const current: Focus | undefined = focus && {
    id: focus.id,
    name: focus.name,
    ownerName: focus.ownerName,
    requiredDate: focus.requiredDate,
    currentCommittedDate: focus.currentCommittedDate,
    status: focus.status,
  }
  return {
    done,
    total: items.length + untracked,
    pending,
    late,
    unfinished: done < items.length,
    focus: current,
    manufacturer: items.find((i) => i.ownerId === manufacturingOwnerId)
      ?.ownerName,
  }
}

export function summarizeProject(
  p: ProgressProject,
  people: ProjectPeople,
  day: string,
) {
  const owner = people.get(p.technicalOwnerId) || '未找到负责人'
  const delivery =
    p.delivery ??
    deliveryStats(
      (p.items || []).filter(
        (i) => isDeliveryTask(i) && i.bomReference?.current !== false,
      ),
      p.untrackedBomCount,
      p.manufacturingOwnerId,
    )
  const manufacturingOwner =
    people.get(p.manufacturingOwnerId) ||
    delivery.manufacturer ||
    '未找到负责人'
  const { done, total, pending, late } = delivery
  const completion = projectCompletion(p)
  const days = daysBetween(day, p.prototypeRequiredDate)
  const due = completion.actualDate
    ? completion.onTime
      ? '已按期完成'
      : '晚 ' +
        daysBetween(p.prototypeRequiredDate, completion.actualDate) +
        ' 天完成'
    : p.currentNpiStage === 'completed'
      ? '未记录完成日'
      : days < 0
        ? '超期 ' + -days + ' 天'
        : days === 0
          ? '今天到期'
          : '剩 ' + days + ' 天'
  return {
    p,
    owner,
    manufacturingOwner,
    done,
    total,
    pending,
    late,
    percent: deliveryPercent(done, total),
    completion,
    days,
    due,
    action: followUp(p, delivery, owner, day),
  }
}
export type ProjectSummary = ReturnType<typeof summarizeProject>
export type ProjectOrder = 'risk' | 'date' | 'progress' | 'issues' | 'code'
export type ProjectFocus =
  'any' | 'soon' | 'issues' | 'review' | 'late' | 'process'
export function selectProgressRows(
  rows: ProjectSummary[],
  focus: ProjectFocus,
  order: ProjectOrder,
) {
  const visible = rows.filter(({ p, completion, days }) => {
    if (focus === 'process') return !!p.processSummary?.open
    if (focus === 'issues') return p.openIssueCount > 0
    if (focus === 'review')
      return p.bomReviewCount > 0 || p.untrackedBomCount > 0
    if (focus === 'soon' || focus === 'late')
      return (
        p.currentNpiStage !== 'completed' &&
        !completion.actualDate &&
        (focus === 'soon' ? days >= 0 && days < 7 : days < 0)
      )
    return true
  })
  if (order === 'risk') return visible
  return visible.sort((a, b) => {
    if (order === 'code')
      return a.p.code.localeCompare(b.p.code, 'zh-CN', { numeric: true })
    const diff =
      order === 'progress'
        ? (a.percent ?? 101) - (b.percent ?? 101)
        : order === 'issues'
          ? b.p.openIssueCount - a.p.openIssueCount
          : 0
    return diff || a.days - b.days || a.p.code.localeCompare(b.p.code)
  })
}
