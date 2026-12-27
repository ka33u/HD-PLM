// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict'
import test from 'node:test'
import { eq, sql } from 'drizzle-orm'
import { today } from '../src/lib/npi/domain'
import {
  dashboardMetrics,
  projectCompletion,
} from '../src/lib/npi/project-dashboard'
import { summarizeProject } from '../src/lib/npi/project-progress'
import type { NpiDashboard, ProjectDetail } from '../src/lib/npi/service'
import { deliveryFixture } from './helpers/delivery-fixture'

const f = await deliveryFixture('hd_dashboard_summary')
const { call, actors, db, s } = f
const day = today()
const at = (offset: number) =>
  new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10)
const aliases = ['/dashboard', '/projects', '/workbench/manufacturing']
const get = (path: string, role = 'technical', status = 200) =>
  call(role, path, 'GET', undefined, status)
const dashboard = (
  path = '/dashboard',
  role = 'technical',
): Promise<NpiDashboard> => get(path, role)
const create = async (
  code: string,
  kit: number,
  due: number,
  other = false,
): Promise<string> => {
  const owner = other ? 'admin' : 'technical'
  return (
    await call(
      owner,
      '/projects',
      'POST',
      {
        code,
        name: '直接交付电机',
        motorModel: 'YE5-250M-4 55kW',
        technicalOwnerId: actors[owner]!.id,
        manufacturingOwnerId: actors[other ? 'nextMfg' : 'manufacturing']!.id,
        requiredKitDate: at(kit),
        prototypeRequiredDate: at(due),
      },
      201,
    )
  ).id
}
type Item = ProjectDetail['items'][number]
const promise = (item: Item, offset: number, reason = ''): Promise<Item> =>
  call('manufacturing', '/tracking/' + item.id + '/promise', 'POST', {
    expectedVersion: item.version,
    committedDate: at(offset),
    reason,
    supplier: '仅导出及详情可见的供应商',
  })
const complete = (item: Item, role = 'manufacturing') =>
  call(role, '/tracking/' + item.id + '/complete', 'POST', {
    expectedVersion: item.version,
    actualCompleteDate: day,
  })
