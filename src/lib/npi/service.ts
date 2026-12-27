import { lifecycleSummary } from './lifecycle'
import { requireLifecycleGate, canAdvanceStage } from './lifecycle-service'
// SPDX-License-Identifier: AGPL-3.0-or-later
import { listMotorTypes, validateMotorType } from './motor-types'
import { ensureBomDeliveryTasks } from './delivery-tasks'
import { carryUnchangedTracking } from './bom-carry'
import { ownsWork } from './work-ownership'
import {
  isManufacturingOwner,
  manufacturingOwnerHint,
} from './manufacturing-owner'
import { createHash } from 'node:crypto'
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm'
import { db } from '../db'
import { projects as projectRecords } from '../db/schema/projects'
import { users } from '../db/schema/users'
import { isDepartmentCategory } from '../auth/department-categories'
import * as s from '../db/schema/npi'
import {
  NpiError,
  dateValue,
  itemStatus,
  kitStatus,
  nodeNames,
  promiseChange,
  quantity,
  stages,
  textValue,
  today,
} from './domain'
import { bomDiff, bomTree, defaultTemplate, validateTemplate } from './bom'
import { compactBomRow } from './bom-display'
import { previewExcel } from './excel'
import { confirmMother } from './mother-confirmation'
import { prepareProjectProfile, readProjectProfile } from './project-profile'
import { dashboardMetrics, projectCompletion } from './project-dashboard'
import { deliveryStats, isDeliveryTask } from './project-progress'
import {
  businessDayRange,
  promiseChangeCounts,
  todayActivity,
} from './activity'
import type { TrackingBomReference } from './tracking-reference'
import type { NodeType, NpiStage } from './domain'
import type { BomRow, ImportTemplate } from './bom'
import type { TransactionClient } from '../db'

type Tx = TransactionClient
type Role = typeof s.npiUserRoles.$inferSelect.role
export type Actor = {
  id: string
  name: string
  role: Role
  departmentId?: string | null
  departmentName?: string | null
  departmentRole?: string | null
  collaboratorIds?: string[]
}
type Project = typeof s.npiProjects.$inferSelect
type Track = typeof s.npiTrackingItems.$inferSelect
export const uuidValue = (v: unknown) => {
  if (
    typeof v !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      v,
    )
  )
    throw new NpiError('VALIDATION_ERROR', '对象编号无效')
  return v
}
const denied = () => {
  throw new NpiError('NPI_PERMISSION_DENIED', '无权执行此操作', 403)
}
export const versionCheck = (
  actual: number,
  expected: unknown,
  code = 'VERSION_CONFLICT',
) => {
  if (actual !== expected)
    throw new NpiError(code, '记录已改变，请重新打开最新记录再提交', 409)
}
const flag = (v: unknown, fallback = true) => {
  if (v === undefined) return fallback
  if (typeof v !== 'boolean')
    throw new NpiError('VALIDATION_ERROR', '开关值必须是布尔值')
  return v
}
export const event = async (
  tx: Tx,
  actor: Actor,
  programId: string | null,
  objectId: string,
  action: string,
  detail: unknown,
) => {
  await tx
    .insert(s.npiEvents)
    .values({ actorId: actor.id, programId, objectId, action, detail })
}
export async function getActor(
  userId: string,
  tx: Tx | typeof db = db,
  lock = false,
): Promise<Actor> {
  if (lock) await tx.execute(sql`select pg_advisory_xact_lock_shared(73421001)`)
  const actorQuery = tx
    .select({
      name: users.name,
      email: users.email,
      role: s.npiUserRoles.role,
      department: {
        id: s.npiDepartments.id,
        name: s.npiDepartments.name,
        role: s.npiDepartments.role,
      },
    })
    .from(users)
    .innerJoin(s.npiUserRoles, eq(s.npiUserRoles.userId, users.id))
    .leftJoin(
      s.npiDepartments,
      and(
        eq(s.npiDepartments.id, s.npiUserRoles.departmentId),
        eq(s.npiDepartments.role, s.npiUserRoles.role),
      ),
    )
    .where(and(eq(users.id, userId), eq(users.active, true)))
  const [user] = lock
    ? await actorQuery.for('share', { of: users })
    : await actorQuery
  if (!user) return denied()
  const role = user.role
  const department = isDepartmentCategory(role) ? user.department : null
  const peers =
    department && (role === 'manufacturing' || role === 'procurement')
      ? await tx
          .select({ id: users.id })
          .from(s.npiUserRoles)
          .innerJoin(
            users,
            and(eq(users.id, s.npiUserRoles.userId), eq(users.active, true)),
          )
          .where(
            and(
              eq(s.npiUserRoles.departmentId, department.id),
              eq(s.npiUserRoles.role, role),
            ),
          )
      : []
  return {
    id: userId,
    name: user.name || user.email,
    role,
    departmentId: department?.id || null,
    departmentName: department?.name || null,
    departmentRole: department?.role || null,
    collaboratorIds: peers.map((p) => p.id),
  }
}
export async function loadProject(
  tx: Tx | typeof db,
  id: string,
  actor: Actor,
  // 'plan' authorizes supervisor planning only; ordinary writes still use true.
  edit: boolean | 'plan' = false,
) {
  uuidValue(id)
  const query = tx
    .select()
    .from(s.npiProjects)
    .where(eq(s.npiProjects.programId, id))
  const [p] = edit ? await query.for('update') : await query
  if (!p || p.deletedAt)
    throw new NpiError('PROGRAM_NOT_FOUND', '新品项目不存在或已移入回收站', 404)
  const isOwner =
    ownsWork(actor, p.technicalOwnerId) ||
    ownsWork(actor, p.manufacturingOwnerId)
  if (!(
    actor.role === 'admin' ||
    ((!edit || edit === 'plan') && actor.role === 'supervisor') ||
    (isOwner && ['technical', 'manufacturing'].includes(actor.role))
  ))
    return denied()
  if (edit && p.currentNpiStage === 'completed')
    throw new NpiError('INVALID_STATE_TRANSITION', '已完成项目为只读', 400)
  return p
}
export async function owner(tx: Tx, id: unknown, accepted: Array<Role>) {
  const a = await getActor(uuidValue(id), tx, true)
  if (!accepted.includes(a.role) && a.role !== 'admin')
    throw new NpiError('VALIDATION_ERROR', '责任人岗位不符合要求')
  return a
}
export async function manufacturingOwner(tx: Tx, id: unknown) {
  const person = await getActor(uuidValue(id), tx, true)
  // Read the raw mapping: getActor intentionally omits invalid groups from
  // collaboration scope, which must not make a conflicting group look absent.
  const [membership] = await tx
    .select({
      departmentId: s.npiUserRoles.departmentId,
      departmentRole: s.npiDepartments.role,
    })
    .from(s.npiUserRoles)
    .leftJoin(
      s.npiDepartments,
      eq(s.npiDepartments.id, s.npiUserRoles.departmentId),
    )
    .where(eq(s.npiUserRoles.userId, person.id))
  if (!membership || !isManufacturingOwner({ ...person, ...membership }))
    throw new NpiError('VALIDATION_ERROR', manufacturingOwnerHint)
  return person
}
export async function metadata(userId: string) {
  const actor = await getActor(userId)
  if (['procurement', 'quality', 'process'].includes(actor.role))
    return {
      actor,
      users: [],
      templates: [],
      motorTypes: [],
      recentProcurementOwnerId: null,
    }
  const people = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      active: users.active,
      role: s.npiUserRoles.role,
      departmentId: s.npiUserRoles.departmentId,
      departmentName: s.npiDepartments.name,
      departmentRole: s.npiDepartments.role,
    })
    .from(users)
    .leftJoin(s.npiUserRoles, eq(users.id, s.npiUserRoles.userId))
    .leftJoin(
      s.npiDepartments,
      eq(s.npiDepartments.id, s.npiUserRoles.departmentId),
    )
    .where(eq(users.active, true))
  const [recent] = await db
    .select({ ownerId: users.id })
    .from(s.npiEvents)
    .innerJoin(
      users,
      sql`${users.id}::text = ${s.npiEvents.detail}->>'ownerId'`,
    )
    .innerJoin(s.npiUserRoles, eq(s.npiUserRoles.userId, users.id))
    .where(
      and(
        eq(s.npiEvents.actorId, actor.id),
        eq(s.npiEvents.action, 'EXTERNAL_CREATED'),
        sql`${s.npiEvents.detail}->>'trackingType' = 'purchase'`,
        eq(users.active, true),
        eq(s.npiUserRoles.role, 'procurement'),
      ),
    )
    .orderBy(desc(s.npiEvents.createdAt), desc(s.npiEvents.id))
    .limit(1)
  return {
    actor,
    recentProcurementOwnerId: recent?.ownerId || null,
    motorTypes: await listMotorTypes(),
    users: people,
    templates: await db
      .select({
        id: s.npiImportTemplates.id,
        name: s.npiImportTemplates.name,
        config: s.npiImportTemplates.config,
        version: s.npiImportTemplates.version,
        enabled: s.npiImportTemplates.enabled,
      })
      .from(s.npiImportTemplates),
  }
}
export async function createProject(
  userId: string,
  input: Record<string, unknown>,
) {
  return db.transaction((tx) => createProjectInTransaction(tx, userId, input))
}
export async function createProjectInTransaction(
  tx: Tx,
  userId: string,
  input: Record<string, unknown>,
) {
  const actor = await getActor(userId, tx, true)
  if (!['technical', 'admin'].includes(actor.role)) return denied()
  const tech = await owner(tx, input.technicalOwnerId, ['technical'])
  const mfg = await manufacturingOwner(tx, input.manufacturingOwnerId)
  const name = textValue(input.motorType ?? input.name, '电机类型', 200),
    model = textValue(input.motorModel, '电机型号', 150)
  const code = input.code
    ? textValue(input.code, '项目编号', 50)
    : `NPI-${today().slice(0, 4)}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`
  const requiredKitDate = dateValue(input.requiredKitDate, '要求齐套日期')!,
    prototypeRequiredDate = dateValue(
      input.prototypeRequiredDate,
      '样机要求日期',
    )!
  if (requiredKitDate > prototypeRequiredDate)
    throw new NpiError('VALIDATION_ERROR', '要求齐套日期不得晚于样机要求日期')
  if (
    (
      await tx
        .select({ id: projectRecords.id })
        .from(projectRecords)
        .where(eq(projectRecords.code, code))
    ).length
  )
    throw new NpiError('DUPLICATE_PROJECT_CODE', '项目编号已存在', 409)
  const profile = prepareProjectProfile(
    { customer: null, description: null, attributes: { npi: true } },
    { ...input, orderQuantity: input.orderQuantity ?? '1' },
  )
  if (!profile.next.orderQuantity)
    throw new NpiError('VALIDATION_ERROR', '请填写订单台数')
  if (input.motorType !== undefined)
    await validateMotorType(tx, profile.next.motorType)
  const [p] = await tx
    .insert(projectRecords)
    .values({
      name,
      code,
      createdBy: actor.id,
      updatedBy: actor.id,
      targetEndDate: new Date(`${prototypeRequiredDate}T00:00:00+08:00`),
      attributes: { npi: true },
      ...profile.patch,
    })
    .returning()
  if (!p) throw new Error('Program creation failed')
  await tx.insert(s.npiProjects).values({
    programId: p.id,
    technicalOwnerId: tech.id,
    manufacturingOwnerId: mfg.id,
    motorModel: model,
    requiredKitDate,
    prototypeRequiredDate,
  })
  const [plan] = await tx
    .insert(s.npiManufacturingPlan)
    .values({ programId: p.id, updatedBy: actor.id })
    .returning()
  if (!plan) throw new Error('Plan creation failed')
  await tx.insert(s.npiTrackingItems).values({
    programId: p.id,
    manufacturingPlanId: plan.id,
    sourceType: 'WHOLE_MACHINE',
    trackingType: 'assembly',
    name: '整机完成',
    specification: model,
    qty: profile.next.orderQuantity,
    unit: '台',
    ownerId: mfg.id,
    requiredDate: prototypeRequiredDate,
    affectsKit: false,
    trackingEnabled: true,
  })
  await event(tx, actor, p.id, p.id, 'PROJECT_CREATED', {
    name,
    code,
    profile: profile.next,
  })
  return { id: p.id, code, status: 'Active', currentNpiStage: 'design' }
}
type TrackingRow = {
  item: Track
  ownerName: string | null
  bomImportId: string | null
  bomRow: Pick<BomRow, 'materialCode' | 'rowNo'> | null
  bomVersionNo: number | null
}
type ProjectIssueRow = {
  severity: string | null
  state: string
  targetDate: string
}
const trackingSelection = {
  item: s.npiTrackingItems,
  ownerName: users.name,
  bomImportId: s.npiBomItems.importId,
  bomRow: sql<Pick<
    BomRow,
    'materialCode' | 'rowNo'
  > | null>`case when ${s.npiBomItems.id} is null then null else jsonb_build_object('materialCode', ${s.npiBomItems.materialCode}, 'rowNo', ${s.npiBomItems.row}->'rowNo') end`,
  bomVersionNo: s.npiBomImports.versionNo,
}
function fullItems(
  p: Project,
  rows: TrackingRow[],
  changeCounts: Map<string, number>,
  motorCode: string,
  day: string,
) {
  return rows.map(({ item, ownerName, bomRow, bomVersionNo, bomImportId }) => ({
    ...item,
    motorCode: item.sourceType === 'WHOLE_MACHINE' ? motorCode : '',
    bomReference:
      bomRow && bomVersionNo
        ? {
            materialCode: bomRow.materialCode,
            rowNo: bomRow.rowNo,
            versionNo: bomVersionNo,
            current: bomImportId === p.activeBomImportId,
          }
        : null,
    ownerName: ownerName || '未命名',
    status: itemStatus(item, day),
    changeCount: changeCounts.get(item.id) || 0,
  }))
}
type OverviewItem = Pick<
  ReturnType<typeof fullItems>[number],
  | 'id'
  | 'programId'
  | 'name'
  | 'ownerId'
  | 'ownerName'
  | 'trackingType'
  | 'sourceType'
  | 'trackingEnabled'
  | 'affectsKit'
  | 'requiredDate'
  | 'firstCommittedDate'
  | 'actualCompleteDate'
  | 'currentCommittedDate'
  | 'version'
  | 'createdAt'
  | 'status'
