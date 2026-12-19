// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict'
import test from 'node:test'
import { today } from '../src/lib/npi/domain'
import type {
  ProcessDetail,
  ProcessHistoryEntry,
  ProcessProject,
} from '../src/lib/npi/process'
import { deliveryFixture } from './helpers/delivery-fixture'
import { photoForm, processPhoto } from './helpers/lifecycle-fixture'

const f = await deliveryFixture('hd_process')
const { app } = await import('../src/server/app')
const day = today()
const offset = (n: number) =>
  new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10)
const path = (id: string) => '/process/projects/' + id
const projects = (role = 'process'): Promise<ProcessProject[]> =>
  f.call(role, '/process/projects')
const detail = (id: string, role = 'process'): Promise<ProcessDetail> =>
  f.call(role, path(id))
const history = (
  id: string,
  role = 'process',
  status = 200,
): Promise<ProcessHistoryEntry[]> =>
  f.call(role, '/process/records/' + id + '/history', 'GET', undefined, status)
const post = (pid: string, data: unknown, status = 200, role = 'process') =>
  f.call(role, path(pid), 'POST', data, status)
const plan = () => ({
  id: crypto.randomUUID(),
  expectedVersion: 0,
  action: 'save',
  kind: 'process',
  title: '验证新绕线工艺',
  ownerId: f.actors.process!.id,
  dueDate: day,
})
type Version = { id: string; version: number }
const change = (r: Version, action: string, note: string) => ({
  id: r.id,
  expectedVersion: r.version,
  action,
  note,
})
const follow = (r: Version, status: string, note = '首件试制完成') => ({
  ...change(r, 'follow', note),
  status,
  followDate: day,
})
async function counts(
  id: string,
  count: number,
  open: number,
  overdue: number,
  rework: number,
) {
  const dashboard = await f.call('technical', '/dashboard')
  const displayed = dashboard.projects.find(
    (project: { id: string }) => project.id === id,
  )
  assert.ok(displayed)
  assert.deepEqual(
    displayed.processSummary,
    open ? { open, overdue, rework } : undefined,
  )
  const listed = (await projects()).find((p) => p.id === id)
  assert.ok(listed)
  for (const p of [listed, (await detail(id)).project]) {
    assert.equal(p.id, id)
    assert.deepEqual(
      [p.count, p.open, p.overdue, p.rework],
      [count, open, overdue, rework],
    )
  }
}
const delivery = (pid: string, category = 'tooling') =>
  f.call(
    'technical',
    '/projects/' + pid + '/external-items',
    'POST',
    {
      category,
      trackingType: 'material',
      name: '绕线定位夹具',
      specification: 'J-012',
      qty: '1',
      unit: '套',
      ownerId: f.actors.manufacturing!.id,
      requiredDate: offset(3),
      requestId: crypto.randomUUID(),
    },
    201,
  )

