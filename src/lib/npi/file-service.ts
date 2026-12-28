// SPDX-License-Identifier: AGPL-3.0-or-later
import { canMaintainProcess, processProject } from './process-service'
import { qualityProject } from './quality-service'
import { ownsWork } from './work-ownership'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '../db'
import { users } from '../db/schema/users'
import * as s from '../db/schema/npi'
import { NpiError, textValue } from './domain'
import { validatedFile } from './file-validation'
import { MAX_NPI_FILE_BYTES } from './file-types'
import {
  event,
  getActor,
  loadProject,
  uuidValue,
  versionCheck,
} from './service'
import { requireLifecycleOwner } from './lifecycle-service'
import type { LifecycleKind } from './lifecycle'
import type { Actor } from './service'
import type { TransactionClient } from '../db'
type Run = TransactionClient | typeof db
export type FileScope = {
  kind: 'project' | 'tracking' | 'issue' | 'lifecycle' | 'quality' | 'process'
  id: string
}
const deny = () => {
  throw new NpiError('NPI_PERMISSION_DENIED', '无权访问此资料', 403)
}
const missing = () => {
  throw new NpiError('FILE_NOT_FOUND', '资料不存在或已不可用', 404)
}
export function fileScope(kind: string, id: string): FileScope {
  if (
    ![
      'project',
      'tracking',
      'issue',
      'lifecycle',
      'quality',
      'process',
    ].includes(kind)
  )
    throw new NpiError('VALIDATION_ERROR', '资料归属无效')
  return { kind: kind as FileScope['kind'], id: uuidValue(id) }
}
// Always evaluate current assignment. Being the uploader grants no extra access.
async function access(
  run: Run,
  actor: Actor,
  scope: FileScope,
  edit = false,
): Promise<{
  programId: string
  project: typeof s.npiProjects.$inferSelect
  canUpload: boolean
  canArchive: boolean
}> {
  if (scope.kind === 'process') {
    const { id, programId, status } = s.npiProcessRecords
    const [record] = await run
      .select({ programId })
      .from(s.npiProcessRecords)
      .where(eq(id, scope.id))
    if (!record) return missing()
    const project = await processProject(run, actor, record.programId, edit)
    const [latest] = await run
      .select({ status })
      .from(s.npiProcessRecords)
      .where(eq(id, scope.id))
    const allowed =
      canMaintainProcess(actor, project) &&
      !!latest &&
      !['completed', 'voided'].includes(latest.status)
    if (edit && !allowed)
      throw new NpiError(
        'INVALID_STATE_TRANSITION',
        '已完成或已作废的工艺事项只读',
        400,
      )
    return {
      programId: project.programId,
      project,
      canUpload: allowed,
      canArchive: allowed,
    }
  }
  if (scope.kind === 'quality') {
    const [record] = await run
      .select()
      .from(s.npiQualityRecords)
      .where(eq(s.npiQualityRecords.id, scope.id))
    if (!record) return missing()
    const project = await qualityProject(run, actor, record.programId, edit)
    const [latest] = await run
      .select()
      .from(s.npiQualityRecords)
      .where(eq(s.npiQualityRecords.id, scope.id))
    const allowed =
      ['quality', 'admin'].includes(actor.role) &&
      project.currentNpiStage !== 'completed' &&
      latest?.status === 'draft'
    if (edit && !allowed)
      throw new NpiError(
        'INVALID_STATE_TRANSITION',
        '请先撤回编辑，再维护照片或报告',
      )
    return {
      programId: project.programId,
      project,
      canUpload: allowed,
      canArchive: allowed,
    }
  }
  let programId = scope.id,
    ownerId: string | null = null,
    active = true,
    assignedMaterial = false
  if (scope.kind === 'tracking') {
    const [t] = await run
      .select()
      .from(s.npiTrackingItems)
      .where(eq(s.npiTrackingItems.id, scope.id))
    if (!t) return missing()
    programId = t.programId
    ownerId = t.trackingType === 'purchase' ? t.ownerId : null
    assignedMaterial =
      ['technical', 'manufacturing'].includes(actor.role) &&
      ['material', 'other', 'assembly'].includes(t.trackingType) &&
      ownsWork(actor, t.ownerId)
    active = t.trackingEnabled || t.affectsKit
  } else if (scope.kind === 'lifecycle') {
    const [r] = await run
      .select()
      .from(s.npiLifecycleRecords)
      .where(eq(s.npiLifecycleRecords.id, scope.id))
    if (!r) return missing()
    programId = r.programId
    active = ['draft', 'recorded'].includes(r.status)
  } else if (scope.kind === 'issue') {
    const [r] = await run
      .select()
      .from(s.npiIssues)
      .where(eq(s.npiIssues.id, scope.id))
    if (!r) return missing()
    programId = r.programId
    ownerId = r.ownerId
    active = !['Closed', 'Cancelled'].includes(r.state)
  }
  let project
  if (actor.role === 'procurement' || assignedMaterial) {
    if (
      !assignedMaterial &&
      (scope.kind === 'project' || !ownsWork(actor, ownerId || ''))
    )
      return deny()
    const q = run
      .select()
      .from(s.npiProjects)
      .where(eq(s.npiProjects.programId, programId))
    ;[project] = edit ? await q.for('update') : await q
    if (!project || project.deletedAt) return missing()
    // Assignment may have changed while the project lock was awaited.

    if (edit && project.currentNpiStage === 'completed')
      throw new NpiError('INVALID_STATE_TRANSITION', '已完成项目为只读', 400)
  } else project = await loadProject(run, programId, actor, edit)
  if (edit && scope.kind === 'lifecycle') requireLifecycleOwner(actor, project)
  if (edit) {
    const latest = await access(run, actor, scope)
    if (latest.programId !== programId) return deny()
    active = latest.canUpload
  }
  if (edit && !active)
    throw new NpiError(
      'INVALID_STATE_TRANSITION',
      '已停止的跟踪项或已关闭的问题为只读',
      400,
    )
  return {
    programId,
    project,
    canArchive:
      (scope.kind !== 'lifecycle' || actor.id === project.technicalOwnerId) &&
      project.currentNpiStage !== 'completed' &&
      active &&
      (actor.role === 'admin' ||
        (['technical', 'manufacturing'].includes(actor.role) &&
          (ownsWork(actor, project.technicalOwnerId) ||
            ownsWork(actor, project.manufacturingOwnerId)))),
    canUpload:
      (scope.kind !== 'lifecycle' || actor.id === project.technicalOwnerId) &&
      actor.role !== 'supervisor' &&
      project.currentNpiStage !== 'completed' &&
      active,
  }
}
const condition = (scope: FileScope) =>
  scope.kind === 'process'
    ? eq(s.npiAttachments.processRecordId, scope.id)
    : scope.kind === 'quality'
      ? eq(s.npiAttachments.qualityRecordId, scope.id)
      : scope.kind === 'tracking'
        ? eq(s.npiAttachments.trackingItemId, scope.id)
        : scope.kind === 'lifecycle'
          ? eq(s.npiAttachments.lifecycleRecordId, scope.id)
          : scope.kind === 'issue'
            ? eq(s.npiAttachments.issueId, scope.id)
            : and(
                eq(s.npiAttachments.programId, scope.id),
                isNull(s.npiAttachments.trackingItemId),
                isNull(s.npiAttachments.issueId),
                isNull(s.npiAttachments.lifecycleRecordId),
                isNull(s.npiAttachments.qualityRecordId),
                isNull(s.npiAttachments.processRecordId),
              )