> & { bomReference: { current: boolean } | null }
function projectIndicators(
  p: Project,
  items: OverviewItem[],
  issueRows: ProjectIssueRow[],
  activeRowCount: number,
  lifecycleRecords: Array<typeof s.npiLifecycleRecords.$inferSelect>,
  day: string,
) {
  const lifecycle = lifecycleSummary(lifecycleRecords, p.currentNpiStage, day)
  const kit = kitStatus(
    items,
    p.requiredKitDate,
    items.find((i) => i.sourceType === 'WHOLE_MACHINE')?.currentCommittedDate ??
      null,
    day,
    p.prototypeRequiredDate,
  )
  const needsReview = items.filter(
    (item) =>
      item.bomReference?.current === false &&
      !item.actualCompleteDate &&
      (item.trackingEnabled || item.affectsKit),
  )
  const bomReviewCount = needsReview.length
  if (bomReviewCount) {
    kit.alerts.push({
      code: 'BOM_REVIEW_PENDING',
      message: `BOM换版后有${bomReviewCount}项旧跟踪待复核，请进入BOM页关联新版或停止旧跟踪`,
    })
    if (needsReview.some((item) => item.affectsKit))
      kit.predictionComplete = false
  }
  const openIssues = issueRows.filter(
    (i) => !['Closed', 'Cancelled'].includes(i.state),
  )
  const criticalIssueCount = openIssues.filter(
    (i) => i.severity === 'Critical',
  ).length
  const overdueIssueCount = openIssues.filter((i) => i.targetDate < day).length
  if (criticalIssueCount)
    kit.alerts.push({
      code: 'CRITICAL_ISSUE_OPEN',
      message: `有${criticalIssueCount}个重大项目问题尚未关闭，请进入项目问题查看`,
    })
  if (overdueIssueCount)
    kit.alerts.push({
      code: 'ISSUE_OVERDUE',
      message: `有${overdueIssueCount}个项目问题超过计划关闭日期`,
    })
  const riskStatus =
    p.currentNpiStage === 'completed'
      ? 'completed'
      : kit.overdueCount || lifecycle.overdueCount
        ? 'overdue'
        : lifecycle.failedCount ||
            kit.riskCount ||
            kit.alerts.some((a) => a.code !== 'PENDING_REPLY')
          ? 'risk'
          : kit.pendingReplyCount
            ? 'pending_reply'
            : 'normal'
  return {
    kit,
    riskStatus,
    lifecycle,
    bomReviewCount,
    criticalIssueCount,
    overdueIssueCount,
    openIssueCount: openIssues.length,
    // npi_tracking_bom_unique guarantees a single task per physical BOM row.
    untrackedBomCount: Math.max(
      0,
      activeRowCount -
        items.filter(
          (i) => i.bomReference?.current && (i.trackingEnabled || i.affectsKit),
        ).length,
    ),
  }
}
function projectSnapshot(
  p: Project,
  rows: Array<TrackingRow>,
  changeCounts: Map<string, number>,
  issueRows: Array<ProjectIssueRow>,
  activeRowCount: number,
  motorCode: string,
  lifecycleRecords: Array<typeof s.npiLifecycleRecords.$inferSelect> = [],
) {
  const day = today()
  const items = fullItems(p, rows, changeCounts, motorCode, day)
  return {
    items,
    ...projectIndicators(
      p,
      items,
      issueRows,
      activeRowCount,
      lifecycleRecords,
      day,
    ),
  }
}