try {
  await test('process staff, administrator and project owner share the register without granting other project permissions', async () => {
    const id = await f.project()
    const r = await post(id, plan(), 200, 'technical')
    for (const role of ['process', 'processPeer', 'admin', 'technical']) {
      const data = await detail(id, role)
      assert.equal(data.canWrite, true)
      assert.equal(data.records[0].id, r.id)
    }
    for (const role of ['process', 'admin'])
      assert((await projects(role)).some((p) => p.id === id))
    const candidates = (await detail(id)).owners.map((o) => o.id)
    for (const role of ['process', 'processPeer', 'admin', 'technical'])
      assert(candidates.includes(f.actors[role]!.id))
    for (const role of [
      'manufacturing',
      'quality',
      'procurement',
      'supervisor',
    ])
      assert(!candidates.includes(f.actors[role]!.id))
    for (const role of ['supervisor', 'manufacturing', 'peer']) {
      assert.equal((await detail(id, role)).canWrite, false)
      assert.equal((await history(r.id, role)).length, 1)
      await post(id, plan(), 403, role)
      await post(id, follow(r, 'completed'), 403, role)
    }
    for (const role of ['quality', 'procurement', 'nextMfg']) {
      await f.call(role, path(id), 'GET', undefined, 403)
      await post(id, plan(), 403, role)
      await history(r.id, role, 403)
    }
    for (const role of [
      'technical',
      'quality',
      'procurement',
      'manufacturing',
      'supervisor',
    ]) {
      await f.call(role, '/process/projects', 'GET', undefined, 403)
    }
    await f.call('process', '/projects/' + id, 'GET', undefined, 403)
    await f.call(
      'process',
      '/projects/' + id + '/stage',
      'PATCH',
      {
        currentNpiStage: 'manufacturing',
        expectedVersion: (await f.detail(id)).version,
        drawingCompleteDate: day,
      },
      403,
    )
    const unrelated = await f.call(
      'admin',
      '/projects',
      'POST',
      {
        name: '其他项目',
        motorModel: 'YE3',
        technicalOwnerId: f.actors.admin!.id,
        manufacturingOwnerId: f.actors.nextMfg!.id,
        requiredKitDate: day,
        prototypeRequiredDate: day,
      },
      201,
    )
    const other = await post(unrelated.id, plan(), 200, 'admin')
    await f.call('technical', path(unrelated.id), 'GET', undefined, 403)
    await post(unrelated.id, plan(), 403, 'technical')
    await history(other.id, 'technical', 403)
    await counts(id, 1, 1, 0, 0)
  })

  await test('new tooling can reference only a real delivery tool in this project; validation and physical delivery stay independent', async () => {
    const id = await f.project()
    const other = await f.project()
    const tool = await delivery(id)
    const external = await delivery(id, 'material')
    const foreignTool = await delivery(other)
    const whole = (await f.detail(id)).items.find(
      (i: { sourceType: string }) => i.sourceType === 'WHOLE_MACHINE',
    )
    const form = {
      ...plan(),
      kind: 'tooling',
      title: '绕线夹具精度验证',
      part: '定子绕线',
      toolingId: tool.id,
    }
    for (const toolingId of [
      external.id,
      whole.id,
      foreignTool.id,
      crypto.randomUUID(),
    ]) {
      await post(id, { ...form, toolingId }, 422)
    }
    const created = await post(id, form)
    assert.equal(created.toolingId, tool.id)
    assert.equal(created.kind, 'tooling')
    assert.equal(created.status, 'planned')
    await post(other, follow(created, 'completed'), 404)
    const linked = await detail(id)
    assert.deepEqual(
      linked.tools.map((t) => t.id),
      [tool.id],
    )
    assert.equal(linked.tools[0].specification, 'J-012')
    const done = await post(id, follow(created, 'completed', '夹具试装合格'))
    assert.equal(done.status, 'completed')
    assert.equal((await detail(id)).tools[0].actualCompleteDate, null)
    const promised = await f.call(
      'manufacturing',
      '/tracking/' + tool.id + '/promise',
      'POST',
      {
        expectedVersion: tool.version,
        committedDate: offset(2),
      },
    )
    assert.equal((await detail(id)).tools[0].currentCommittedDate, offset(2))
    await f.call(
      'manufacturing',
      '/tracking/' + tool.id + '/complete',
      'POST',
      {
        expectedVersion: promised.version,
        actualCompleteDate: day,
      },
    )
    const updated = await detail(id)
    assert.equal(updated.tools[0].actualCompleteDate, day)
    assert.equal(updated.records[0].version, done.version)
    assert.equal((await f.detail(id)).items.length, 3)
    assert.equal((await history(done.id)).length, 2)
  })

  await test('same tool may support a process plan, but two active tooling registers cannot double-count it', async () => {
    const id = await f.project()
    const tool = await delivery(id)
    const form = {
      ...plan(),
      kind: 'tooling',
      title: '夹具定位复核',
      toolingId: tool.id,
    }
    const first = await post(id, form)
    const duplicate = { ...form, id: crypto.randomUUID() }
    await post(id, duplicate, 409)
    const processPlan = await post(id, { ...plan(), toolingId: tool.id })
    assert.equal(processPlan.toolingId, tool.id)
    await counts(id, 2, 2, 0, 0)
    await post(id, change(first, 'void', '替换夹具验证计划'))
    const replacement = await post(id, duplicate)
    assert.equal(replacement.toolingId, tool.id)
    await counts(id, 2, 2, 0, 0)
    assert.equal((await history(first.id))[0].action, 'void')
  })

  await test('plan, trial, rework, revalidation, completion and reopening keep ordered actor snapshots and clear active reminders', async () => {
    const id = await f.project()
    await counts(id, 0, 0, 0, 0)
    const original = {
      ...plan(),
      description: '试制并复查端部高度',
      dueDate: offset(-1),
    }
    const first = await post(id, original)
    assert.equal(first.overdue, true)
    assert.equal(first.ownerId, original.ownerId)
    assert.equal(first.programId, id)
    assert.equal(first.status, 'planned')
    await counts(id, 1, 1, 1, 0)
    const working = await post(id, follow(first, 'working'))
    const edit = {
      ...original,
      title: '定子绕组端部成型工艺',
      part: '定子线圈',
      ownerId: f.actors.processPeer!.id,
      dueDate: day,
      expectedVersion: working.version,
    }
    const revised = await post(id, edit, 200, 'admin')
    assert.equal(revised.status, 'working')
    assert.equal(revised.ownerId, edit.ownerId)
    assert.equal(revised.part, edit.part)
    assert.equal(revised.overdue, false)
    await counts(id, 1, 1, 0, 0)
    const check = await post(
      id,
      follow(revised, 'verifying', '测量首件绕组高度'),
    )
    const fail = await post(
      id,
      follow(check, 'rework', '端部高度超差，调整限位块'),
      200,
      'processPeer',
    )
    assert.equal(fail.latestNote, '端部高度超差，调整限位块')
    assert.equal(fail.completedDate, null)
    await counts(id, 1, 1, 0, 1)
    const repeat = await post(
      id,
      follow(fail, 'verifying', '限位已修正，复验三件'),
    )
    const done = await post(
      id,
      follow(repeat, 'completed', '复验三件均合格'),
      200,
      'technical',
    )
    assert.equal(done.completedDate, day)
    assert.equal(done.followDate, day)
    await counts(id, 1, 0, 0, 0)
    await post(id, follow(done, 'working'), 400)
    await post(id, change(done, 'reopen', '   '), 422)
    const reopened = await post(id, change(done, 'reopen', '新增规格需验证'))
    assert.equal(reopened.status, 'working')
    assert.equal(reopened.completedDate, null)
    await counts(id, 1, 1, 0, 0)
    await post(id, change(reopened, 'void', ''), 422)
    const voided = await post(id, change(reopened, 'void', '改为独立验证单'))
    assert.equal(voided.status, 'voided')
    await post(id, change(voided, 'reopen', '不得恢复已作废记录'), 400)
    await counts(id, 0, 0, 0, 0)
    const logs = await history(first.id)
    assert.deepEqual(
      logs.map((h) => h.action),
      [
        'void',
        'reopen',
        'follow',
        'follow',
        'follow',
        'follow',
        'save',
        'follow',
        'save',
      ],
    )
    assert.deepEqual(
      logs.map((h) => h.record.version),
      [9, 8, 7, 6, 5, 4, 3, 2, 1],
    )
    assert.equal(logs[0].note, '改为独立验证单')
    assert.equal(logs[2].actorName, (await detail(id, 'technical')).actorName)
    assert.equal(logs[4].actorName, (await detail(id, 'processPeer')).actorName)
    assert.equal(logs[4].record.status, 'rework')
    assert.equal(logs[4].note, fail.latestNote)
    assert.equal(logs[8].record.title, original.title)
    assert.equal(logs[8].record.ownerId, original.ownerId)
    assert.equal(logs[8].record.dueDate, original.dueDate)
  })

  await test('invalid plans, backdated progress, and stale or concurrent changes cannot overwrite accepted work', async () => {
    const id = await f.project()
    const form = plan()
    for (const values of [
      { title: '  ' },
      { title: '工'.repeat(201) },
      { part: '件'.repeat(301) },
      { description: '文'.repeat(4001) },
      { kind: 'unknown' },
      { ownerId: '' },
      { ownerId: f.actors.procurement!.id },
      { dueDate: '' },
      { dueDate: '2025-02-29' },
    ])
      await post(id, { ...form, ...values }, 422)
    assert.equal((await detail(id)).records.length, 0)
    const first = await post(id, form)
    await post(
      id,
      { ...form, kind: 'tooling', expectedVersion: first.version },
      422,
    )
    for (const values of [
      { note: '  ' },
      { note: '试'.repeat(4001) },
      { followDate: '' },
      { followDate: offset(1) },
      { followDate: '2026-02-31' },
    ]) {
      await post(id, { ...follow(first, 'working'), ...values }, 422)
    }
    const active = await post(id, follow(first, 'working'))
    await post(
      id,
      { ...follow(active, 'verifying'), followDate: offset(-1) },
      422,
    )
    await post(id, follow(first, 'completed'), 409)
    const results = await Promise.all(
      ['process', 'processPeer'].map((role) => {
        const actor = f.actors[role]!
        return app.request('http://localhost:3490/api/v1/npi' + path(id), {
          method: 'POST',
          headers: {
            cookie: 'session=' + actor.token,
            origin: 'http://localhost:3490',
            'x-npi-actor': actor.id,
            'content-type': 'application/json',
          },
          body: JSON.stringify(follow(active, 'verifying', '复核人-' + role)),
        })
      }),
    )
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
    const accepted = (await results.find((r) => r.status === 200)!.json()) as {
      latestNote: string
    }
    const logs = await history(first.id)
    assert.equal(logs.length, 3)
    assert.equal(logs[0].note, accepted.latestNote)
    assert.equal((await detail(id)).records[0].version, active.version + 1)
  })

  await test('process evidence follows record access, versioning, archiving and completion rules', async () => {
    const id = await f.project()
    const r = await post(id, plan())
    const files = '/files/process/' + r.id
    const read = (role = 'process') => f.call(role, files)
    const content = (fileId: string, role: string) =>
      app.request('http://localhost:3490/api/v1/npi/file-content/' + fileId, {
        headers: { cookie: 'session=' + f.actors[role]!.token },
      })
    const upload = (version: number, status = 201, role = 'process') =>
      f.call(role, files, 'POST', photoForm(version), status)
    const archive = (
      fileId: string,
      version: number,
      status = 200,
      role = 'processPeer',
    ) =>
      f.call(
        role,
        '/file-archive/' + fileId,
        'POST',
        {
          reason: '更换试制现场照片',
          expectedRecordVersion: version,
        },
        status,
      )

    assert.equal((await read()).canUpload, true)
    await f.call('procurement', files, 'GET', undefined, 403)
    await upload(r.version, 403, 'manufacturing')
    const file = await upload(r.version)
    const uploaded = await read('manufacturing')
    assert.equal(uploaded.recordVersion, r.version + 1)
    assert.equal(uploaded.canUpload, false)
    assert.equal(uploaded.canArchive, false)
    assert.equal(uploaded.files[0].id, file.id)
    assert.equal(uploaded.files[0].category, 'evidence')
    assert.equal(
      (await f.call('technical', '/files/project/' + id)).files.length,
      0,
    )
    const download = await content(file.id, 'manufacturing')
    assert.equal(download.status, 200)
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), processPhoto)
    assert.equal((await content(file.id, 'procurement')).status, 403)
    await post(id, follow(r, 'completed'), 409)
    await upload(r.version, 409)
    await archive(file.id, uploaded.recordVersion, 403, 'supervisor')
    await archive(file.id, r.version, 409)
    await archive(file.id, uploaded.recordVersion)
    const archived = await read()
    assert.equal(archived.recordVersion, uploaded.recordVersion + 1)
    assert.ok(archived.files[0].archivedAt)
    assert.equal(archived.files[0].archiveReason, '更换试制现场照片')
    assert.equal((await content(file.id, 'technical')).status, 200)

    const replacement = await upload(archived.recordVersion, 201, 'technical')
    const current = (await detail(id)).records[0]
    assert.equal(current.version, archived.recordVersion + 1)
    const done = await post(id, follow(current, 'completed'))
    const frozen = await read('admin')
    assert.equal(frozen.canUpload, false)
    assert.equal(frozen.canArchive, false)
    await upload(done.version, 400, 'admin')
    await archive(replacement.id, done.version, 400)
    assert.equal((await content(replacement.id, 'processPeer')).status, 200)
    assert.equal((await read()).recordVersion, done.version)
  })

  await test('deleted projects hide records and history until restored without losing progress', async () => {
    const id = await f.project()
    const initial = await post(id, plan())
    const current = await post(id, follow(initial, 'working'))
    const p = await f.detail(id)
    const deleted = await f.call(
      'technical',
      '/projects/' + id + '/trash',
      'POST',
      {
        action: 'delete',
        confirmCode: p.code,
        expectedVersion: p.version,
        reason: '工艺项目暂缓',
      },
    )
    assert(!(await projects()).some((row) => row.id === id))
    await f.call('process', path(id), 'GET', undefined, 404)
    await post(id, follow(current, 'completed'), 404)
    await history(current.id, 'process', 404)
    await f.call('admin', '/project-trash/restore', 'POST', {
      projects: [{ id, expectedVersion: deleted.version }],
      reason: '恢复试制',
    })
    await counts(id, 1, 1, 0, 0)
    assert.equal((await detail(id)).records[0].latestNote, current.latestNote)
    assert.equal((await history(current.id)).length, 2)
  })

  await test('an overdue process is advisory, while the existing delivery checks and closed-project protections remain effective', async () => {
    const id = await f.project()
    const r = await post(id, { ...plan(), dueDate: offset(-2) })
    await counts(id, 1, 1, 1, 0)
    const advance = async (stage: string, status = 200) =>
      f.call(
        'admin',
        '/projects/' + id + '/stage',
        'PATCH',
        {
          expectedVersion: (await f.detail(id)).version,
          currentNpiStage: stage,
          drawingCompleteDate: day,
        },
        status,
      )
    for (const stage of ['manufacturing', 'prototype', 'test', 'trial'])
      await advance(stage)
    await advance('completed', 409)
    const whole = (await f.detail(id)).items[0]
    await f.call(
      'manufacturing',
      '/tracking/' + whole.id + '/complete',
      'POST',
      {
        expectedVersion: whole.version,
        actualCompleteDate: day,
      },
    )
    await advance('completed')
    await counts(id, 1, 0, 0, 0)
    for (const role of ['admin', 'technical', 'process']) {
      const data = await detail(id, role)
      assert.equal(data.canWrite, false)
      assert.equal(data.project.stage, 'completed')
      assert.equal(data.project.overdue, 0)
      assert.equal(data.records[0].status, 'planned')
      assert.equal(data.records[0].overdue, false)
      await post(id, follow(r, 'completed'), 400, role)
    }
    assert.equal((await history(r.id)).length, 1)
  })
} finally {
  await f.closeDatabase()
}
