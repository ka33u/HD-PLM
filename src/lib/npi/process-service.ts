// SPDX-License-Identifier: AGPL-3.0-or-later
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { db, type TransactionClient } from '../db'
import { users } from '../db/schema/users'
import { projects } from '../db/schema/projects'
import {
  npiProjects as project,
  npiProcessRecords as records,
  npiEvents as events,
  npiUserRoles as roles,
  npiTrackingItems as tracking,
} from '../db/schema/npi'
import { dateValue, textValue, NpiError, today } from './domain'
import {
  getActor,
  event,
  loadProject,
  uuidValue,
  versionCheck,
  type Actor,
} from './service'
import {
  processKinds,
  type ProcessKind,
  type ProcessAction,
  type ProcessStatus,
  type ProcessHistoryEntry,
  type ProcessRecord,
  type ProcessProject,
  type ProcessDetail,
} from './process'

type Run = TransactionClient | typeof db
type Project = typeof project.$inferSelect
type Row = typeof records.$inferSelect
const actionNames = {
  save: 'PROCESS_SAVE',
  follow: 'PROCESS_FOLLOW',
  reopen: 'PROCESS_REOPEN',
  void: 'PROCESS_VOID',
} as const
const missing = () =>
  new NpiError('RECORD_NOT_FOUND', '未找到此工艺工装事项', 404)
const forbidden = () =>
  new NpiError('NPI_PERMISSION_DENIED', '没有该项目的工艺管理权限', 403)
const invalid = (msg: string) => new NpiError('VALIDATION_ERROR', msg)
const transition = (msg: string) =>
  new NpiError('INVALID_STATE_TRANSITION', msg, 400)
const canBrowse = (actor: Actor) =>
  actor.role === 'process' || actor.role === 'admin'
export const canMaintainProcess = (actor: Actor, p: Project) =>
  p.currentNpiStage !== 'completed' &&
  (canBrowse(actor) ||
    (actor.role === 'technical' && actor.id === p.technicalOwnerId))

// All writes, including attachments, use the same project lock as closure and deletion.
export async function processProject(
  run: Run,
  actor: Actor,
  id: string,
  edit = false,
) {
  uuidValue(id)
  if (!canBrowse(actor)) {
    const p = await loadProject(run, id, actor, edit)
    if (edit && !canMaintainProcess(actor, p)) throw forbidden()
    return p
  }
  const q = run.select().from(project).where(eq(project.programId, id))
  const [p] = edit ? await q.for('update') : await q
  if (!p || p.deletedAt)
    throw new NpiError('PROGRAM_NOT_FOUND', '新品项目不存在或已移入回收站', 404)
  if (edit && p.currentNpiStage === 'completed')
    throw transition('项目已结项，工艺工装记录只读')
  return p
}
function projectList(run: Run, id?: string) {
  const open = sql`${project.currentNpiStage} <> 'completed' and ${records.status} not in ('completed','voided')`
  return run
    .select({
      id: project.programId,
      code: projects.code,
      name: projects.name,
      motorModel: project.motorModel,
      stage: project.currentNpiStage,
      owner: users.name,
      count: sql<number>`count(${records.id}) filter (where ${records.status} <> 'voided')::int`,
      open: sql<number>`count(${records.id}) filter (where ${open})::int`,
      overdue: sql<number>`count(${records.id}) filter (where ${open} and ${records.dueDate} < ${today()})::int`,
      rework: sql<number>`count(${records.id}) filter (where ${open} and ${records.status}='rework')::int`,
    })
    .from(project)
    .innerJoin(projects, eq(projects.id, project.programId))
    .innerJoin(users, eq(users.id, project.technicalOwnerId))
    .leftJoin(records, eq(records.programId, project.programId))
    .where(
      and(
        isNull(project.deletedAt),
        id ? eq(project.programId, id) : undefined,
      ),
    )
    .groupBy(project.programId, projects.id, users.id)
    .orderBy(desc(projects.createdAt), asc(project.programId))
}
export async function processProjects(
  userId: string,
): Promise<ProcessProject[]> {
  if (!canBrowse(await getActor(userId))) throw forbidden()
  return projectList(db)
}
const editableOwners = (run: Run, p: Project) =>
  run
    .select({ id: users.id, name: users.name, role: roles.role })
    .from(users)
    .innerJoin(roles, eq(roles.userId, users.id))
    .where(
      and(
        eq(users.active, true),
        or(
          inArray(roles.role, ['process', 'admin']),
          and(eq(users.id, p.technicalOwnerId), eq(roles.role, 'technical')),
        ),
      ),
    )
    .orderBy(
      sql`case when ${roles.role}='process' then 0 when ${roles.role}='technical' then 1 else 2 end`,
      asc(users.name),
    )