// A compact projection avoids BOM JSON, specifications, supplier notes, history counts
// and per-column ORM hydration for every task in every project on the home screen.
async function overviewItems(tx: Tx, ids: string[], day: string) {
  if (!ids.length) return []
  type Row = Omit<OverviewItem, 'status' | 'bomReference'> & {
    current: boolean | null
  }
  const rows = await tx.execute<Row>(sql`
    select t.id, t.program_id as "programId", t.name, t.owner_id as "ownerId", coalesce(nullif(u.name,''),'未命名') as "ownerName",
      t.source_type as "sourceType",t.tracking_type as "trackingType", t.tracking_enabled as "trackingEnabled",t.affects_kit as "affectsKit",
      t.required_date::text as "requiredDate",t.current_committed_date::text as "currentCommittedDate",t.actual_complete_date::text as "actualCompleteDate",
      t.first_committed_date::text as "firstCommittedDate",t.version,t.created_at as "createdAt",
      case when b.import_id is not null then b.import_id is not distinct from p.active_bom_import_id end as current
    from npi_tracking_items t join users u on u.id=t.owner_id
    join npi_projects p on p.program_id=t.program_id
    left join npi_bom_items b on b.id=t.bom_item_id
    where ${inArray(sql`t.program_id`, ids)}
    order by t.created_at,t.name,t.id`)
  return rows.map((row): OverviewItem => ({
    ...row,
    bomReference: row.current === null ? null : { current: row.current },
    status: itemStatus(row, day),
  }))
}
const groupByProject = <T>(rows: Array<T>, key: (row: T) => string) => {
  const groups = new Map<string, Array<T>>()
  for (const row of rows) {
    const id = key(row)
    const group = groups.get(id)
    if (group) group.push(row)
    else groups.set(id, [row])
  }
  return groups
}
async function processCountsByProject(
  tx: Tx | typeof db,
  activeIds: string[],
  day: string,
) {
  const process = s.npiProcessRecords
  const processCounts = activeIds.length
    ? await tx
        .select({
          programId: process.programId,
          open: sql<number>`count(*)::int`,
          overdue: sql<number>`count(*) filter (where ${process.dueDate} < ${day})::int`,
          rework: sql<number>`count(*) filter (where ${process.status} = 'rework')::int`,
        })
        .from(process)
        .where(
          and(
            inArray(process.programId, activeIds),
            sql`${process.status} not in ('completed','voided')`,
          ),
        )
        .groupBy(process.programId)
    : []
  return new Map(
    processCounts.map(({ programId, ...counts }) => [programId, counts]),
  )
}
async function historyFor(tx: Tx | typeof db, programId: string) {
  const history = await tx
    .select({ history: s.npiPromiseHistory, actorName: users.name })
    .from(s.npiPromiseHistory)
    .innerJoin(users, eq(users.id, s.npiPromiseHistory.changedBy))
    .where(eq(s.npiPromiseHistory.programId, programId))
    .orderBy(asc(s.npiPromiseHistory.changedAt))
  return history.map((h) => ({ ...h.history, actorName: h.actorName }))
}
export async function projectPromiseHistory(userId: string, id: string) {
  return db.transaction(
    async (tx) => {
      await loadProject(tx, id, await getActor(userId, tx))
      return historyFor(tx, id)
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}
async function projectChangeCounts(tx: Tx | typeof db, ids: string[]) {
  const h = s.npiPromiseHistory
  const rows = ids.length
    ? await tx
        .select({ objectId: h.objectId, count: sql<number>`count(*)::int` })
        .from(h)
        .where(
          and(
            inArray(h.programId, ids),
            sql`${h.oldCommittedDate} is not null and ${h.oldCommittedDate} <> ${h.newCommittedDate}`,
          ),
        )
        .groupBy(h.objectId)
    : []
  return new Map(rows.map((r) => [r.objectId, r.count]))
}
async function detailFor(tx: Tx | typeof db, p: Project, compact = false) {
  const [program] = await tx
    .select()
    .from(projectRecords)
    .where(eq(projectRecords.id, p.programId))
  const rows = await tx
    .select(trackingSelection)
    .from(s.npiTrackingItems)
    .innerJoin(users, eq(users.id, s.npiTrackingItems.ownerId))
    .leftJoin(s.npiBomItems, eq(s.npiBomItems.id, s.npiTrackingItems.bomItemId))
    .leftJoin(s.npiBomImports, eq(s.npiBomImports.id, s.npiBomItems.importId))
    .where(eq(s.npiTrackingItems.programId, p.programId))
    .orderBy(asc(s.npiTrackingItems.createdAt), asc(s.npiTrackingItems.name))
  const history = compact ? [] : await historyFor(tx, p.programId)
  const changeCounts = compact
    ? await projectChangeCounts(tx, [p.programId])
    : promiseChangeCounts(history)
  const imports = await tx
    .select({
      id: s.npiBomImports.id,
      versionNo: s.npiBomImports.versionNo,
      rowCount: s.npiBomImports.rowCount,
      maxLevel: s.npiBomImports.maxLevel,
      mother: s.npiBomImports.mother,
      sourceName: s.npiBomImports.sourceName,
      createdAt: s.npiBomImports.createdAt,
    })
    .from(s.npiBomImports)
    .where(eq(s.npiBomImports.programId, p.programId))
    .orderBy(desc(s.npiBomImports.versionNo))
  const [plan] = await tx
    .select()
    .from(s.npiManufacturingPlan)
    .where(eq(s.npiManufacturingPlan.programId, p.programId))
  const issueRows = await tx
    .select({
      severity: s.npiIssues.severity,
      state: s.npiIssues.state,
      targetDate: s.npiIssues.targetDate,
    })
    .from(s.npiIssues)
    .where(eq(s.npiIssues.programId, p.programId))
  const snapshot = projectSnapshot(
    p,
    rows,
    changeCounts,
    issueRows,
    imports.find((i) => i.id === p.activeBomImportId)?.rowCount || 0,
    readProjectProfile(program).motorCode,
    await tx
      .select()
      .from(s.npiLifecycleRecords)
      .where(eq(s.npiLifecycleRecords.programId, p.programId))
      .orderBy(
        desc(s.npiLifecycleRecords.createdAt),
        desc(s.npiLifecycleRecords.id),
      ),
  )
  return {
    ...p,
    id: p.programId,
    name: program?.name ?? '',
    code: program?.code ?? '',
    profile: readProjectProfile(program),
    createdBy: program?.createdBy || null,
    ...snapshot,
    imports,
    plan,
    history,
    events: compact
      ? []
      : await tx
          .select()
          .from(s.npiEvents)
          .where(eq(s.npiEvents.programId, p.programId))
          .orderBy(desc(s.npiEvents.createdAt))
          .limit(100),
  }
}
export async function projectDetail(
  userId: string,
  id: string,
  compact = false,
) {
  return db.transaction(
    async (tx) => {
      const a = await getActor(userId, tx)
      const p = await loadProject(tx, id, a)
      const detail = await detailFor(tx, p, compact)
      const processSummary =
        compact && p.currentNpiStage !== 'completed'
          ? (await processCountsByProject(tx, [id], today())).get(id)
          : undefined
      return { ...detail, processSummary }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}
export async function dashboard(
  userId: string,
  options: { include?: string; ids?: string } = {},
) {
  const full = options.include === 'items'
  const allTodos = options.include === 'todos'
  const selected = options.ids?.split(',').map((id) => uuidValue(id))
  if (selected && selected.length > 100)
    throw new NpiError('VALIDATION_ERROR', '每批最多读取100个项目')

  return db.transaction(
    async (tx) => {
      const actor = await getActor(userId, tx)
      if (actor.role === 'procurement' || actor.role === 'process')
        return denied()
      const scope = await tx
        .select({
          project: s.npiProjects,
          program: {
            id: projectRecords.id,
            name: projectRecords.name,
            code: projectRecords.code,
            customer: projectRecords.customer,
            description: projectRecords.description,
            attributes: projectRecords.attributes,
          },
        })
        .from(s.npiProjects)
        .innerJoin(
          projectRecords,
          eq(projectRecords.id, s.npiProjects.programId),
        )
        .where(
          and(
            isNull(s.npiProjects.deletedAt),
            selected ? inArray(s.npiProjects.programId, selected) : undefined,
            ['admin', 'supervisor'].includes(actor.role)
              ? undefined
              : or(
                  inArray(s.npiProjects.technicalOwnerId, [
                    ...new Set([actor.id, ...(actor.collaboratorIds || [])]),
                  ]),
                  inArray(s.npiProjects.manufacturingOwnerId, [
                    ...new Set([actor.id, ...(actor.collaboratorIds || [])]),
                  ]),
                ),
          ),
        )
      const visible = scope.map((r) => r.project)
      const programRows = scope.map((r) => r.program)
      const ids = visible.map((p) => p.programId)
      const day = today(),
        { start, end } = businessDayRange(day)
      const processRecords = ids.length
        ? await tx
            .select()
            .from(s.npiLifecycleRecords)
            .where(inArray(s.npiLifecycleRecords.programId, ids))
            .orderBy(
              desc(s.npiLifecycleRecords.createdAt),
              desc(s.npiLifecycleRecords.id),
            )
        : []
      const processesByProject = groupByProject(
        processRecords,
        (r) => r.programId,
      )
      const activeIds = visible
        .filter((p) => p.currentNpiStage !== 'completed')
        .map((p) => p.programId)
      const processById = await processCountsByProject(tx, activeIds, day)
      const overview = groupByProject(
        full ? [] : await overviewItems(tx, ids, day),
        (r) => r.programId,
      )
      const trackingRows =
        full && ids.length
          ? await tx
              .select(trackingSelection)
              .from(s.npiTrackingItems)
              .innerJoin(users, eq(users.id, s.npiTrackingItems.ownerId))
              .leftJoin(
                s.npiBomItems,
                eq(s.npiBomItems.id, s.npiTrackingItems.bomItemId),
              )
              .leftJoin(
                s.npiBomImports,
                eq(s.npiBomImports.id, s.npiBomItems.importId),
              )
              .where(inArray(s.npiTrackingItems.programId, ids))
              .orderBy(
                asc(s.npiTrackingItems.createdAt),
                asc(s.npiTrackingItems.name),
              )
          : []
      const changeCounts = await projectChangeCounts(tx, full ? ids : [])
      const historyRows = ids.length
        ? await tx
            .select({ history: s.npiPromiseHistory, actorName: users.name })
            .from(s.npiPromiseHistory)
            .innerJoin(users, eq(users.id, s.npiPromiseHistory.changedBy))
            .where(
              and(
                inArray(s.npiPromiseHistory.programId, ids),
                gte(s.npiPromiseHistory.changedAt, start),
                lt(s.npiPromiseHistory.changedAt, end),
              ),
            )
            .orderBy(asc(s.npiPromiseHistory.changedAt))
        : []
      const importRows = ids.length
        ? await tx
            .select({
              programId: s.npiBomImports.programId,
              id: s.npiBomImports.id,
              versionNo: s.npiBomImports.versionNo,
              rowCount: s.npiBomImports.rowCount,
              sourceName: s.npiBomImports.sourceName,
            })
            .from(s.npiBomImports)
            .where(inArray(s.npiBomImports.programId, ids))
            .orderBy(desc(s.npiBomImports.versionNo))
        : []
      const issueRows = ids.length
        ? await tx
            .select({
              programId: s.npiIssues.programId,
              severity: s.npiIssues.severity,
              state: s.npiIssues.state,
              targetDate: s.npiIssues.targetDate,
            })
            .from(s.npiIssues)
            .where(inArray(s.npiIssues.programId, ids))
        : []
      const programMap = new Map(programRows.map((p) => [p.id, p]))
      const rowsByProject = groupByProject(
        trackingRows,
        (r) => r.item.programId,
      )
      const importsByProject = groupByProject(importRows, (r) => r.programId)
      const issuesByProject = groupByProject(issueRows, (r) => r.programId)
      const historyByProject = groupByProject(
        historyRows,
        (r) => r.history.programId,
      )
      const byProject = new Map<string, OverviewItem[]>()
      const projects = visible.map((p) => {
        const id = p.programId
        const program = programMap.get(id)!
        const profile = readProjectProfile(program)
        const imports = (importsByProject.get(id) || []).map(
          ({ id, versionNo, rowCount, sourceName }) => ({
            id,
            versionNo,
            rowCount,
            sourceName,
          }),
        )
        const items = full
          ? fullItems(
              p,
              rowsByProject.get(id) || [],
              changeCounts,
              profile.motorCode,
              day,
            )
          : undefined
        const tasks = items ?? overview.get(id) ?? []
        byProject.set(id, tasks)
        const indicators = projectIndicators(
          p,
          tasks,
          issuesByProject.get(id) || [],
          imports.find((i) => i.id === p.activeBomImportId)?.rowCount || 0,
          processesByProject.get(id) || [],
          day,
        )
        const delivery = deliveryStats(
          tasks.filter(
            (i) => isDeliveryTask(i) && i.bomReference?.current !== false,
          ),
          indicators.untrackedBomCount,
          p.manufacturingOwnerId,
        )
        const pending =
          p.currentNpiStage === 'completed'
            ? []
            : tasks.filter(
                (i) =>
                  (i.trackingEnabled || i.affectsKit) &&
                  (i.status === 'pending_reply' || i.status === 'overdue'),
              )
        const todos = pending
          .sort(
            (a, b) =>
              a.requiredDate.localeCompare(b.requiredDate) ||
              a.id.localeCompare(b.id),
          )
          .slice(0, allTodos ? undefined : 5)
          .map(
            ({
              id,
              name,
              ownerName,
              status,
              requiredDate,
              currentCommittedDate,
            }) => ({
              id,
              name,
              ownerName,
              status,
              requiredDate,
              currentCommittedDate,
            }),
          )
        return {
          ...p,
          id,
          name: program.name,
          code: program.code,
          profile,
          imports,
          ...indicators,
          ...(processById.has(id)
            ? { processSummary: processById.get(id) }
            : {}),
          completion: projectCompletion({
            items: tasks,
            prototypeRequiredDate: p.prototypeRequiredDate,
          }),
          delivery,
          todoCount: pending.length,
          todos,
          items,
        }
      })
      const todayEvents = visible.length
        ? await tx
            .select({
              id: s.npiEvents.id,
              programId: s.npiEvents.programId,
              objectId: s.npiEvents.objectId,
              action: s.npiEvents.action,
              detail: s.npiEvents.detail,
              createdAt: s.npiEvents.createdAt,
              actorName: users.name,
            })
            .from(s.npiEvents)
            .innerJoin(users, eq(users.id, s.npiEvents.actorId))
            .where(
              and(
                inArray(
                  s.npiEvents.programId,
                  visible.map((p) => p.programId),
                ),
                inArray(s.npiEvents.action, [
                  'COMPLETED',
                  'TRACKING_CHANGED',
                  'BOM_TRACKING_RETIRED',
                ]),
                gte(s.npiEvents.createdAt, start),
                lt(s.npiEvents.createdAt, end),
              ),
            )
            .orderBy(asc(s.npiEvents.createdAt))
        : []

      const order = ['overdue', 'risk', 'pending_reply', 'normal', 'completed']
      projects.sort(
        (a, b) => order.indexOf(a.riskStatus) - order.indexOf(b.riskStatus),
      )
      const activityProjects = projects.map((p) => ({
        id: p.id,
        name: p.name,
        code: p.code,
        currentNpiStage: p.currentNpiStage,
        items: byProject.get(p.id)!,
        history: (historyByProject.get(p.id) || []).map((r) => ({
          ...r.history,
          actorName: r.actorName,
        })),
      }))
      if (!allTodos) {
        const preview = new Set(
          projects
            .flatMap((p) => p.todos)
            .sort(
              (a, b) =>
                a.requiredDate.localeCompare(b.requiredDate) ||
                a.id.localeCompare(b.id),
            )
            .slice(0, 5)
            .map((i) => i.id),
        )
        for (const p of projects)
          p.todos = p.todos.filter((t) => preview.has(t.id))
      }
      return {
        projects,
        todayActivity: todayActivity(activityProjects, todayEvents, day),
        metrics: dashboardMetrics(projects, day),
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}
export async function procurement(userId: string) {
  return personalMaterials(userId, false)
}
export async function assignedMaterials(userId: string) {
  return personalMaterials(userId, true)
}
async function personalMaterials(
  userId: string,
  assigned: boolean,
  quick = false,
) {
  return db.transaction(
    async (tx) => {
      const actor = await getActor(userId, tx)
      if (actor.role === 'process') return denied()
      if (
        quick &&
        ![
          'admin',
          ...(assigned ? ['technical', 'manufacturing'] : ['procurement']),
        ].includes(actor.role)
      )
        return denied()
      if (
        assigned &&
        !['technical', 'manufacturing'].includes(actor.role) &&
        !(quick && actor.role === 'admin')
      )
        return denied()
      const types = assigned ? ['material', 'other', 'assembly'] : ['purchase']
      const rows = await tx
        .select({
          item: s.npiTrackingItems,
          ownerName: users.name,
          projectName: projectRecords.name,
          motorModel: s.npiProjects.motorModel,
          projectCode: projectRecords.code,
          projectAttributes: projectRecords.attributes,
          currentNpiStage: s.npiProjects.currentNpiStage,
          activeBomImportId: s.npiProjects.activeBomImportId,
          bomImportId: s.npiBomItems.importId,
          bomRow: s.npiBomItems.row,
          bomVersionNo: s.npiBomImports.versionNo,
        })
        .from(s.npiTrackingItems)
        .innerJoin(users, eq(users.id, s.npiTrackingItems.ownerId))
        .innerJoin(
          projectRecords,
          eq(projectRecords.id, s.npiTrackingItems.programId),
        )
        .innerJoin(
          s.npiProjects,
          eq(s.npiProjects.programId, projectRecords.id),
        )
        .leftJoin(
          s.npiBomItems,
          eq(s.npiBomItems.id, s.npiTrackingItems.bomItemId),
        )
        .leftJoin(
          s.npiBomImports,
          eq(s.npiBomImports.id, s.npiBomItems.importId),
        )
        .where(
          and(
            quick && actor.role === 'admin'
              ? undefined
              : inArray(s.npiTrackingItems.ownerId, [
                  ...new Set([actor.id, ...(actor.collaboratorIds || [])]),
                ]),
            isNull(s.npiProjects.deletedAt),
            inArray(s.npiTrackingItems.trackingType, types),
          ),
        )
      const history = await tx
        .select({
          objectId: s.npiPromiseHistory.objectId,
          oldCommittedDate: s.npiPromiseHistory.oldCommittedDate,
          newCommittedDate: s.npiPromiseHistory.newCommittedDate,
        })
        .from(s.npiPromiseHistory)
        .innerJoin(
          s.npiTrackingItems,
          eq(s.npiTrackingItems.id, s.npiPromiseHistory.objectId),
        )
        .where(
          and(
            quick && actor.role === 'admin'
              ? undefined
              : inArray(s.npiTrackingItems.ownerId, [
                  ...new Set([actor.id, ...(actor.collaboratorIds || [])]),
                ]),
            inArray(s.npiTrackingItems.trackingType, types),
          ),
        )
      const counts = promiseChangeCounts(history)
      return {
        actorId: actor.id,
        today: today(),
        items: rows
          .filter((r) => r.item.trackingEnabled || r.item.affectsKit)
          .map((r) => ({
            ...r.item,
            motorCode:
              r.item.sourceType === 'WHOLE_MACHINE'
                ? readProjectProfile({
                    attributes: r.projectAttributes,
                    customer: null,
                    description: null,
                  }).motorCode
                : '',
            bomReference:
              r.bomRow && r.bomVersionNo
                ? {
                    materialCode: r.bomRow.materialCode,
                    rowNo: r.bomRow.rowNo,
                    versionNo: r.bomVersionNo,
                    current: r.bomImportId === r.activeBomImportId,
                  }
                : null,
            ownerName: r.ownerName,
            projectName: r.projectName,
            motorModel: r.motorModel,
            projectCode: r.projectCode,
            currentNpiStage: r.currentNpiStage,
            status: itemStatus(r.item),
            changeCount: counts.get(r.item.id) || 0,
          })),
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}
export async function quickReplyItems(
  userId: string,
  input: Record<string, string | undefined>,
) {
  if (!['manufacturing', 'procurement'].includes(input.kind || ''))
    throw new NpiError('VALIDATION_ERROR', '请选择生产或采购部件')
  const projectId = input.projectId ? uuidValue(input.projectId) : null
  const result = await personalMaterials(
    userId,
    input.kind === 'manufacturing',
    true,
  )
  return {
    ...result,
    items: result.items.filter(
      (item) =>
        (!projectId || item.programId === projectId) &&
        !item.actualCompleteDate &&
        item.currentNpiStage !== 'completed',
    ),
  }
}
export async function trackingHistory(userId: string, id: string) {
  return db.transaction(
    async (tx) => {
      const actor = await getActor(userId, tx)
      const [item] = await tx
        .select()
        .from(s.npiTrackingItems)
        .where(eq(s.npiTrackingItems.id, uuidValue(id)))
      if (!item)
        throw new NpiError('TRACKING_ITEM_NOT_FOUND', '跟踪项不存在', 404)
      const [visibleProject] = await tx
        .select({
          deletedAt: s.npiProjects.deletedAt,
          attributes: projectRecords.attributes,
        })
        .from(s.npiProjects)
        .innerJoin(
          projectRecords,
          eq(projectRecords.id, s.npiProjects.programId),
        )
        .where(eq(s.npiProjects.programId, item.programId))
      if (!visibleProject || visibleProject.deletedAt)
        throw new NpiError('PROGRAM_NOT_FOUND', '项目不存在或已移入回收站', 404)
      if (actor.role === 'procurement') {
        if (item.trackingType !== 'purchase' || !ownsWork(actor, item.ownerId))
          return denied()
      } else if (!(
        ownsWork(actor, item.ownerId) &&
        ['material', 'other', 'assembly'].includes(item.trackingType) &&
        ['technical', 'manufacturing'].includes(actor.role)
      ))
        await loadProject(tx, item.programId, actor)
      const [bom] = item.bomItemId
        ? await tx
            .select({
              row: s.npiBomItems.row,
              versionNo: s.npiBomImports.versionNo,
              importId: s.npiBomItems.importId,
              activeId: s.npiProjects.activeBomImportId,
            })
            .from(s.npiBomItems)
            .innerJoin(
              s.npiBomImports,
              eq(s.npiBomImports.id, s.npiBomItems.importId),
            )
            .innerJoin(
              s.npiProjects,
              eq(s.npiProjects.programId, s.npiBomImports.programId),
            )
            .where(
              and(
                eq(s.npiBomItems.id, item.bomItemId),
                eq(s.npiBomImports.programId, item.programId),
              ),
            )
        : []
      const records = await tx
        .select({ history: s.npiPromiseHistory, actorName: users.name })
        .from(s.npiPromiseHistory)
        .leftJoin(users, eq(users.id, s.npiPromiseHistory.changedBy))
        .where(
          and(
            eq(s.npiPromiseHistory.objectId, item.id),
            eq(s.npiPromiseHistory.programId, item.programId),
          ),
        )
        .orderBy(
          asc(s.npiPromiseHistory.changedAt),
          asc(s.npiPromiseHistory.id),
        )
      const history = records.map(({ history: h, actorName }) => ({
        id: h.id,
        oldCommittedDate: h.oldCommittedDate,
        newCommittedDate: h.newCommittedDate,
        reason: h.reason,
        changedAt: h.changedAt,
        actorName: actorName || '系统用户',
      }))
      let bomChange: {
        type: string
        before: {
          code: string
          name: string
          specification: string
          qty: string
          unit: string
        }
        after: {
          code: string
          name: string
          specification: string
          qty: string
          unit: string
        } | null
      } | null = null
      if (bom && bom.activeId && bom.importId !== bom.activeId) {
        const entries = await tx
          .select()
          .from(s.npiBomItems)
          .where(inArray(s.npiBomItems.importId, [bom.importId, bom.activeId]))
        const change = bomDiff(
          entries.filter((r) => r.importId === bom.importId).map((r) => r.row),
          entries.filter((r) => r.importId === bom.activeId).map((r) => r.row),
        ).find((d) => d.before?.id === item.bomItemId)
        const brief = (r: BomRow) => ({
          code: r.materialCode,
          name: r.materialName,
          specification: r.specification,
          qty: r.qty,
          unit: r.unit,
        })
        if (change?.before)
          bomChange = {
            type: change.type,
            before: brief(change.before),
            after: change.after ? brief(change.after) : null,
          }
      }
      return {
        bomChange,
        item: {
          id: item.id,
          name: item.name,
          sourceType: item.sourceType,
          motorCode:
            item.sourceType === 'WHOLE_MACHINE'
              ? readProjectProfile({
                  attributes: visibleProject.attributes,
                  customer: null,
                  description: null,
                }).motorCode
              : '',
          bomReference: bom
            ? {
                materialCode: bom.row.materialCode,
                rowNo: bom.row.rowNo,
                versionNo: bom.versionNo,
                current: bom.importId === bom.activeId,
              }
            : null,
          firstCommittedDate: item.firstCommittedDate,
          currentCommittedDate: item.currentCommittedDate,
          changeCount:
            promiseChangeCounts(records.map((r) => r.history)).get(item.id) ||
            0,
        },
        history,
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}
export type TrackingHistory = Awaited<ReturnType<typeof trackingHistory>>

export async function addExternal(
  userId: string,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const a = await getActor(userId, tx, true)
    await loadProject(tx, id, a, true)
    if (
      input.category !== undefined &&
      !['material', 'tooling'].includes(String(input.category))
    )
      throw new NpiError('VALIDATION_ERROR', '请选择零件或工装明细')
    const type =
      input.trackingType === undefined ? 'purchase' : input.trackingType
    if (
      typeof type !== 'string' ||
      !['purchase', 'material', 'other'].includes(type)
    )
      throw new NpiError(
        'VALIDATION_ERROR',
        '物料类型须为BOM外采购件、临时样机件或其他物料',
      )
    const requestId =
      input.requestId === undefined
        ? undefined
        : uuidValue(input.requestId).toLowerCase()
    const values = {
      programId: id.toLowerCase(),
      sourceType: input.category === 'tooling' ? 'TOOLING' : 'EXTERNAL',
      trackingType: type,
      name: textValue(input.name, '物料名称'),
      specification: textValue(input.specification, '规格', 1000, true),
      qty: quantity(input.qty),
      unit: textValue(input.unit, '单位', 30, true),
      ownerId: uuidValue(input.ownerId).toLowerCase(),
      requiredDate: dateValue(input.requiredDate, '要求日期')!,
      affectsKit: true,
      supplier: textValue(input.supplier, '供应商', 255, true),
      remark: textValue(input.remark, '备注', 2000, true),
    }
    const payloadHash = createHash('sha256')
      .update(JSON.stringify(values))
      .digest('hex')
    // loadProject(edit=true) holds the project lock for both lookup and insert.
    // The retry key belongs to this actor and project; identical new requests may still create new material.
    if (requestId) {
      const [existing] = await tx
        .select()
        .from(s.npiEvents)
        .where(
          and(
            eq(s.npiEvents.programId, id),
            eq(s.npiEvents.actorId, a.id),
            eq(s.npiEvents.action, 'EXTERNAL_CREATED'),
            sql`${s.npiEvents.detail}->>'requestId' = ${requestId}`,
          ),
        )
        .limit(1)
      if (existing) {
        if (
          (existing.detail as { payloadHash?: unknown }).payloadHash !==
          payloadHash
        )
          throw new NpiError(
            'VERSION_CONFLICT',
            '此提交编号已用于不同的物料内容，请核对原记录',
            409,
          )
        const [saved] = await tx
          .select()
          .from(s.npiTrackingItems)
          .where(
            and(
              eq(s.npiTrackingItems.id, existing.objectId),
              eq(s.npiTrackingItems.programId, id),
              inArray(s.npiTrackingItems.sourceType, ['EXTERNAL', 'TOOLING']),
            ),
          )
          .limit(1)
        if (!saved)
          throw new NpiError(
            'VERSION_CONFLICT',
            '原物料记录不可用，请联系项目负责人核对，勿重新创建',
            409,
          )
        return { ...saved, status: itemStatus(saved) }
      }
    }
    await owner(
      tx,
      values.ownerId,
      type === 'purchase' ? ['procurement'] : ['manufacturing', 'technical'],
    )
    const [item] = await tx
      .insert(s.npiTrackingItems)
      .values(values)
      .returning()
    if (!item) throw new Error('Item creation failed')
    await event(tx, a, id, item.id, 'EXTERNAL_CREATED', {
      name: item.name,
      ownerId: item.ownerId,
      trackingType: item.trackingType,
      ...(requestId ? { requestId, payloadHash } : {}),
    })
    return { ...item, status: itemStatus(item) }
  })
}
async function editableItem(
  tx: Tx,
  userId: string,
  itemId: string,
  allowCompletionRetry = false,
) {
  const a = await getActor(userId, tx, true)
  uuidValue(itemId)
  const [lookup] = await tx
    .select()
    .from(s.npiTrackingItems)
    .where(eq(s.npiTrackingItems.id, itemId))
  if (!lookup)
    throw new NpiError('TRACKING_ITEM_NOT_FOUND', '跟踪项不存在', 404)
  const [p] = await tx
    .select()
    .from(s.npiProjects)
    .where(eq(s.npiProjects.programId, lookup.programId))
    .for('update')
  if (!p || p.deletedAt)
    throw new NpiError('PROGRAM_NOT_FOUND', '项目不存在或已移入回收站', 404)
  const [item] = await tx
    .select()
    .from(s.npiTrackingItems)
    .where(eq(s.npiTrackingItems.id, itemId))
    .for('update')
  if (!item) throw new NpiError('TRACKING_ITEM_NOT_FOUND', '跟踪项不存在', 404)
  if (!(
    a.role === 'admin' ||
    (ownsWork(a, item.ownerId) &&
      (item.trackingType === 'purchase'
        ? a.role === 'procurement'
        : ['manufacturing', 'technical'].includes(a.role)))
  ))
    return denied()
  if (
    item.sourceType === 'LEGACY_NODE' ||
    item.sourceType === 'MANUFACTURING' ||
    (!item.trackingEnabled && !item.affectsKit)
  )
    throw new NpiError(
      'INVALID_STATE_TRANSITION',
      '已停止跟踪，请联系项目负责人复核',
      400,
    )
  if (p.currentNpiStage === 'completed' && !allowCompletionRetry)
    throw new NpiError('INVALID_STATE_TRANSITION', '已完成项目为只读', 400)
  // Every reply path must honor the same BOM baseline. Otherwise an old
  // single-item dialog can complete a changed part and hide its pending review.
  // Finished records remain available for the existing idempotent completion
  // retry; writeCompletion still rejects any different actual date.
  if (item.bomItemId && !item.actualCompleteDate) {
    const [bom] = await tx
      .select({ importId: s.npiBomItems.importId })
      .from(s.npiBomItems)
      .where(eq(s.npiBomItems.id, item.bomItemId))
    if (!bom || bom.importId !== p.activeBomImportId)
      throw new NpiError(
        'BOM_REVIEW_REQUIRED',
        `${item.name}的BOM已换版，请先由项目负责人复核`,
        409,
      )
  }
  return { a, item, p }
}
async function writePromise(
  tx: Tx,
  a: Actor,
  item: Track,
  input: Record<string, unknown>,
) {
  const change = promiseChange(item, {
    committedDate: input.committedDate,
    reason: input.reason,
    expectedVersion: input.expectedVersion,
  })
  if (!change) {
    const supplier =
      input.supplier === undefined
        ? item.supplier
        : textValue(input.supplier, '供应商', 255, true)
    const remark =
      input.remark === undefined
        ? item.remark
        : textValue(input.remark, '备注', 2000, true)
    if (supplier === item.supplier && remark === item.remark) return item
    if (item.actualCompleteDate)
      throw new NpiError('INVALID_STATE_TRANSITION', '已完成项不能修改', 400)
    const [updatedDetails] = await tx
      .update(s.npiTrackingItems)
      .set({ supplier, remark, version: item.version + 1 })
      .where(eq(s.npiTrackingItems.id, item.id))
      .returning()
    if (!updatedDetails) throw new Error('Item update failed')
    await event(tx, a, item.programId, item.id, 'DETAILS_UPDATED', {
      before: { supplier: item.supplier, remark: item.remark },
      after: { supplier, remark },
    })
    return updatedDetails
  }
  const [updated] = await tx
    .update(s.npiTrackingItems)
    .set({
      firstCommittedDate: change.firstCommittedDate,
      currentCommittedDate: change.currentCommittedDate,
      version: item.version + 1,
      supplier:
        input.supplier === undefined
          ? item.supplier
          : textValue(input.supplier, '供应商', 255, true),
      remark:
        input.remark === undefined
          ? item.remark
          : textValue(input.remark, '备注', 2000, true),
    })
    .where(eq(s.npiTrackingItems.id, item.id))
    .returning()
  await tx.insert(s.npiPromiseHistory).values({
    programId: item.programId,
    objectId: item.id,
    objectType:
      item.sourceType === 'MANUFACTURING'
        ? 'MANUFACTURING_NODE'
        : 'TRACKING_ITEM',
    oldCommittedDate: change.oldCommittedDate,
    newCommittedDate: change.currentCommittedDate,
    reason: change.reason,
    changedBy: a.id,
  })
  await event(tx, a, item.programId, item.id, 'PROMISE_CHANGED', change)
  return updated!
}
export async function updatePromise(
  userId: string,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const { a, item } = await editableItem(tx, userId, id)
    const result = await writePromise(tx, a, item, input)
    if (result.version !== item.version && item.manufacturingPlanId)
      await tx
        .update(s.npiManufacturingPlan)
        .set({
          version: sql`${s.npiManufacturingPlan.version} + 1`,
          updatedBy: a.id,
        })
        .where(eq(s.npiManufacturingPlan.id, item.manufacturingPlanId))
    const history = await tx
      .select({
        objectId: s.npiPromiseHistory.objectId,
        oldCommittedDate: s.npiPromiseHistory.oldCommittedDate,
        newCommittedDate: s.npiPromiseHistory.newCommittedDate,
      })
      .from(s.npiPromiseHistory)
      .where(
        and(
          eq(s.npiPromiseHistory.objectId, item.id),
          eq(s.npiPromiseHistory.programId, item.programId),
        ),
      )
    return {
      ...result,
      status: itemStatus(result),
      changeCount: promiseChangeCounts(history).get(item.id) || 0,
    }
  })
}
async function managedTracking(
  tx: Tx,
  userId: string,
  id: string,
  edit: true | 'plan' = true,
) {
  const a = await getActor(userId, tx, true)
  uuidValue(id)
  const [lookup] = await tx
    .select()
    .from(s.npiTrackingItems)
    .where(eq(s.npiTrackingItems.id, id))
  if (!lookup)
    throw new NpiError('TRACKING_ITEM_NOT_FOUND', '跟踪项不存在', 404)
  const p = await loadProject(tx, lookup.programId, a, edit)
  const [item] = await tx
    .select()
    .from(s.npiTrackingItems)
    .where(eq(s.npiTrackingItems.id, id))
    .for('update')
  if (!item) throw new NpiError('TRACKING_ITEM_NOT_FOUND', '跟踪项不存在', 404)
  if (
    item.sourceType === 'LEGACY_NODE' ||
    item.sourceType === 'MANUFACTURING' ||
    (!item.trackingEnabled && !item.affectsKit)
  )
    throw new NpiError(
      'INVALID_STATE_TRANSITION',
      '已停止跟踪，请先进行换版复核',
      400,
    )
  return { a, p, item }
}
const adjustmentReason = (input: Record<string, unknown>) => {
  const reason = textValue(input.reason, '调整原因', 2000, true)
  if (!reason)
    throw new NpiError('ADJUSTMENT_REASON_REQUIRED', '调整必须填写原因', 400)
  return reason
}
async function advancePlan(tx: Tx, item: Track, a: Actor) {
  if (item.manufacturingPlanId)
    await tx
      .update(s.npiManufacturingPlan)
      .set({
        version: sql`${s.npiManufacturingPlan.version} + 1`,
        updatedBy: a.id,
      })
      .where(eq(s.npiManufacturingPlan.id, item.manufacturingPlanId))
}
export async function adjustTrackingPlan(
  userId: string,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const { a, p, item } = await managedTracking(tx, userId, id, 'plan')
    versionCheck(item.version, input.expectedVersion)
    const reason = adjustmentReason(input)
    if (item.actualCompleteDate)
      throw new NpiError(
        'INVALID_STATE_TRANSITION',
        '已完成项不可调整计划，请使用实际日期更正',
        400,
      )
    const requiredDate =
      input.requiredDate === undefined
        ? item.requiredDate
        : dateValue(input.requiredDate, '要求日期')!
    const nextOwnerId =
      input.ownerId === undefined ? item.ownerId : uuidValue(input.ownerId)
    if (item.sourceType === 'LEGACY_NODE')
      throw new NpiError('VALIDATION_ERROR', '旧节点已归档，只能查看历史')
    const nextOwner =
      nextOwnerId === item.ownerId
        ? null
        : await owner(
            tx,
            nextOwnerId,
            item.trackingType === 'purchase'
              ? ['procurement']
              : ['technical', 'manufacturing'],
          )
    if (requiredDate === item.requiredDate && nextOwnerId === item.ownerId)
      return { ...item, status: itemStatus(item) }
    const [previousOwner] = await tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, item.ownerId))
    const [updated] = await tx
      .update(s.npiTrackingItems)
      .set({ requiredDate, ownerId: nextOwnerId, version: item.version + 1 })
      .where(eq(s.npiTrackingItems.id, item.id))
      .returning()
    await advancePlan(tx, item, a)
    await event(tx, a, item.programId, item.id, 'TRACKING_PLAN_ADJUSTED', {
      reason,
      actorName: a.name,
      itemName: item.name,
      before: {
        requiredDate: item.requiredDate,
        ownerId: item.ownerId,
        ownerName: previousOwner?.name || item.ownerId,
      },
      after: {
        requiredDate,
        ownerId: nextOwnerId,
        ownerName: nextOwner?.name || previousOwner?.name || nextOwnerId,
      },
    })
    return { ...updated!, status: itemStatus(updated!) }
  })
}
export async function correctCompletion(
  userId: string,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const { a, item } = await managedTracking(tx, userId, id)
    versionCheck(item.version, input.expectedVersion)
    const reason = adjustmentReason(input)
    if (!item.actualCompleteDate)
      throw new NpiError(
        'INVALID_STATE_TRANSITION',
        '尚未确认完成，请先由责任人确认完成',
        400,
      )
    const actualCompleteDate = dateValue(
      input.actualCompleteDate,
      '实际完成日期',
    )!
    if (actualCompleteDate > today())
      throw new NpiError('VALIDATION_ERROR', '实际完成日期不能在未来')
    if (actualCompleteDate === item.actualCompleteDate)
      return { ...item, status: itemStatus(item) }
    const [updated] = await tx
      .update(s.npiTrackingItems)
      .set({ actualCompleteDate, version: item.version + 1 })
      .where(eq(s.npiTrackingItems.id, item.id))
      .returning()
    await advancePlan(tx, item, a)
    await event(tx, a, item.programId, item.id, 'COMPLETION_CORRECTED', {
      reason,
      actorName: a.name,
      itemName: item.name,
      before: { actualCompleteDate: item.actualCompleteDate },
      after: { actualCompleteDate },
    })
    return { ...updated!, status: itemStatus(updated!) }
  })
}
async function writeCompletion(
  tx: Tx,
  a: Actor,
  item: Track,
  p: Project,
  input: Record<string, unknown>,
) {
  const date = dateValue(input.actualCompleteDate, '实际完成日期')!
  if (date > today())
    throw new NpiError('VALIDATION_ERROR', '实际完成日期不能在未来')
  if (item.actualCompleteDate === date) return { ...item, status: 'completed' }
  if (p.currentNpiStage === 'completed')
    throw new NpiError('INVALID_STATE_TRANSITION', '已完成项目为只读', 400)
  if (item.actualCompleteDate)
    throw new NpiError(
      'INVALID_STATE_TRANSITION',
      '已完成项不能重复改写实际日期',
      400,
    )
  versionCheck(item.version, input.expectedVersion)
  const [result] = await tx
    .update(s.npiTrackingItems)
    .set({
      actualCompleteDate: date,
      version: item.version + 1,
      remark:
        input.remark === undefined
          ? item.remark
          : textValue(input.remark, '备注', 2000, true),
    })
    .where(eq(s.npiTrackingItems.id, item.id))
    .returning()
  await event(tx, a, item.programId, item.id, 'COMPLETED', {
    actualCompleteDate: date,
    remark: input.remark,
  })
  return { ...result!, status: 'completed' }
}
export async function completeItem(
  userId: string,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const { a, item, p } = await editableItem(tx, userId, id, true)
    const result = await writeCompletion(tx, a, item, p, input)
    if (result.version !== item.version && item.manufacturingPlanId)
      await tx
        .update(s.npiManufacturingPlan)
        .set({
          version: sql`${s.npiManufacturingPlan.version} + 1`,
          updatedBy: a.id,
        })
        .where(eq(s.npiManufacturingPlan.id, item.manufacturingPlanId))
    return { ...result, status: 'completed' }
  })
}
export async function batchReplyMaterials(
  userId: string,
  input: Record<string, unknown>,
) {
  if (!['promise', 'complete'].includes(String(input.operation)))
    throw new NpiError('VALIDATION_ERROR', '请选择回复日期或确认实际完成')
  if (
    !Array.isArray(input.items) ||
    !input.items.length ||
    input.items.length > 50
  )
    throw new NpiError('VALIDATION_ERROR', '每次提交1至50个部件')
  const commonReason = textValue(input.reason, '统一改期原因', 2000, true)
  const changes = input.items
    .map((value: unknown) => {
      if (!value || typeof value !== 'object')
        throw new NpiError('VALIDATION_ERROR', '部件参数无效')
      const row = value as Record<string, unknown>
      return {
        id: uuidValue(row.id),
        expectedVersion: row.expectedVersion,
        date: dateValue(row.date, '回复日期')!,
        reason: textValue(row.reason, '改期原因', 2000, true) || commonReason,
      }
    })
    .sort((a, b) => a.id.localeCompare(b.id))
  if (new Set(changes.map((r) => r.id)).size !== changes.length)
    throw new NpiError('VALIDATION_ERROR', '同一部件不能重复提交')
  return db.transaction(async (tx) => {
    const actor = await getActor(userId, tx, true)
    if (actor.role === 'supervisor') return denied()
    const lookups = await tx
      .select({
        id: s.npiTrackingItems.id,
        projectId: s.npiTrackingItems.programId,
      })
      .from(s.npiTrackingItems)
      .where(
        inArray(
          s.npiTrackingItems.id,
          changes.map((r) => r.id),
        ),
      )
    if (lookups.length !== changes.length)
      throw new NpiError(
        'TRACKING_ITEM_NOT_FOUND',
        '部件已变化，请重新读取后核对',
        404,
      )
    // Lock projects in a stable order before locking items, matching all single-item writes.
    await tx
      .select({ id: s.npiProjects.programId })
      .from(s.npiProjects)
      .where(
        inArray(s.npiProjects.programId, [
          ...new Set(lookups.map((r) => r.projectId)),
        ]),
      )
      .orderBy(asc(s.npiProjects.programId))
      .for('update')
    const results = []
    for (const change of changes) {
      const { a, item, p } = await editableItem(tx, userId, change.id)
      if (item.sourceType === 'MANUFACTURING')
        throw new NpiError('VALIDATION_ERROR', '制造节点请在节点计划中回复')
      if (item.actualCompleteDate)
        throw new NpiError(
          'VERSION_CONFLICT',
          `${item.name}已完成，请重新读取后核对`,
          409,
        )
      versionCheck(item.version, change.expectedVersion)
      try {
        const result =
          input.operation === 'promise'
            ? await writePromise(tx, a, item, {
                expectedVersion: change.expectedVersion,
                committedDate: change.date,
                reason: change.reason,
              })
            : await writeCompletion(tx, a, item, p, {
                expectedVersion: change.expectedVersion,
                actualCompleteDate: change.date,
              })
        results.push({ ...result, status: itemStatus(result) })
      } catch (error) {
        if (error instanceof NpiError)
          throw new NpiError(
            error.code,
            `${item.name}：${error.message}`,
            error.status,
          )
        throw error
      }
    }
    return { actorId: actor.id, items: results }
  })
}
export type QuickReplyItems = Awaited<ReturnType<typeof quickReplyItems>>
export async function manufacturingPlan(
  userId: string,
  id: string,
  _input: Record<string, unknown>,
) {
  const actor = await getActor(userId)
  await loadProject(db, id, actor)
  throw new NpiError(
    'NODE_REPLIES_RETIRED',
    '节点时间回复已取消，请在生产任务中回复具体零部件、工装或整机',
    409,
  )
}
export async function completeManufacturing(
  userId: string,
  id: string,
  _input: Record<string, unknown>,
) {
  const actor = await getActor(userId)
  await loadProject(db, id, actor)
  throw new NpiError(
    'NODE_REPLIES_RETIRED',
    '节点时间回复已取消，请在生产任务中回复具体零部件、工装或整机',
    409,
  )
}
export async function changeStage(
  userId: string,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const a = await getActor(userId, tx, true),
      p = await loadProject(tx, id, a, true)
    if (!canAdvanceStage(a, p))
      throw new NpiError(
        'NPI_PERMISSION_DENIED',
        '仅项目负责人或管理员可以推进阶段',
        403,
      )
    versionCheck(p.version, input.expectedVersion)
    const next = input.currentNpiStage as NpiStage
    if (stages.indexOf(next) !== stages.indexOf(p.currentNpiStage) + 1)
      throw new NpiError('INVALID_STATE_TRANSITION', '请按六阶段顺序推进', 400)
    await requireLifecycleGate(tx, p)
    const changes: Partial<Project> = {
      currentNpiStage: next,
      version: p.version + 1,
    }
    if (next === 'manufacturing') {
      changes.drawingCompleteDate = dateValue(
        input.drawingCompleteDate,
        '图纸完成日期',
      )
      if (changes.drawingCompleteDate! > today())
        throw new NpiError('VALIDATION_ERROR', '图纸完成日期不能在未来')
    }
    if (next === 'completed') {
      const unfinished = await tx
        .select()
        .from(s.npiTrackingItems)
        .where(eq(s.npiTrackingItems.programId, id))
      const snapshot = await detailFor(tx, p, true)
      if (snapshot.bomReviewCount || snapshot.untrackedBomCount)
        throw new NpiError(
          'BOM_REVIEW_REQUIRED',
          '请先完成当前BOM的换版复核，所有零部件均需确认完成',
          409,
        )
      if (
        unfinished.some(
          (i) =>
            (i.affectsKit || i.sourceType === 'WHOLE_MACHINE') &&
            !i.actualCompleteDate,
        )
      )
        throw new NpiError(
          'INVALID_STATE_TRANSITION',
          '所有零部件、工装及整机须先确认完成',
          400,
        )
      await tx
        .update(projectRecords)
        .set({ updatedBy: a.id, updatedAt: new Date() })
        .where(eq(projectRecords.id, id))
    }
    await tx
      .update(s.npiProjects)
      .set(changes)
      .where(eq(s.npiProjects.programId, id))
    await event(tx, a, id, id, 'STAGE_CHANGED', {
      from: p.currentNpiStage,
      to: next,
    })
    return changes
  })
}
export async function createPreview(
  userId: string,
  id: string,
  file: File,
  templateId?: string,
  motherConfirmation?: unknown,
) {
  const a = await getActor(userId)
  const p = await loadProject(db, id, a)
  if (
    !['admin', 'technical'].includes(a.role) ||
    (a.role !== 'admin' && a.id !== p.technicalOwnerId)
  )
    return denied()
  if (!/\.xlsx$/i.test(file.name) || file.size > 5 * 1024 * 1024)
    throw new NpiError('INVALID_BOM_FORMAT', '请上传5MB以内的xlsx文件', 400)
  const templates = await db
    .select()
    .from(s.npiImportTemplates)
    .where(eq(s.npiImportTemplates.enabled, true))
  const bytes = Buffer.from(await file.arrayBuffer())
  const parsed = await previewExcel(
    bytes,
    templates.map((t) => t.config),
    templateId,
  )
  const preview = confirmMother(parsed, motherConfirmation, a)
  if (preview.summary.errors) return { ...preview, previewToken: null }
  const [record] = await db
    .insert(s.npiBomPreviews)
    .values({
      programId: id,
      userId,
      projectVersion: p.version,
      templateId: preview.templateId,
      preview,
      sourceName: file.name,
      sourceBase64: bytes.toString('base64'),
      sourceHash: createHash('sha256').update(bytes).digest('hex'),
      expiresAt: new Date(Date.now() + 30 * 60_000),
    })
    .returning({ id: s.npiBomPreviews.id })
  return { ...preview, previewToken: record!.id }
}
export async function confirmImport(
  userId: string,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const a = await getActor(userId, tx, true)
    const p = await loadProject(tx, id, a, true)
    if (
      a.role !== 'admin' &&
      (a.role !== 'technical' || a.id !== p.technicalOwnerId)
    )
      return denied()
    const [preview] = await tx
      .select()
      .from(s.npiBomPreviews)
      .where(eq(s.npiBomPreviews.id, uuidValue(input.previewToken)))
      .for('update')
    if (!preview || preview.programId !== id || preview.userId !== a.id)
      return denied()
    if (preview.savedAt || preview.discardedAt)
      throw new NpiError(
        'BOM_VERSION_CONFLICT',
        '请从草稿列表重新恢复预览',
        409,
      )
    if (preview.draftSourceId) {
      const [draft] = await tx
        .select()
        .from(s.npiBomPreviews)
        .where(eq(s.npiBomPreviews.id, preview.draftSourceId))
        .for('update')
      if (
        !draft ||
        draft.programId !== id ||
        draft.userId !== a.id ||
        !draft.savedAt ||
        draft.discardedAt ||
        draft.consumedImportId
      )
        throw new NpiError(
          'BOM_VERSION_CONFLICT',
          '草稿已移除或已导入，请刷新列表',
          409,
        )
    }
    if (preview.consumedImportId)
      throw new NpiError(
        'BOM_VERSION_CONFLICT',
        '此预览已导入，请查看导入记录',
        409,
      )
    if (preview.expiresAt.getTime() < Date.now())
      throw new NpiError('BOM_VERSION_CONFLICT', '预览已过期，请重新上传', 409)
    versionCheck(p.version, preview.projectVersion, 'BOM_VERSION_CONFLICT')
    const errors = preview.preview.validation.filter(
      (entry) => entry.severity === 'ERROR',
    )
    if (preview.preview.summary.errors || errors.length) {
      const levelError = errors.find(
        (entry) => entry.code === 'INVALID_LEVEL_SEQUENCE',
      )
      const error = levelError ?? errors[0]
      throw new NpiError(
        levelError ? 'INVALID_LEVEL_SEQUENCE' : 'INVALID_BOM_FORMAT',
        error
          ? `BOM${error.rowNo ? `第${error.rowNo}行` : ''}：${error.message}；请修正文件后重新预览`
          : '预览有错误，不能导入',
        400,
      )
    }
    const [template] = await tx
      .select()
      .from(s.npiImportTemplates)
      .where(eq(s.npiImportTemplates.id, preview.templateId))
    if (!template?.enabled)
      throw new NpiError('INVALID_BOM_FORMAT', '模板已停用，请重新预览', 400)
    const [last] = await tx
      .select({ version: s.npiBomImports.versionNo })
      .from(s.npiBomImports)
      .where(eq(s.npiBomImports.programId, id))
      .orderBy(desc(s.npiBomImports.versionNo))
      .limit(1)
    const [record] = await tx
      .insert(s.npiBomImports)
      .values({
        programId: id,
        versionNo: (last?.version ?? 0) + 1,
        templateId: preview.templateId,
        mother: preview.preview.mother,
        sheetName: preview.preview.sheetName,
        rowCount: preview.preview.summary.rows,
        maxLevel: preview.preview.summary.maxLevel,
        sourceName: preview.sourceName,
        sourceBase64: preview.sourceBase64,
        sourceHash: preview.sourceHash,
        templateSnapshot: preview.preview.templateSnapshot ?? template.config,
        importedBy: a.id,
      })
      .returning({
        id: s.npiBomImports.id,
        versionNo: s.npiBomImports.versionNo,
      })
    if (!record) throw new Error('Import failed')
    for (let i = 0; i < preview.preview.previewRows.length; i += 100)
      await tx.insert(s.npiBomItems).values(
        preview.preview.previewRows.slice(i, i + 100).map((row) => ({
          id: row.id,
          importId: record.id,
          parentId: row.parentId,
          level: row.level,
          materialCode: row.materialCode,
          row,
        })),
      )
    const active = flag(input.activate)
    if (active)
      await carryUnchangedTracking(
        tx,
        id,
        p.activeBomImportId,
        preview.preview.previewRows,
        a.id,
      )
    await tx
      .update(s.npiProjects)
      .set({
        ...(active ? { activeBomImportId: record.id } : {}),
        version: p.version + 1,
      })
      .where(eq(s.npiProjects.programId, id))
    if (active) await ensureBomDeliveryTasks(tx, id)
    await tx
      .update(s.npiBomPreviews)
      .set({ consumedImportId: record.id, sourceBase64: '' })
      .where(eq(s.npiBomPreviews.id, preview.id))
    if (preview.draftSourceId)
      await tx
        .update(s.npiBomPreviews)
        .set({ consumedImportId: record.id, sourceBase64: '' })
        .where(eq(s.npiBomPreviews.id, preview.draftSourceId))
    await event(tx, a, id, record.id, 'BOM_IMPORTED', {
      versionNo: record.versionNo,
      sourceName: preview.sourceName,
      rowCount: preview.preview.summary.rows,
      ...(preview.preview.motherConfirmation
        ? { motherConfirmation: preview.preview.motherConfirmation }
        : {}),
    })
    return {
      importId: record.id,
      versionNo: record.versionNo,
      rowCount: preview.preview.summary.rows,
      maxLevel: preview.preview.summary.maxLevel,
      active,
    }
  })
}
export async function getBom(
  userId: string,
  id: string,
  importId?: string,
  trackingOnly = false,
  format: 'tree' | 'compact' | 'diff' = 'tree',
) {
  return db.transaction(
    async (tx) => {
      const a = await getActor(userId, tx),
        p = await loadProject(tx, id, a)
      const target = importId ? uuidValue(importId) : p.activeBomImportId
      if (!target)
        return {
          nodes: format === 'tree' ? [] : undefined,
          rows: [],
          importId: null,
          versionNo: null,
        }
      const [record] = await tx
        .select({
          id: s.npiBomImports.id,
          versionNo: s.npiBomImports.versionNo,
        })
        .from(s.npiBomImports)
        .where(
          and(
            eq(s.npiBomImports.id, target),
            eq(s.npiBomImports.programId, id),
          ),
        )
      if (!record)
        throw new NpiError('BOM_NOT_FOUND', '未找到此项目的BOM版本', 404)
      const entries = await tx
        .select({
          row: format === 'compact' ? compactBomRow : s.npiBomItems.row,
          trackingEnabled: s.npiTrackingItems.trackingEnabled,
          affectsKit: s.npiTrackingItems.affectsKit,
        })
        .from(s.npiBomItems)
        .leftJoin(
          s.npiTrackingItems,
          and(
            eq(s.npiTrackingItems.bomItemId, s.npiBomItems.id),
            eq(s.npiTrackingItems.programId, id),
          ),
        )
        .where(eq(s.npiBomItems.importId, target))
      const allRows = entries
        .map(({ row, trackingEnabled, affectsKit }) => ({
          ...row,
          trackingEnabled: trackingEnabled ?? false,
          affectsKit: affectsKit ?? false,
        }))
        .sort((left, right) => left.rowNo - right.rowNo)
      let rows = allRows
      if (trackingOnly) {
        const byId = new Map(allRows.map((row) => [row.id, row])),
          retained = new Set<string>()
        // Keep context ancestors, never unrelated siblings or descendants.
        // Shared ancestors are visited once; their own flags remain unchanged.
        for (const row of allRows) {
          if (!row.trackingEnabled) continue
          let current: (typeof allRows)[number] | undefined = row
          while (current && !retained.has(current.id)) {
            retained.add(current.id)
            current = current.parentId ? byId.get(current.parentId) : undefined
          }
        }
        rows = allRows.filter((row) => retained.has(row.id))
      }
      return {
        importId: target,
        versionNo: record.versionNo,
        nodes: format === 'tree' ? bomTree(rows) : undefined,
        rows,
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}
export async function getDiff(
  userId: string,
  id: string,
  before: string,
  after: string,
) {
  const old = await getBom(userId, id, before, false, 'diff'),
    next = await getBom(userId, id, after, false, 'diff')
  return bomDiff(old.rows, next.rows)
}
// A review is derived from the active baseline and immutable old BOM rows.
// Nothing is reassigned until a technical owner explicitly confirms it.
async function reconciliationFor(tx: Tx | typeof db, p: Project) {
  const { npiTrackingItems: t, npiBomItems: b, npiBomImports: v } = s
  // Most projects have nothing to reconcile. Check only keys and active work
  // first so that opening a tab never materializes every historical BOM.
  const pending = await tx
    .select({ item: t, importId: b.importId })
    .from(t)
    .innerJoin(b, eq(b.id, t.bomItemId))
    .innerJoin(v, eq(v.id, b.importId))
    .where(
      and(
        eq(t.programId, p.programId),
        eq(v.programId, p.programId),
        isNull(t.actualCompleteDate),
        or(eq(t.trackingEnabled, true), eq(t.affectsKit, true)),
        sql`${b.importId} is distinct from ${p.activeBomImportId}`,
      ),
    )
  const result = {
    projectVersion: p.version,
    activeImportId: p.activeBomImportId,
  }
  if (!pending.length) return { ...result, items: [] }
  const imports = new Set(pending.map((r) => r.importId))
  if (p.activeBomImportId) imports.add(p.activeBomImportId)
  const entries = await tx
    .select({ row: b.row, importId: b.importId, occupied: t.bomItemId })
    .from(b)
    .innerJoin(v, eq(v.id, b.importId))
    .leftJoin(t, and(eq(t.bomItemId, b.id), eq(t.programId, p.programId)))
    .where(and(eq(v.programId, p.programId), inArray(b.importId, [...imports])))
  const occupied = new Set<string>()
  const groups = new Map<string, BomRow[]>()
  const byCode = new Map<string, BomRow[]>()
  for (const { row, importId, occupied: assigned } of entries) {
    if (assigned) occupied.add(assigned)
    const rows = groups.get(importId) || []
    rows.push(row)
    groups.set(importId, rows)
    if (importId === p.activeBomImportId) {
      const same = byCode.get(row.materialCode) || []
      same.push(row)
      byCode.set(row.materialCode, same)
    }
  }
  const active = groups.get(p.activeBomImportId || '') || []
  // Each difference already contains the validated ancestor paths. Index them
  // just once, including removed rows, to avoid re-scanning every candidate.
  const changes = new Map<string, ReturnType<typeof bomDiff>[number]>()
  const paths = new Map<string, string>()
  for (const [importId, rows] of groups) {
    if (importId === p.activeBomImportId) continue
    for (const diff of bomDiff(rows, active)) {
      if (diff.before) changes.set(diff.before.id, diff)
      if (diff.after) paths.set(diff.after.id, diff.afterPath!)
    }
  }
  const items = pending.map(({ item }) => {
    const diff = changes.get(item.bomItemId!)!
    const old = diff.before!
    const candidates = (byCode.get(old.materialCode) || []).map((row) => ({
      id: row.id,
      name: row.materialName,
      qty: row.qty,
      unit: row.unit,
      specification: row.specification,
      path: paths.get(row.id)!,
      occupied: occupied.has(row.id),
    }))
    return {
      item,
      oldRow: old,
      oldPath: diff.beforePath!,
      replacement: diff.type === 'CODE_CHANGED' ? diff.after : null,
      suggestedId:
        diff.after &&
        diff.after.materialCode === old.materialCode &&
        !occupied.has(diff.after.id)
          ? diff.after.id
          : null,
      changeType: diff.after
        ? diff.type
        : candidates.length
          ? 'AMBIGUOUS'
          : 'REMOVED',
      candidates,
    }
  })
  return { ...result, items }
}
export async function getReconciliation(userId: string, id: string) {
  return db.transaction(
    async (tx) => {
      const a = await getActor(userId, tx)
      return reconciliationFor(tx, await loadProject(tx, id, a))
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}
export async function reconcileTracking(
  userId: string,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const a = await getActor(userId, tx, true)
    const p = await loadProject(tx, id, a, true)
    if (
      a.role !== 'admin' &&
      (a.role !== 'technical' || a.id !== p.technicalOwnerId)
    )
      return denied()
    versionCheck(
      p.version,
      input.expectedProjectVersion,
      'BOM_VERSION_CONFLICT',
    )
    if (input.activeImportId !== p.activeBomImportId)
      throw new NpiError(
        'BOM_VERSION_CONFLICT',
        '当前BOM已变化，请刷新复核列表',
        409,
      )
    const [item] = await tx
      .select()
      .from(s.npiTrackingItems)
      .where(
        and(
          eq(s.npiTrackingItems.id, uuidValue(input.trackingItemId)),
          eq(s.npiTrackingItems.programId, id),
        ),
      )
      .for('update')
    if (!item || !item.bomItemId)
      throw new NpiError('BOM_NOT_FOUND', '未找到此项目的BOM跟踪项', 404)
    versionCheck(item.version, input.expectedVersion)
    const [old] = await tx
      .select()
      .from(s.npiBomItems)
      .where(eq(s.npiBomItems.id, item.bomItemId))
    if (
      !old ||
      old.importId === p.activeBomImportId ||
      item.actualCompleteDate ||
      (!item.trackingEnabled && !item.affectsKit)
    )
      throw new NpiError(
        'INVALID_STATE_TRANSITION',
        '此项无需换版复核，请刷新列表',
        409,
      )
    const reason = textValue(input.reason, '换版复核原因', 2000)
    let patch: Partial<Track>, action: string
    if (input.action === 'retire') {
      patch = { trackingEnabled: false, affectsKit: false }
      action = 'BOM_TRACKING_RETIRED'
    } else if (input.action === 'migrate') {
      const [target] = await tx
        .select()
        .from(s.npiBomItems)
        .where(eq(s.npiBomItems.id, uuidValue(input.targetBomItemId)))
      if (
        !target ||
        target.importId !== p.activeBomImportId ||
        target.materialCode !== old.materialCode
      )
        throw new NpiError(
          'BOM_VERSION_CONFLICT',
          '只能关联当前BOM中相同物料编码的位置',
          409,
        )
      const [used] = await tx
        .select({ id: s.npiTrackingItems.id })
        .from(s.npiTrackingItems)
        .where(eq(s.npiTrackingItems.bomItemId, target.id))
      if (used)
        throw new NpiError(
          'BOM_VERSION_CONFLICT',
          '目标位置已有跟踪项，请核对，不能覆盖其历史',
          409,
        )
      patch = {
        bomItemId: target.id,
        name: target.row.materialName,
        specification: target.row.specification,
        qty: target.row.qty,
        unit: target.row.unit,
      }
      action = 'BOM_TRACKING_MIGRATED'
    } else throw new NpiError('VALIDATION_ERROR', '请选择关联新版或停止跟踪')
    const [result] = await tx
      .update(s.npiTrackingItems)
      .set({ ...patch, version: item.version + 1 })
      .where(eq(s.npiTrackingItems.id, item.id))
      .returning()
    await event(tx, a, id, item.id, action, {
      reason,
      activeImportId: p.activeBomImportId,
      before: item,
      after: result,
    })
    await ensureBomDeliveryTasks(tx, id)
    return result!
  })
}
export type NpiReconciliation = Awaited<ReturnType<typeof getReconciliation>>

export async function sourceFile(
  userId: string,
  programId: string,
  importId: string,
) {
  const a = await getActor(userId)
  await loadProject(db, programId, a)
  const [file] = await db
    .select()
    .from(s.npiBomImports)
    .where(
      and(
        eq(s.npiBomImports.id, uuidValue(importId)),
        eq(s.npiBomImports.programId, programId),
      ),
    )
  if (!file) throw new NpiError('BOM_NOT_FOUND', '文件不存在', 404)
  const bytes = Buffer.from(file.sourceBase64, 'base64')
  if (createHash('sha256').update(bytes).digest('hex') !== file.sourceHash)
    throw new NpiError('SOURCE_INTEGRITY_ERROR', '原始文件校验失败', 503)
  return { name: file.sourceName, bytes }
}
export async function assignBomTasks(
  userId: string,
  id: string,
  input: Record<string, unknown>,
) {
  if (
    !Array.isArray(input.items) ||
    !input.items.length ||
    input.items.length > 200
  )
    throw new NpiError('VALIDATION_ERROR', '每次请选择1至200个当前BOM零部件')
  const selections = input.items.map((value: unknown) => {
    if (!value || typeof value !== 'object')
      throw new NpiError('VALIDATION_ERROR', '请选择有效任务')
    const row = value as Record<string, unknown>
    return { id: uuidValue(row.id), expectedVersion: row.expectedVersion }
  })
  if (new Set(selections.map((v) => v.id)).size !== selections.length)
    throw new NpiError('VALIDATION_ERROR', '不能重复选择零部件')
  return db.transaction(async (tx) => {
    const actor = await getActor(userId, tx, true),
      project = await loadProject(tx, id, actor, 'plan')
    const reason = textValue(input.reason, '分配原因', 2000)
    const results = []
    for (const selection of selections.sort((a, b) =>
      a.id.localeCompare(b.id),
    )) {
      const [row] = await tx
        .select()
        .from(s.npiBomItems)
        .where(eq(s.npiBomItems.id, selection.id))
      if (!row || row.importId !== project.activeBomImportId)
        throw new NpiError(
          'BOM_VERSION_CONFLICT',
          '选择中包含其他项目或旧版BOM，请刷新',
          409,
        )
      const [existing] = await tx
        .select()
        .from(s.npiTrackingItems)
        .where(eq(s.npiTrackingItems.bomItemId, row.id))
      results.push(
        await setTrackingInTransaction(tx, userId, row.id, {
          ownerId: input.ownerId,
          requiredDate:
            input.requiredDate ||
            existing?.requiredDate ||
            project.requiredKitDate,
          expectedVersion: selection.expectedVersion,
          reason,
        }),
      )
    }
    return { count: results.length }
  })
}
export async function setTracking(
  userId: string,
  bomId: string,
  input: Record<string, unknown>,
) {
  return db.transaction((tx) =>
    setTrackingInTransaction(tx, userId, bomId, input),
  )
}
async function setTrackingInTransaction(
  tx: Tx,
  userId: string,
  bomId: string,
  input: Record<string, unknown>,
) {
  const a = await getActor(userId, tx, true)
  const [entry] = await tx
    .select({ bom: s.npiBomItems, programId: s.npiBomImports.programId })
    .from(s.npiBomItems)
    .innerJoin(s.npiBomImports, eq(s.npiBomImports.id, s.npiBomItems.importId))
    .where(eq(s.npiBomItems.id, uuidValue(bomId)))
  if (!entry) throw new NpiError('BOM_NOT_FOUND', 'BOM行不存在', 404)
  const p = await loadProject(tx, entry.programId, a, 'plan')
  const o = await owner(tx, input.ownerId, [
    'technical',
    'manufacturing',
    'procurement',
  ])
  const [current] = await tx
    .select()
    .from(s.npiTrackingItems)
    .where(eq(s.npiTrackingItems.bomItemId, bomId))
    .for('update')
  if (p.activeBomImportId !== entry.bom.importId)
    throw new NpiError(
      'BOM_VERSION_CONFLICT',
      '只能分配当前BOM的零部件任务',
      409,
    )
  versionCheck(current?.version ?? 0, input.expectedVersion)
  if (input.trackingEnabled === false || input.affectsKit === false)
    throw new NpiError(
      'VALIDATION_ERROR',
      '所有当前BOM零部件均需回复，不能取消任务；移除物料请修订BOM',
    )
  const trackingEnabled = true,
    affectsKit = true
  if (current?.actualCompleteDate)
    throw new NpiError(
      'INVALID_STATE_TRANSITION',
      '完成项不可改写跟踪定义',
      400,
    )
  const reason = textValue(input.reason, '调整原因', 2000, true)
  if (
    current &&
    ((current.trackingEnabled && !trackingEnabled) ||
      (current.affectsKit && !affectsKit)) &&
    !reason
  )
    throw new NpiError(
      'TRACKING_REASON_REQUIRED',
      '取消跟踪或齐套影响必须填写原因',
      400,
    )
  if (!current) {
    const review = await reconciliationFor(tx, p)
    if (
      review.items.some((r) => r.oldRow.materialCode === entry.bom.materialCode)
    )
      throw new NpiError(
        'BOM_REVIEW_REQUIRED',
        '此物料有旧版跟踪待复核，请先关联新版或停止旧跟踪',
        409,
      )
  }
  const values = {
    ownerId: o.id,
    requiredDate: dateValue(input.requiredDate, '要求日期')!,
    trackingEnabled,
    affectsKit,
    trackingType: o.role === 'procurement' ? 'purchase' : 'material',
  }
  if (
    current &&
    (values.requiredDate !== current.requiredDate ||
      values.ownerId !== current.ownerId) &&
    !reason
  )
    throw new NpiError(
      'INVALID_STATE_TRANSITION',
      '调整要求日期或责任人必须填写原因',
      400,
    )
  let result
  if (current)
    [result] = await tx
      .update(s.npiTrackingItems)
      .set({ ...values, version: current.version + 1 })
      .where(eq(s.npiTrackingItems.id, current.id))
      .returning()
  else
    [result] = await tx
      .insert(s.npiTrackingItems)
      .values({
        ...values,
        programId: entry.programId,
        bomItemId: bomId,
        sourceType: 'ERP_BOM',
        name: entry.bom.row.materialName,
        specification: entry.bom.row.specification,
        qty: entry.bom.row.qty,
        unit: entry.bom.row.unit,
      })
      .returning()
  if (!result) throw new Error('Tracking update failed')
  await event(tx, a, p.programId, result.id, 'TRACKING_CHANGED', {
    reason,
    before: current ?? null,
    after: result,
  })
  return {
    trackingItemId: result.id,
    ...result,
    status: itemStatus(result),
  }
}
export async function reportManufacturingException(
  userId: string,
  programId: string,
  input: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const a = await getActor(userId, tx, true)
    const p = await loadProject(tx, programId, a, true)
    if (!(
      a.role === 'admin' ||
      (a.role === 'manufacturing' && ownsWork(a, p.manufacturingOwnerId))
    ))
      return denied()
    versionCheck(p.version, input.expectedProjectVersion)
    if (!p.activeBomImportId || p.activeBomImportId !== input.activeImportId)
      throw new NpiError(
        'BOM_VERSION_CONFLICT',
        'BOM已更新，请重新载入并选择当前物料',
        409,
      )
    const bomId = uuidValue(input.bomItemId)
    const [row] = await tx
      .select()
      .from(s.npiBomItems)
      .where(
        and(
          eq(s.npiBomItems.id, bomId),
          eq(s.npiBomItems.importId, p.activeBomImportId),
        ),
      )
    if (!row)
      throw new NpiError(
        'BOM_NOT_FOUND',
        '所选物料不属于当前项目的生效BOM',
        404,
      )
    const [current] = await tx
      .select()
      .from(s.npiTrackingItems)
      .where(eq(s.npiTrackingItems.bomItemId, bomId))
      .for('update')
    if (
      current &&
      (current.ownerId !== p.manufacturingOwnerId ||
        current.trackingType !== 'material')
    )
      throw new NpiError(
        'NPI_PERMISSION_DENIED',
        '已有跟踪由其他责任人负责，请由该责任人回复或先办理交接',
        403,
      )
    const reason = textValue(input.reason, '异常原因', 2000)
    const tracked = await setTrackingInTransaction(tx, userId, bomId, {
      expectedVersion: input.expectedVersion,
      ownerId: p.manufacturingOwnerId,
      requiredDate: current?.requiredDate || p.requiredKitDate,
      trackingEnabled: true,
      affectsKit: true,
      reason,
    })
    const result = await writePromise(tx, a, tracked, {
      expectedVersion: tracked.version,
      committedDate: input.committedDate,
      reason,
    })
    await event(
      tx,
      a,
      programId,
      result.id,
      'MANUFACTURING_EXCEPTION_REPORTED',
      {
        name: result.name,
        reason,
        committedDate: result.currentCommittedDate,
        affectsKit: result.affectsKit,
        bomImportId: p.activeBomImportId,
      },
    )
    return { ...result, status: itemStatus(result) }
  })
}

export async function saveTemplate(
  userId: string,
  input: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const a = await getActor(userId, tx, true)
    if (a.role !== 'admin') return denied()
    const config = input.config as ImportTemplate
    validateTemplate(config)
    const [existing] = await tx
      .select()
      .from(s.npiImportTemplates)
      .where(eq(s.npiImportTemplates.id, config.id))
      .for('update')
    versionCheck(existing?.version ?? 0, input.expectedVersion)
    const enabled = flag(input.enabled, existing?.enabled ?? true)
    if (existing)
      await tx
        .update(s.npiImportTemplates)
        .set({
          name: config.name,
          config,
          enabled,
          updatedBy: a.id,
          version: existing.version + 1,
        })
        .where(eq(s.npiImportTemplates.id, config.id))
    else
      await tx.insert(s.npiImportTemplates).values({
        id: config.id,
        name: config.name,
        config,
        enabled,
        updatedBy: a.id,
      })
    await event(tx, a, null, config.id, 'TEMPLATE_UPDATED', {
      config,
      enabled,
    })
    return { id: config.id }
  })
}
export async function setRole(userId: string, input: Record<string, unknown>) {
  const { updateAccount } = await import('../auth/accounts')
  return updateAccount(userId, uuidValue(input.userId), input)
}
export async function seedNpiConfig() {
  await db
    .insert(s.npiImportTemplates)
    .values({
      id: defaultTemplate.id,
      name: defaultTemplate.name,
      config: defaultTemplate,
    })
    .onConflictDoNothing()
}
export type ProjectDetail = Awaited<ReturnType<typeof projectDetail>>
export type NpiMetadata = Awaited<ReturnType<typeof metadata>>
export type NpiDashboard = Awaited<ReturnType<typeof dashboard>>
export type NpiTracking = Track & {
  status: string
  currentNpiStage?: string
  ownerName?: string
  motorModel?: string
  motorCode?: string
  projectName?: string
  projectCode?: string
  bomReference?: TrackingBomReference | null
  changeCount?: number
}
