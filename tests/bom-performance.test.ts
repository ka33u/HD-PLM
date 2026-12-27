// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict'
import test from 'node:test'
import { deliveryFixture } from './helpers/delivery-fixture'
import type { BomRow } from '../src/lib/npi/bom'
import type { ProjectWorkbench } from '../src/lib/npi/project-workbench'

const f = await deliveryFixture('hd_bom_performance')
const { call, actors } = f
const displayRow = ({ trackingSuggestion, ...row }: BomRow) => ({
  ...row,
  rawData: {},
})
try {
  await test('compact BOM keeps order, detail fields and version scope without sending a duplicate tree', async () => {
    const id = await f.project()
    const base = '/projects/' + id + '/bom/'
    const initial = await f.importBom(id, 110)
    const full = await call('technical', base + 'tree')
    assert.equal(full.rows.length, 110)
    assert.equal(full.nodes.length, 110)
    assert.ok(Object.keys(full.rows[0].rawData).length)
    const compact = await call('technical', base + 'tree?format=compact')
    assert.equal(compact.nodes, undefined)
    assert.equal(compact.importId, initial.activeBomImportId)
    assert.deepEqual(compact.rows, full.rows.map(displayRow))
    assert.ok(
      Buffer.byteLength(JSON.stringify(compact)) <
        Buffer.byteLength(JSON.stringify(full)) / 2,
    )
    assert.deepEqual(
      (await call('technical', base + 'reconciliation')).items,
      [],
    )
    await f.importBom(id, 111, true)
    const old = await call(
      'technical',
      base + 'tree?format=compact&importId=' + initial.activeBomImportId,
    )
    assert.deepEqual(
      old.rows.map((r: BomRow) => r.id),
      full.rows.map((r: BomRow) => r.id),
    )
    const current = await call('technical', base + 'tree?format=compact')
    const review = await call('technical', base + 'reconciliation')
    assert.equal(review.items.length, 1)
    const changed = review.items[0]
    assert.equal(changed.oldRow.id, full.rows[0].id)
    assert.equal(changed.changeType, 'QTY_CHANGED')
    assert.equal(changed.suggestedId, current.rows[0].id)
    assert.match(changed.oldPath, /PART-0/)
    assert.match(changed.candidates[0].path, /PART-0/)
    const another = await f.project()
    await call(
      'technical',
      '/projects/' +
        another +
        '/bom/tree?format=compact&importId=' +
        current.importId,
      'GET',
      undefined,
      404,
    )
    await call(
      'procurement',
      base + 'tree?format=compact',
      'GET',
      undefined,
      403,
    )
    const list: ProjectWorkbench = await call(
      'technical',
      '/workbench/projects?kind=manufacturing',
    )
    assert.equal(list.projects.find((r) => r.id === id)?.counts.review, 1)
  })
  await test('workbench counts agree with scoped detail after a transfer, risk and completion', async () => {
    const id = await f.project()
    const initial = await f.importBom(id, 6)
    const parts = initial.items.filter(
      (r: { sourceType: string }) => r.sourceType === 'ERP_BOM',
    )
    await call('technical', '/projects/' + id + '/bom/assign', 'POST', {
      items: [{ id: parts[0].bomItemId, expectedVersion: parts[0].version }],
      ownerId: actors.procurement!.id,
      reason: '转为外购件',
    })
    await call('peer', '/tracking/' + parts[1].id + '/promise', 'POST', {
      expectedVersion: parts[1].version,
      committedDate: '2027-12-20',
    })
    await call('peer', '/tracking/' + parts[2].id + '/complete', 'POST', {
      expectedVersion: parts[2].version,
      actualCompleteDate: '2026-03-10',
    })
    for (const [role, kind] of [
      ['technical', 'manufacturing'],
      ['peer', 'manufacturing'],
      ['admin', 'procurement'],
      ['buyerPeer', 'procurement'],
    ] as const) {
      const url = '/workbench/projects?kind=' + kind
      const list: ProjectWorkbench = await call(role, url)
      const detail: ProjectWorkbench = await call(
        role,
        url + '&projectId=' + id + '&format=compact',
      )
      assert.equal(list.rows.length, 0)
      assert.equal(list.items.length, 0)
      assert.deepEqual(
        detail.project,
        list.projects.find((p) => p.id === id),
      )
      assert.deepEqual(detail.project?.counts, {
        issues: 0,
        total: detail.items.length,
        review: 0,
        unfinished: detail.items.filter((r) => !r.actualCompleteDate).length,
        pending: detail.items.filter(
          (r) => !r.actualCompleteDate && !r.currentCommittedDate,
        ).length,
        completed: detail.items.filter((r) => r.actualCompleteDate).length,
        risk: detail.items.filter((r) => ['overdue', 'risk'].includes(r.status))
          .length,
      })
      assert.ok(
        detail.rows.every(
          (r) => Object.keys(r.rawData).length === 0 && !r.trackingSuggestion,
        ),
      )
      assert.equal(detail.rows.length, role === 'buyerPeer' ? 1 : 6)
      if (role === 'buyerPeer')
        assert.equal(detail.rows[0].id, parts[0].bomItemId)
      if (kind === 'manufacturing') assert.equal(detail.project?.counts.risk, 1)
    }
    await call(
      'outsider',
      '/workbench/projects?kind=procurement&projectId=' +
        id +
        '&format=compact',
      'GET',
      undefined,
      404,
    )
  })
} finally {
  await f.closeDatabase()
}