export function attachmentPath(key: string) {
  if (!/^[a-f0-9-]{36}\.(pdf|png|jpg|jpeg|webp|docx|xlsx)$/.test(key))
    throw new NpiError('FILE_NOT_FOUND', '资料存储编号无效', 404)
  return resolve(process.env.ATTACHMENT_ROOT || './runtime/attachments', key)
}
const query = (run: Run) =>
  run
    .select({ file: s.npiAttachments, uploader: users.name })
    .from(s.npiAttachments)
    .innerJoin(users, eq(users.id, s.npiAttachments.uploadedBy))
type Row = Awaited<ReturnType<typeof query>>[number]
const summary = (r: Row) => ({
  id: r.file.id,
  name: r.file.name,
  title: r.file.title,
  size: r.file.size,
  mimeType: r.file.mimeType,
  category: r.file.category,
  analysis: r.file.analysis,
  conclusion: r.file.conclusion,
  uploader: r.uploader,
  createdAt: r.file.createdAt,
  archivedAt: r.file.archivedAt,
  archiveReason: r.file.archiveReason,
  available: true,
})
export type NpiFile = ReturnType<typeof summary>
export async function listFiles(userId: string, scope: FileScope) {
  const actor = await getActor(userId),
    permission = await access(db, actor, scope)
  const rows = await query(db)
    .where(condition(scope))
    .orderBy(desc(s.npiAttachments.createdAt))
  const [record] =
    scope.kind === 'process'
      ? await db
          .select({ version: s.npiProcessRecords.version })
          .from(s.npiProcessRecords)
          .where(eq(s.npiProcessRecords.id, scope.id))
      : scope.kind === 'quality'
        ? await db
            .select({ version: s.npiQualityRecords.version })
            .from(s.npiQualityRecords)
            .where(eq(s.npiQualityRecords.id, scope.id))
        : scope.kind === 'lifecycle'
          ? await db
              .select({ version: s.npiLifecycleRecords.version })
              .from(s.npiLifecycleRecords)
              .where(eq(s.npiLifecycleRecords.id, scope.id))
          : []
  return {
    recordVersion: record?.version,
    files: rows
      .filter((r) => r.file.programId === permission.programId)
      .map(summary),
    canUpload: permission.canUpload,
    canArchive: permission.canArchive,
  }
}
export type NpiFileList = Awaited<ReturnType<typeof listFiles>>