const order = (
  a: Pick<Item, 'requiredDate' | 'id'>,
  b: Pick<Item, 'requiredDate' | 'id'>,
) => a.requiredDate.localeCompare(b.requiredDate) || a.id.localeCompare(b.id)
const ids = (items: { id: string }[]) => items.map((i) => i.id).sort()
const pending = (p: ProjectDetail) =>
  p.currentNpiStage === 'completed'
    ? []
    : p.items
        .filter(
          (i) =>
            (i.trackingEnabled || i.affectsKit) &&
            ['pending_reply', 'overdue'].includes(i.status),
        )
        .sort(order)
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v))
try {
  const main = await create('BENCH-A', 2, 6)
  const secondary = await create('BENCH-B', -2, 7)
  const finished = await create('BENCH-C', -2, 0)
  const delayed = await create('BENCH-D', -3, -1)
  const { items }: ProjectDetail = await f.importBom(main, 64)
  const parts = items.filter((i) => i.sourceType === 'ERP_BOM')
  const first = await promise(parts[0]!, 1)
  const changed = await promise(first, 3, '上次调整')
  await db.execute(
    sql`update npi_promise_history set changed_at=changed_at-interval '3 days' where program_id=${main}`,
  )
  const late = await promise(changed, -1, '今日改期')
  await promise(parts[2]!, 8)
  await complete(parts[1]!, 'peer')
  await f.importBom(secondary, 3)
  await f.importBom(secondary, 3, true)
  for (const id of [finished, delayed]) {
    await complete((await f.detail(id)).items[0])
    await db
      .update(s.npiProjects)
      .set({ currentNpiStage: 'completed' })
      .where(eq(s.npiProjects.programId, id))
  }
  const details: ProjectDetail[] = await Promise.all(
    [main, secondary, finished, delayed].map((id) => f.detail(id)),
  )
  const [a, b] = details
  assert.equal(b!.bomReviewCount, 1)
  assert.equal(b!.untrackedBomCount, 1)
  const full = await dashboard('/dashboard?include=items')
  const expected = details.flatMap(pending).sort(order)
  assert.ok(expected.length > 5)
  await test('dashboard aliases return slim summaries and preserve delivery, kit, BOM review and completion metrics', async () => {
    for (const path of aliases) {
      const summary = await dashboard(path)
      assert.deepEqual(ids(summary.projects), ids(details))
      assert.deepEqual(summary.metrics, dashboardMetrics(details, day))
      assert.equal(summary.metrics.onTimeRate, 50)
      assert.ok(
        bytes(summary) < bytes(full) * 0.4,
        'dashboard must not scale with all 64 task payloads',
      )
      assert.doesNotMatch(JSON.stringify(summary), /仅导出及详情可见的供应商/)
      for (const p of summary.projects) {
        const original = details.find((d) => d.id === p.id)!
        for (const key of ['items', 'history', 'events'])
          assert.ok(!Object.hasOwn(p, key), key)
        for (const key of [
          'kit',
          'riskStatus',
          'lifecycle',
          'bomReviewCount',
          'untrackedBomCount',
          'openIssueCount',
        ] as const)
          assert.deepEqual(p[key], original[key], key)
        assert.deepEqual(p.completion, projectCompletion(original))
        const rows = original.items.filter(
          (i) =>
            (i.trackingEnabled || i.affectsKit) &&
            !['MANUFACTURING', 'LEGACY_NODE'].includes(i.sourceType) &&
            i.bomReference?.current !== false,
        )
        assert.equal(p.delivery.total, rows.length + original.untrackedBomCount)
        assert.equal(
          p.delivery.done,
          rows.filter((i) => i.actualCompleteDate).length,
        )
        assert.equal(
          p.delivery.pending,
          rows.filter((i) => !i.currentCommittedDate && !i.actualCompleteDate)
            .length,
        )
        assert.equal(
          p.delivery.late,
          rows.filter((i) => i.status === 'overdue').length,
        )
        assert.deepEqual(
          summarizeProject(p, new Map(), day).action,
          summarizeProject(original, new Map(), day).action,
        )
        assert.equal(p.todoCount, pending(original).length)
      }
      const preview = summary.projects.flatMap((p) => p.todos).sort(order)
      assert.deepEqual(
        preview.map((i) => i.id),
        expected.slice(0, 5).map((i) => i.id),
      )
      assert.equal(
        new Set(expected.slice(0, 5).map((i) => i.programId)).size,
        2,
      )
    }
  })
  await test('full todo list preserves project ownership, exact totals and per-project date/id order without loading material details', async () => {
    const rows = await dashboard('/dashboard?include=todos')
    const tasks = rows.projects.flatMap((p) => p.todos).sort(order)
    assert.deepEqual(
      tasks.map((i) => i.id),
      expected.map((i) => i.id),
    )
    for (const p of rows.projects) {
      assert.ok(!Object.hasOwn(p, 'items'))
      assert.equal(p.todos.length, p.todoCount)
      const expectedRows = pending(details.find((d) => d.id === p.id)!)
      assert.deepEqual(
        p.todos.map((t) => t.id),
        expectedRows.map((i) => i.id),
      )
    }
  })
  await test('today activity agrees with full export, excludes older changes and preserves actual operators', async () => {
    const { todayActivity: activity } = await dashboard()
    assert.deepEqual(activity, full.todayActivity)
    assert.equal(activity.day, day)
    assert.deepEqual(
      activity.newOverdue.map((i) => i.itemId),
      [late.id],
    )
    assert.deepEqual(
      activity.promiseChanges.map((i) => [
        i.itemId,
        i.oldDate,
        i.newDate,
        i.reason,
      ]),
      [[late.id, at(3), at(-1), '今日改期']],
    )
    const completion = activity.completions.find(
      (i) => i.itemId === parts[1]!.id,
    )!
    assert.equal(completion.projectId, main)
    assert.equal(completion.actorName, '交付验证-peer')
    assert.equal(completion.actualDate, day)
    assert.equal(activity.completions.length, 3)
  })
  await test('workspace defers event and promise history while preserving current tasks and all-time date change counts', async () => {
    const path = '/projects/' + main
    const light: ProjectDetail = await get(path + '?view=workspace')
    assert.ok(a!.events.length && a!.history.length)
    assert.deepEqual(light.history, [])
    assert.deepEqual(light.events, [])
    assert.deepEqual(light.items, a!.items)
    assert.deepEqual(light.kit, a!.kit)
    assert.equal(light.items.find((t) => t.id === late.id)!.changeCount, 2)
    assert.equal(light.items.find((t) => t.id === parts[2]!.id)!.changeCount, 0)
    assert.deepEqual(await get(path + '/promise-history'), a!.history)
    assert.ok(bytes(light) < bytes(a))
    const events = await get(path + '/events?limit=2')
    assert.equal(events.projectId, main)
    assert.deepEqual(
      events.items.map((event: { id: string }) => event.id),
      a!.events.slice(0, 2).map((event) => event.id),
    )
    assert.equal(events.nextCursor, events.items[1].id)
  })
  await test('explicit delivery exports match detail, constrain IDs to caller access, and omit trash and unauthorized activity', async () => {
    const hidden = await create('BENCH-PRIVATE', 0, 2, true)
    const privateTask = (await get('/projects/' + hidden, 'admin')).items[0]
    await complete(privateTask, 'nextMfg')
    const removed = await create('BENCH-TRASH', 0, 2)
    const deleted = await f.detail(removed)
    await call('technical', '/projects/' + removed + '/trash', 'POST', {
      action: 'delete',
      expectedVersion: deleted.version,
      confirmCode: deleted.code,
      reason: '回收站隔离',
    })
    const selection =
      '?include=items&ids=' + [main, secondary, hidden, removed].join(',')
    for (const path of aliases) {
      for (const role of ['technical', 'peer', 'manufacturing']) {
        const batch = await dashboard(path + selection, role)
        assert.deepEqual(ids(batch.projects), [main, secondary].sort())
        for (const row of batch.projects)
          assert.deepEqual(
            row.items,
            details.find((d) => d.id === row.id)!.items,
          )
        for (const secret of [hidden, privateTask.id, removed])
          assert.ok(!JSON.stringify(batch).includes(secret))
        assert.deepEqual(
          batch.todayActivity.completions.map((i) => i.itemId),
          [parts[1]!.id],
        )
      }
      for (const role of ['procurement', 'process'])
        await get(path + selection, role, 403)
      const admin = await dashboard(path + selection, 'admin')
      assert.deepEqual(ids(admin.projects), [main, secondary, hidden].sort())
    }
    const single = await dashboard('/dashboard?include=items&ids=' + main)
    assert.deepEqual(ids(single.projects), [main])
    assert.deepEqual(single.projects[0]!.items, a!.items)
    assert.match(JSON.stringify(single), /仅导出及详情可见的供应商/)
    const allowed = await dashboard('/dashboard?include=items')
    assert.deepEqual(ids(allowed.projects), ids(details))
    for (const row of allowed.projects)
      assert.deepEqual(row.items, details.find((d) => d.id === row.id)!.items)
    await get('/dashboard?include=items&ids=' + main + ',bad-id', 'admin', 422)
    await get(
      '/dashboard?include=items&ids=' +
        Array.from({ length: 101 }, () => crypto.randomUUID()).join(','),
      'admin',
      422,
    )
    for (const suffix of ['?view=workspace', '/promise-history']) {
      await get('/projects/' + hidden + suffix, 'technical', 403)
      await get('/projects/' + removed + suffix, 'admin', 404)
      await get('/projects/' + main + suffix, 'procurement', 403)
    }
  })
} finally {
  await f.closeDatabase()
}