const toolCondition = (id: string) =>
  and(
    eq(tracking.programId, id),
    eq(tracking.sourceType, 'TOOLING'),
    or(eq(tracking.trackingEnabled, true), eq(tracking.affectsKit, true)),
  )
const updatedBy = alias(users, 'process_actor')
const listRecords = (run: Run, id: string, recordId?: string) =>
  run
    .select({
      record: records,
      ownerName: users.name,
      updatedByName: updatedBy.name,
    })
    .from(records)
    .innerJoin(users, eq(users.id, records.ownerId))
    .innerJoin(updatedBy, eq(updatedBy.id, records.updatedBy))
    .where(
      and(
        eq(records.programId, id),
        recordId ? eq(records.id, recordId) : undefined,
      ),
    )
    .orderBy(
      sql`case when ${records.status}='voided' then 3 when ${records.status}='completed' then 2 when ${records.status}='rework' then 0 else 1 end`,
      asc(records.dueDate),
      desc(records.updatedAt),
      asc(records.id),
    )
function viewRecord(
  {
    record: r,
    ownerName,
    updatedByName,
  }: { record: Row; ownerName: string; updatedByName: string },
  day: string,
  closed = false,
): ProcessRecord {
  const { createdBy, updatedBy: actor, createdAt, ...fields } = r
  return {
    ...fields,
    ownerName,
    updatedByName,
    updatedAt: r.updatedAt.toISOString(),
    overdue:
      !closed && !['completed', 'voided'].includes(r.status) && r.dueDate < day,
  }
}
export async function processDetail(
  userId: string,
  id: string,
): Promise<ProcessDetail> {
  return db.transaction(
    async (tx) => {
      const actor = await getActor(userId, tx)
      const p = await processProject(tx, actor, id)
      const canWrite = canMaintainProcess(actor, p)
      const [summary] = await projectList(tx, id)
      const tools = await tx
        .select({
          id: tracking.id,
          name: tracking.name,
          specification: tracking.specification,
          ownerName: users.name,
          requiredDate: tracking.requiredDate,
          currentCommittedDate: tracking.currentCommittedDate,
          actualCompleteDate: tracking.actualCompleteDate,
        })
        .from(tracking)
        .innerJoin(users, eq(users.id, tracking.ownerId))
        .where(toolCondition(id))
        .orderBy(asc(tracking.name), asc(tracking.id))
      const day = today()
      return {
        project: summary!,
        actorId: actor.id,
        actorName: actor.name,
        canWrite,
        tools,
        owners: canWrite ? await editableOwners(tx, p) : [],
        records: (await listRecords(tx, id)).map((r) =>
          viewRecord(r, day, p.currentNpiStage === 'completed'),
        ),
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}

export async function processHistory(
  userId: string,
  id: string,
): Promise<ProcessHistoryEntry[]> {
  return db.transaction(
    async (tx) => {
      const [r] = await tx
        .select({ programId: records.programId })
        .from(records)
        .where(eq(records.id, uuidValue(id)))
      if (!r) throw missing()
      await processProject(tx, await getActor(userId, tx), r.programId)
      const rows = await tx
        .select({
          id: events.id,
          createdAt: events.createdAt,
          detail: events.detail,
          actorName: users.name,
        })
        .from(events)
        .innerJoin(users, eq(users.id, events.actorId))
        .where(
          and(
            eq(events.objectId, id),
            eq(events.programId, r.programId),
            inArray(events.action, Object.values(actionNames)),
          ),
        )
        .orderBy(desc(events.createdAt), desc(events.id))
      return rows
        .map(({ id, createdAt, detail, actorName }) => {
          const { action, note, record } = detail as ProcessHistoryEntry
          return {
            id,
            actorName,
            createdAt: createdAt.toISOString(),
            action,
            note,
            record,
          }
        })
        .sort((a, b) => b.record.version - a.record.version)
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}

async function registration(
  tx: TransactionClient,
  p: Project,
  id: string,
  input: Record<string, unknown>,
  old?: Row,
) {
  const kind = input.kind as ProcessKind
  if (
    typeof kind !== 'string' ||
    !Object.hasOwn(processKinds, kind) ||
    (old && old.kind !== kind)
  )
    throw invalid('请选择新工艺或新工装，登记后不可变更类别')
  const title = textValue(input.title, '事项名称', 200)
  const part = textValue(input.part, '适用零件或工序', 300, true)
  const description = textValue(input.description, '要求与方案', 4000, true)
  const dueDate = dateValue(input.dueDate, '计划完成日期')!
  const ownerId = uuidValue(input.ownerId)
  if (!(await editableOwners(tx, p)).some((x) => x.id === ownerId))
    throw invalid('请选择有效的工艺人员、项目负责人或管理员')
  const toolingId =
    input.toolingId == null || input.toolingId === ''
      ? null
      : uuidValue(input.toolingId)
  if (toolingId) {
    const [tool] = await tx
      .select({ id: tracking.id })
      .from(tracking)
      .where(and(eq(tracking.id, toolingId), toolCondition(p.programId)))
    if (!tool) throw invalid('仅可关联本项目的有效交付工装')
    if (kind === 'tooling') {
      const [existing] = await tx
        .select({ id: records.id })
        .from(records)
        .where(
          and(
            eq(records.programId, p.programId),
            eq(records.toolingId, toolingId),
            ne(records.id, id),
            eq(records.kind, 'tooling'),
            ne(records.status, 'voided'),
          ),
        )
      if (existing)
        throw new NpiError(
          'DUPLICATE_PROCESS_TOOL',
          '该工装已登记，请直接在原事项中跟进',
          409,
        )
    }
  }
  return { kind, title, part, description, dueDate, ownerId, toolingId }
}

export async function saveProcess(
  userId: string,
  programId: string,
  input: Record<string, unknown>,
): Promise<ProcessRecord> {
  return db.transaction(async (tx) => {
    const actor = await getActor(userId, tx, true)
    const p = await processProject(tx, actor, programId, true)
    const id = uuidValue(input.id)
    const action = input.action as ProcessAction
    if (typeof action !== 'string' || !Object.hasOwn(actionNames, action))
      throw invalid('工艺操作无效')
    const [old] = await tx.select().from(records).where(eq(records.id, id))
    if (old && old.programId !== p.programId) throw missing()
    if (!old && (action !== 'save' || input.expectedVersion !== 0))
      throw missing()
    versionCheck(old?.version || 0, input.expectedVersion)
    if (old?.status === 'voided') throw transition('已作废的事项只可查看')
    if (old?.status === 'completed' && !['reopen', 'void'].includes(action))
      throw transition('已完成的事项需要先重新跟进')
    const audit = { updatedBy: actor.id, updatedAt: new Date() }
    const day = today()
    let note = ''
    if (action === 'save') {
      const values = await registration(tx, p, id, input, old)
      if (old)
        await tx
          .update(records)
          .set({ ...values, ...audit, version: old.version + 1 })
          .where(eq(records.id, id))
      else
        await tx
          .insert(records)
          .values({
            id,
            programId: p.programId,
            ...values,
            createdBy: actor.id,
            ...audit,
          })
    } else {
      if (!old) throw missing()
      let status: ProcessStatus
      let followDate = day
      if (action === 'follow') {
        if (
          typeof input.status !== 'string' ||
          !['working', 'verifying', 'rework', 'completed'].includes(
            input.status,
          )
        )
          throw invalid('请选择有效的跟进状态')
        status = input.status as ProcessStatus
        followDate = dateValue(input.followDate, '跟进日期')!
        if (followDate > day || (old.followDate && followDate < old.followDate))
          throw invalid('跟进日期不能晚于今天或早于上次跟进')
        note = textValue(
          input.note,
          status === 'completed' ? '验证结论' : '进展与验证结论',
          4000,
        )
      } else {
        if (action === 'reopen' && old.status !== 'completed')
          throw transition('只有已完成的事项可重新跟进')
        status = action === 'reopen' ? 'working' : 'voided'
        note = textValue(
          input.note,
          action === 'reopen' ? '重新跟进原因' : '作废原因',
          4000,
        )
      }
      await tx
        .update(records)
        .set({
          ...audit,
          status,
          latestNote: note,
          followDate,
          completedDate: status === 'completed' ? followDate : null,
          version: old.version + 1,
        })
        .where(eq(records.id, id))
    }
    const [updated] = await listRecords(tx, p.programId, id)
    const record = viewRecord(updated!, day)
    await event(tx, actor, p.programId, id, actionNames[action], {
      action,
      note,
      record,
      name: record.title,
    })
    return record
  })
}