type DocumentKind = Exclude<FileScope['kind'], 'project'>
type DocumentRecord = {
  id: string
  kind: DocumentKind
  stage?: LifecycleKind
  title: string
  summary: string
  date: string | null
  author: string
  status: string
  inactive: boolean
  updatedAt: Date
  files: NpiFile[]
}
export type ProjectDocuments = {
  projectId: string
  canUpload: boolean
  canArchive: boolean
  files: NpiFile[]
  records: DocumentRecord[]
}

// Project visibility is required even for users who can access an individual
// task or department record. Never transfer its files to the project scope.
export async function projectDocuments(
  userId: string,
  id: string,
): Promise<ProjectDocuments> {
  return db.transaction(
    async (tx) => {
      const actor = await getActor(userId, tx)
      const { project, canUpload, canArchive } = await access(tx, actor, {
        kind: 'project',
        id: uuidValue(id),
      })
      const projectId = project.programId
      const files: NpiFile[] = []
      const records: DocumentRecord[] = []
      const linked: Record<DocumentKind, Map<string, NpiFile[]>> = {
        lifecycle: new Map(),
        quality: new Map(),
        process: new Map(),
        issue: new Map(),
        tracking: new Map(),
      }
      const rows = await query(tx)
        .where(eq(s.npiAttachments.programId, projectId))
        .orderBy(desc(s.npiAttachments.createdAt), desc(s.npiAttachments.id))
      for (const row of rows) {
        const f = row.file
        // Only accept unambiguous references. Source queries below verify
        // that both sides belong to this project before exposing metadata.
        if (
          [
            f.lifecycleRecordId,
            f.qualityRecordId,
            f.processRecordId,
            f.trackingItemId,
            f.issueId,
          ].filter(Boolean).length > 1
        )
          continue
        const scope = scopeOf(row)
        if (scope.kind === 'project') {
          files.push(summary(row))
          continue
        }
        const bucket = linked[scope.kind]
        const group = bucket.get(scope.id) || []
        group.push(summary(row))
        bucket.set(scope.id, group)
      }
      function add(
        kind: DocumentKind,
        row: Omit<DocumentRecord, 'kind' | 'files' | 'inactive'>,
        inactive: boolean,
      ) {
        const attachments = linked[kind].get(row.id) || []
        const newest = attachments[0]?.createdAt
        records.push({
          ...row,
          kind,
          inactive,
          files: attachments,
          author: row.author || '未命名',
          updatedAt: newest && newest > row.updatedAt ? newest : row.updatedAt,
        })
      }
      // Include notes without attachments. Keep measurement arrays and other
      // historical form details behind the existing record detail view.
      const l = s.npiLifecycleRecords
      const notes = await tx
        .select({
          id: l.id,
          title: l.title,
          stage: l.kind,
          status: l.status,
          updatedAt: l.updatedAt,
          author: users.name,
          date: sql<
            string | null
          >`coalesce(${l.performedDate}, ${l.plannedDate})::text`,
          summary: sql<string>`coalesce(nullif(${l.data}->'fields'->>'summary',''), ${l.data}->'fields'->>'observations', '')`,
        })
        .from(l)
        .innerJoin(users, eq(users.id, l.updatedBy))
        .where(eq(l.programId, projectId))
      for (const r of notes) add('lifecycle', r, r.status === 'cancelled')

      // At most one indexed metadata read per additional source type.
      if (linked.quality.size) {
        const q = s.npiQualityRecords
        const entries = await tx
          .select({
            id: q.id,
            title: q.title,
            status: q.status,
            updatedAt: q.updatedAt,
            author: users.name,
            date: q.performedDate,
            summary: sql<string>`concat_ws(' · ', nullif(${q.data}->>'reportNo',''), nullif(${q.data}->>'materialCode',''), nullif(${q.data}->>'findings',''))`,
          })
          .from(q)
          .innerJoin(users, eq(users.id, q.updatedBy))
          .where(
            and(
              eq(q.programId, projectId),
              inArray(q.id, [...linked.quality.keys()]),
            ),
          )
        for (const r of entries) add('quality', r, r.status === 'voided')
      }
      if (linked.process.size) {
        const p = s.npiProcessRecords
        const entries = await tx
          .select({
            id: p.id,
            title: p.title,
            status: p.status,
            updatedAt: p.updatedAt,
            author: users.name,
            date: sql<
              string | null
            >`coalesce(${p.completedDate},${p.followDate})::text`,
            summary: sql<string>`concat_ws(' · ', nullif(${p.part},''),coalesce(nullif(${p.latestNote},''),nullif(${p.description},'')))`,
          })
          .from(p)
          .innerJoin(users, eq(users.id, p.updatedBy))
          .where(
            and(
              eq(p.programId, projectId),
              inArray(p.id, [...linked.process.keys()]),
            ),
          )
        for (const r of entries) add('process', r, r.status === 'voided')
      }
      if (linked.issue.size) {
        const i = s.npiIssues
        const entries = await tx
          .select({
            id: i.id,
            title: i.title,
            status: i.state,
            updatedAt: i.modifiedAt,
            author: users.name,
            date: sql<string>`(${i.createdAt} at time zone 'Asia/Shanghai')::date::text`,
            summary: sql<string>`concat_ws(' · ',${i.number},${i.description})`,
          })
          .from(i)
          .innerJoin(users, eq(users.id, i.createdBy))
          .where(
            and(
              eq(i.programId, projectId),
              inArray(i.id, [...linked.issue.keys()]),
            ),
          )
        for (const r of entries) add('issue', r, r.status === 'Cancelled')
      }
      if (linked.tracking.size) {
        const t = s.npiTrackingItems
        const entries = await tx
          .select({
            id: t.id,
            title: t.name,
            updatedAt: t.createdAt,
            date: t.actualCompleteDate,
            author: users.name,
            summary: t.specification,
            status: sql<string>`case when not (${t.trackingEnabled} or ${t.affectsKit}) then 'archived' when ${t.actualCompleteDate} is not null then 'completed' else 'active' end`,
          })
          .from(t)
          .innerJoin(users, eq(users.id, t.ownerId))
          .where(
            and(
              eq(t.programId, projectId),
              inArray(t.id, [...linked.tracking.keys()]),
            ),
          )
        for (const r of entries) add('tracking', r, r.status === 'archived')
      }
      records.sort(
        (a, b) =>
          b.updatedAt.getTime() - a.updatedAt.getTime() ||
          a.id.localeCompare(b.id),
      )
      return { projectId, canUpload, canArchive, files, records }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}

async function reviseProcessRecord(
  tx: TransactionClient,
  id: string,
  actor: Actor,
  expected: unknown,
) {
  const records = s.npiProcessRecords
  const [row] = await tx
    .select({ version: records.version })
    .from(records)
    .where(eq(records.id, id))
  if (!row) return missing()
  versionCheck(row.version, expected)
  await tx
    .update(records)
    .set({
      version: row.version + 1,
      updatedAt: new Date(),
      updatedBy: actor.id,
    })
    .where(eq(records.id, id))
}
export async function uploadFile(
  userId: string,
  scope: FileScope,
  file: File,
  input: Record<string, unknown>,
) {
  await access(db, await getActor(userId), scope, true)
  if (file.size > MAX_NPI_FILE_BYTES)
    throw new NpiError('INVALID_FILE', '单个文件不超过5MB')
  const bytes = Buffer.from(await file.arrayBuffer()),
    f = validatedFile(file, bytes)
  const title = input.title
    ? textValue(input.title, '资料标题', 200)
    : f.name.slice(0, 200)
  const category = input.category
  if (
    !(['lifecycle', 'quality', 'process'].includes(scope.kind)
      ? ['report', 'evidence'].includes(String(category))
      : scope.kind === 'project'
        ? category === 'technical'
        : scope.kind === 'issue'
          ? category === 'issue'
          : ['technical', 'receipt'].includes(String(category)))
  )
    throw new NpiError('VALIDATION_ERROR', '资料分类与归属不匹配')
  const analysis =
    category === 'report' ? textValue(input.analysis, '报告分析', 8000) : ''
  const conclusion = category === 'report' ? String(input.conclusion || '') : ''
  if (
    category === 'report' &&
    !['pass', 'fail', 'continue'].includes(conclusion)
  )
    throw new NpiError('VALIDATION_ERROR', '上传报告时必须明确报告结论')
  const requestId = uuidValue(input.requestId),
    fileHash = createHash('sha256').update(bytes).digest('hex')
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify(
        ['lifecycle', 'quality', 'process'].includes(scope.kind)
          ? [scope, title, category, f.name, fileHash, analysis, conclusion]
          : [scope, title, category, f.name, fileHash],
      ),
    )
    .digest('hex')
  const id = randomUUID(),
    storageKey = id + '.' + f.ext,
    path = attachmentPath(storageKey)
  let written = false
  try {
    return await db.transaction(async (tx) => {
      const actor = await getActor(userId, tx, true),
        permission = await access(tx, actor, scope, true)
      if (
        !permission.canUpload ||
        (actor.role === 'procurement' &&
          scope.kind === 'tracking' &&
          category !== 'receipt')
      )
        return deny()
      const [existing] = await query(tx).where(
        and(
          eq(s.npiAttachments.uploadedBy, actor.id),
          eq(s.npiAttachments.requestId, requestId),
        ),
      )
      if (existing) {
        if (existing.file.requestHash !== requestHash)
          throw new NpiError(
            'VERSION_CONFLICT',
            '此上传编号已用于另一份资料，请重新选择文件',
            409,
          )
        return summary(existing)
      }
      if (scope.kind === 'process')
        await reviseProcessRecord(
          tx,
          scope.id,
          actor,
          input.expectedRecordVersion === undefined
            ? undefined
            : Number(input.expectedRecordVersion),
        )
      if (scope.kind === 'quality') {
        const [record] = await tx
          .select()
          .from(s.npiQualityRecords)
          .where(eq(s.npiQualityRecords.id, scope.id))
        versionCheck(
          record!.version,
          input.expectedRecordVersion === undefined
            ? undefined
            : Number(input.expectedRecordVersion),
        )
      }
      if (scope.kind === 'lifecycle') {
        const [record] = await tx
          .select()
          .from(s.npiLifecycleRecords)
          .where(eq(s.npiLifecycleRecords.id, scope.id))
        versionCheck(
          record!.version,
          input.expectedRecordVersion === undefined
            ? undefined
            : Number(input.expectedRecordVersion),
        )
      }
      await mkdir(
        resolve(process.env.ATTACHMENT_ROOT || './runtime/attachments'),
        { recursive: true, mode: 0o700 },
      )
      await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
      written = true
      await tx.insert(s.npiAttachments).values({
        id,
        programId: permission.programId,
        trackingItemId: scope.kind === 'tracking' ? scope.id : null,
        issueId: scope.kind === 'issue' ? scope.id : null,
        lifecycleRecordId: scope.kind === 'lifecycle' ? scope.id : null,
        processRecordId: scope.kind === 'process' ? scope.id : null,
        qualityRecordId: scope.kind === 'quality' ? scope.id : null,
        analysis,
        conclusion,
        name: f.name,
        title,
        size: bytes.length,
        mimeType: f.mime,
        fileHash,
        storageKey,
        category: category as
          'technical' | 'receipt' | 'issue' | 'report' | 'evidence',
        requestId,
        requestHash,
        uploadedBy: actor.id,
      })
      if (scope.kind === 'lifecycle') {
        await tx
          .update(s.npiLifecycleRecords)
          .set({
            version: sql`${s.npiLifecycleRecords.version} + 1`,
            updatedBy: actor.id,
            updatedAt: new Date(),
          })
          .where(eq(s.npiLifecycleRecords.id, scope.id))
        await tx
          .update(s.npiProjects)
          .set({ version: sql`${s.npiProjects.version} + 1` })
          .where(eq(s.npiProjects.programId, permission.programId))
      }
      if (scope.kind === 'quality')
        await tx
          .update(s.npiQualityRecords)
          .set({
            version: sql`${s.npiQualityRecords.version} + 1`,
            updatedBy: actor.id,
            updatedAt: new Date(),
          })
          .where(eq(s.npiQualityRecords.id, scope.id))
      await event(tx, actor, permission.programId, scope.id, 'FILE_UPLOADED', {
        linkId: id,
        fileName: f.name,
        category,
        fileHash,
        analysis,
        conclusion,
      })
      const [r] = await query(tx).where(eq(s.npiAttachments.id, id))
      return summary(r!)
    })
  } catch (error) {
    if (written) {
      // If COMMIT's reply was lost, retain bytes whenever metadata may exist.
      try {
        const [r] = await db
          .select({ id: s.npiAttachments.id })
          .from(s.npiAttachments)
          .where(eq(s.npiAttachments.id, id))
        if (!r) await unlink(path)
      } catch {
        console.error('Attachment cleanup deferred:', id)
      }
    }
    throw error
  }
}
const scopeOf = (r: Row): FileScope =>
  r.file.processRecordId
    ? { kind: 'process', id: r.file.processRecordId }
    : r.file.qualityRecordId
      ? { kind: 'quality', id: r.file.qualityRecordId }
      : r.file.lifecycleRecordId
        ? { kind: 'lifecycle', id: r.file.lifecycleRecordId }
        : r.file.trackingItemId
          ? { kind: 'tracking', id: r.file.trackingItemId }
          : r.file.issueId
            ? { kind: 'issue', id: r.file.issueId }
            : { kind: 'project', id: r.file.programId }
export async function downloadFile(userId: string, id: string) {
  const [r] = await query(db).where(eq(s.npiAttachments.id, uuidValue(id)))
  if (!r) return missing()
  const actor = await getActor(userId)
  if ((await access(db, actor, scopeOf(r))).programId !== r.file.programId)
    return missing()
  let bytes: Buffer
  try {
    bytes = await readFile(attachmentPath(r.file.storageKey))
  } catch {
    return missing()
  }
  if (
    bytes.length !== r.file.size ||
    createHash('sha256').update(bytes).digest('hex') !== r.file.fileHash
  )
    throw new NpiError(
      'FILE_INTEGRITY_ERROR',
      '文件校验失败，请联系管理员核查备份',
      409,
    )
  await access(db, await getActor(userId), scopeOf(r))
  await db.transaction((tx) =>
    event(tx, actor, r.file.programId, id, 'FILE_DOWNLOADED', {}),
  )
  return { bytes, name: r.file.name, mimeType: r.file.mimeType }
}
export async function archiveFile(
  userId: string,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const actor = await getActor(userId, tx, true)
    const [r] = await query(tx).where(eq(s.npiAttachments.id, uuidValue(id)))
    if (!r) return missing()
    const permission = await access(tx, actor, scopeOf(r), true)
    if (!permission.canArchive || permission.programId !== r.file.programId)
      return deny()
    if (r.file.processRecordId)
      await reviseProcessRecord(
        tx,
        r.file.processRecordId,
        actor,
        input.expectedRecordVersion,
      )
    if (r.file.lifecycleRecordId) {
      const [record] = await tx
        .select()
        .from(s.npiLifecycleRecords)
        .where(eq(s.npiLifecycleRecords.id, r.file.lifecycleRecordId))
      versionCheck(record!.version, input.expectedRecordVersion)
      await tx
        .update(s.npiLifecycleRecords)
        .set({
          version: record!.version + 1,
          updatedBy: actor.id,
          updatedAt: new Date(),
        })
        .where(eq(s.npiLifecycleRecords.id, record!.id))
      await tx
        .update(s.npiProjects)
        .set({ version: sql`${s.npiProjects.version} + 1` })
        .where(eq(s.npiProjects.programId, r.file.programId))
    }
    if (r.file.qualityRecordId) {
      const [record] = await tx
        .select()
        .from(s.npiQualityRecords)
        .where(eq(s.npiQualityRecords.id, r.file.qualityRecordId))
      versionCheck(record!.version, input.expectedRecordVersion)
      await tx
        .update(s.npiQualityRecords)
        .set({
          version: record!.version + 1,
          updatedBy: actor.id,
          updatedAt: new Date(),
        })
        .where(eq(s.npiQualityRecords.id, record!.id))
    }
    const reason = textValue(input.reason, '归档原因', 2000)
    const [updated] = await tx
      .update(s.npiAttachments)
      .set({
        archivedAt: new Date(),
        archivedBy: actor.id,
        archiveReason: reason,
      })
      .where(
        and(eq(s.npiAttachments.id, id), isNull(s.npiAttachments.archivedAt)),
      )
      .returning({ id: s.npiAttachments.id })
    if (!updated)
      throw new NpiError('VERSION_CONFLICT', '资料已归档，请刷新核对', 409)
    await event(tx, actor, r.file.programId, id, 'FILE_ARCHIVED', { reason })
    return { ok: true }
  })
}
