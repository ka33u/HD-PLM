// SPDX-License-Identifier: AGPL-3.0-or-later
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { db } from '../db'
import { projects } from '../db/schema/projects'
import { users } from '../db/schema/users'
import * as s from '../db/schema/npi'
import { compactBomRow } from './bom-display'
import { getActor, uuidValue } from './service'
import { NpiError, itemStatus, today } from './domain'
import { readProjectProfile } from './project-profile'
import { ownsWork } from './work-ownership'
import type { NpiTracking } from './service'
import type { BomRow } from './bom'

export async function projectWorkbench(
  userId: string,
  kind: string,
  projectId?: string,
  compact = false,
) {
  if (!['manufacturing', 'procurement'].includes(kind))
    throw new NpiError('VALIDATION_ERROR', '请选择生产或采购')
  if (projectId) uuidValue(projectId)
  return db.transaction(
    async (tx) => {
      const actor = await getActor(userId, tx)
      if (actor.role === 'process')
        throw new NpiError(
          'NPI_PERMISSION_DENIED',
          '工艺岗位不能查看生产和采购工作台',
          403,
        )
      if (actor.role === 'procurement' && kind !== 'procurement')
        throw new NpiError(
          'NPI_PERMISSION_DENIED',
          '采购岗位仅可查看采购项目',
          403,
        )
      const types =
        kind === 'procurement'
          ? ['purchase']
          : ['material', 'other', 'assembly']
      const source = await tx
        .select({ project: s.npiProjects, record: projects })
        .from(s.npiProjects)
        .innerJoin(projects, eq(projects.id, s.npiProjects.programId))
        .where(
          and(
            isNull(s.npiProjects.deletedAt),
            projectId ? eq(s.npiProjects.programId, projectId) : undefined,
          ),
        )
        .orderBy(asc(s.npiProjects.requiredKitDate), asc(projects.code))
      const fullAccess = (p: typeof s.npiProjects.$inferSelect) =>
        ['admin', 'supervisor'].includes(actor.role) ||
        (['technical', 'manufacturing'].includes(actor.role) &&
          (ownsWork(actor, p.technicalOwnerId) ||
            ownsWork(actor, p.manufacturingOwnerId)))
      const ids = source.map((p) => p.project.programId)
      const day = today()
      const { npiTrackingItems: t, npiBomItems: b, npiProjects: p } = s
      const fullIds = source
        .filter(({ project }) => fullAccess(project))
        .map(({ project }) => project.programId)
      const team = [...new Set([actor.id, ...(actor.collaboratorIds || [])])]
      // Apply the same department scope to both project counts and detail rows.
      const scope = and(
        inArray(t.programId, ids),
        inArray(t.trackingType, types),
        or(eq(t.trackingEnabled, true), eq(t.affectsKit, true)),
        fullIds.length === ids.length
          ? undefined
          : or(inArray(t.programId, fullIds), inArray(t.ownerId, team)),
      )
      // List navigation needs one row per project, never the ERP cells or
      // per-item descriptions. Old imports count only towards review.
      const current = sql`(${b.importId} is null or ${b.importId} is not distinct from ${p.activeBomImportId})`
      const open = sql`${current} and ${t.actualCompleteDate} is null`
      const grouped = ids.length
        ? await tx
            .select({
              programId: t.programId,
              total: sql<number>`count(*) filter (where ${current})::int`,
              unfinished: sql<number>`count(*) filter (where ${open})::int`,
              pending: sql<number>`count(*) filter (where ${open} and ${t.currentCommittedDate} is null)::int`,
              risk: sql<number>`count(*) filter (where ${open} and (${t.currentCommittedDate} < ${day} or ${t.currentCommittedDate} > ${t.requiredDate}))::int`,
              review: sql<number>`count(*) filter (where not ${current} and ${t.actualCompleteDate} is null)::int`,
            })
            .from(t)
            .innerJoin(p, eq(p.programId, t.programId))
            .leftJoin(b, eq(b.id, t.bomItemId))
            .where(scope)
            .groupBy(t.programId)
        : []
      const counts = new Map(grouped.map((r) => [r.programId, r]))
      // A procurement issue can be assigned before the first part.
      const assignedIssues =
        actor.role === 'procurement' && ids.length
          ? await tx
              .select({
                programId: s.npiIssues.programId,
                count: sql<number>`count(*)::int`,
              })
              .from(s.npiIssues)
              .where(
                and(
                  inArray(s.npiIssues.programId, ids),
                  inArray(s.npiIssues.ownerId, team),
                ),
              )
              .groupBy(s.npiIssues.programId)
          : []
      const issueCounts = new Map(
        assignedIssues.map((r) => [r.programId, r.count]),
      )
      const visible = source.flatMap(({ project: p, record }) => {
        const full = fullAccess(p)
        const tasks = counts.get(p.programId)
        const issueCount = issueCounts.get(p.programId) || 0
        if (!full && !tasks && !issueCount) return []
        const {
          total = 0,
          unfinished = 0,
          pending = 0,
          risk = 0,
          review = 0,
        } = tasks || {}
        const profile = readProjectProfile(record)
        return [
          {
            id: p.programId,
            name: record.name,
            code: record.code,
            motorModel: p.motorModel,
            motorCode: profile.motorCode,
            motorType: profile.motorType,
            orderQuantity: profile.orderQuantity,
            currentNpiStage: p.currentNpiStage,
            requiredKitDate: p.requiredKitDate,
            prototypeRequiredDate: p.prototypeRequiredDate,
            activeBomImportId: p.activeBomImportId,
            canOpenProject: full,
            scoped: !full,
            counts: {
              issues: issueCount,
              total,
              unfinished,
              pending,
              completed: total - unfinished,
              risk,
              review,
            },
          },
        ]
      })
      const selected = projectId
        ? visible.find((p) => p.id === projectId)
        : null
      if (projectId && !selected)
        throw new NpiError(
          'PROGRAM_NOT_FOUND',
          '项目不存在、已删除或未向你分配任务',
          404,
        )
      const detail = selected
        ? await tx
            .select({
              item: t,
              ownerName: users.name,
              materialCode: b.materialCode,
              rowNo: sql<number | null>`(${b.row}->>'rowNo')::int`,
              importId: b.importId,
              versionNo: s.npiBomImports.versionNo,
            })
            .from(t)
            .innerJoin(users, eq(users.id, t.ownerId))
            .leftJoin(b, eq(b.id, t.bomItemId))
            .leftJoin(s.npiBomImports, eq(s.npiBomImports.id, b.importId))
            .where(scope)
        : []
      const items: NpiTracking[] = selected
        ? detail.map((r) => ({
            ...r.item,
            motorCode:
              r.item.sourceType === 'WHOLE_MACHINE' ? selected.motorCode : '',
            ownerName: r.ownerName || '未命名',
            status: itemStatus(r.item, day),
            currentNpiStage: selected.currentNpiStage,
            bomReference:
              r.materialCode !== null && r.rowNo !== null && r.versionNo
                ? {
                    materialCode: r.materialCode,
                    rowNo: r.rowNo,
                    versionNo: r.versionNo,
                    current: r.importId === selected.activeBomImportId,
                  }
                : null,
          }))
        : []
      let rows: BomRow[] = selected?.activeBomImportId
        ? (
            await tx
              .select({ row: compact ? compactBomRow : s.npiBomItems.row })
              .from(s.npiBomItems)
              .where(eq(s.npiBomItems.importId, selected.activeBomImportId))
          )
            .map((r) => r.row)
            .sort((a, b) => a.rowNo - b.rowNo)
        : []
      if (selected?.scoped) {
        const owned = new Set(
            items
              .filter((i) => i.bomReference?.current)
              .map((i) => i.bomItemId),
          ),
          keep = new Set(owned),
          byId = new Map(rows.map((r) => [r.id, r]))
        for (const id of owned) {
          let parent = byId.get(id || '')?.parentId
          while (parent && !keep.has(parent)) {
            keep.add(parent)
            parent = byId.get(parent)?.parentId
          }
        }
        // Preserve tree context, while omitting other departments' rows and raw ERP data.
        rows = rows
          .filter((r) => keep.has(r.id))
          .map((r) => ({
            ...r,
            rawData: {},
            remark: owned.has(r.id) ? r.remark : '',
            warehouse: '',
            issueDepartment: '',
            supplyType: owned.has(r.id) ? r.supplyType : '',
          }))
      }
      return {
        actorId: actor.id,
        today: day,
        projects: visible,
        project: selected || null,
        items,
        rows,
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}
export type ProjectWorkbench = Awaited<ReturnType<typeof projectWorkbench>>
