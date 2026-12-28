import { manufacturingTestDepartments } from './helpers/manufacturing-department'
import { lifecyclePayload, photoForm } from './helpers/lifecycle-fixture'
import { today } from '../src/lib/npi/domain'
import type { ProjectDocuments } from '../src/lib/npi/file-service'
import 'dotenv/config'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
if (
  !process.env.TEST_DATABASE_URL ||
  !new URL(process.env.TEST_DATABASE_URL).pathname.endsWith('_test')
)
  throw new Error('Explicit _test database required')
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL
process.env.ATTACHMENT_ROOT = await mkdtemp(join(tmpdir(), 'npi-file-test-'))
const base = 'http://localhost:3497'
process.env.BASE_URL = base
const { app } = await import('../src/server/app')
const { db, closeDatabase } = await import('../src/lib/db')
const { users } = await import('../src/lib/db/schema/users')
const schema = await import('../src/lib/db/schema/npi')
const { createSession } = await import('../src/lib/auth/session')
const { attachmentPath } = await import('../src/lib/npi/file-service')
await migrate(db, { migrationsFolder: 'migrations' })
const actors: Record<string, { id: string; token: string }> = {}
for (const role of [
  'technical',
  'manufacturing',
  'procurement',
  'supervisor',
  'otherBuyer',
  'quality',
  'process',
  'unassigned',
]) {
  const id = crypto.randomUUID()
  await db.insert(users).values({
    id,
    name: '附件验收-' + role,
    email: id + '@files.test.invalid',
    mustChangePassword: false,
  })
  await db.insert(schema.npiUserRoles).values({
    userId: id,
    role:
      role === 'otherBuyer'
        ? 'procurement'
        : role === 'unassigned'
          ? 'technical'
          : (role as 'technical'),
  })
  actors[role] = { id, token: (await createSession(id)).sessionToken }
}
await manufacturingTestDepartments(db, [actors.manufacturing!.id])
async function call(
  role: string,
  path: string,
  method = 'GET',
  body?: unknown,
) {
  const actor = actors[role]!,
    multipart = body instanceof FormData
  return app.request(base + '/api/v1/npi' + path, {
    method,
    headers: {
      origin: base,
      cookie: 'session=' + actor.token,
      'x-npi-actor': actor.id,
      ...(!multipart ? { 'content-type': 'application/json' } : {}),
    },
    body:
      body === undefined ? undefined : multipart ? body : JSON.stringify(body),
  })
}
const pdf = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n',
)
const upload = (
  requestId = crypto.randomUUID(),
  name = '规格.pdf',
  category = 'technical',
  bytes: Buffer = pdf,
  title = '规格资料',
) => {
  const f = new FormData()
  f.set(
    'file',
    new File([new Uint8Array(bytes)], name, { type: 'application/pdf' }),
  )
  f.set('requestId', requestId)
  f.set('category', category)
  f.set('title', title)
  return f
}
let project = '',
  tracking = '',
  issue = '',
  file = ''
try {
  const response = await call('technical', '/projects', 'POST', {
    name: '独立附件验收',
    motorModel: 'FILES',
    technicalOwnerId: actors.technical!.id,
    manufacturingOwnerId: actors.manufacturing!.id,
    requiredKitDate: '2026-10-15',
    prototypeRequiredDate: '2026-10-20',
  })
  assert.equal(response.status, 201)
  project = (await response.json()).id
  tracking = (
    await (
      await call('technical', `/projects/${project}/external-items`, 'POST', {
        name: '附件采购件',
        qty: '1',
        ownerId: actors.procurement!.id,
        requiredDate: '2026-10-12',
        affectsKit: true,
      })
    ).json()
  ).id
  issue = (
    await (
      await call('technical', `/projects/${project}/issues`, 'POST', {
        title: '附件异常',
        description: '验证问题照片与处理证据',
        severity: 'Medium',
        ownerId: actors.procurement!.id,
        targetDate: '2026-10-12',
      })
    ).json()
  ).id
  await test('Own attachment records store exact bytes, hashes and download disposition', async () => {
    const saved = await call(
      'technical',
      `/files/project/${project}`,
      'POST',
      upload(),
    )
    assert.equal(saved.status, 201)
    file = (await saved.json()).id
    const downloaded = await call('technical', `/file-content/${file}`)
    assert.equal(downloaded.status, 200)
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), pdf)
    assert.match(downloaded.headers.get('content-disposition')!, /attachment/)
    const [row] = await db
      .select()
      .from(schema.npiAttachments)
      .where(eq(schema.npiAttachments.id, file))
    assert.equal(row!.size, pdf.length)
    assert.equal(row!.fileHash.length, 64)
    assert.deepEqual(await readFile(attachmentPath(row!.storageKey)), pdf)
  })
  await test('Concurrent replay stores one file and conflicting reuse writes no bytes', async () => {
    const id = crypto.randomUUID(),
      before = (await readdir(process.env.ATTACHMENT_ROOT!)).length
    const a = await Promise.all([
      call('technical', `/files/project/${project}`, 'POST', upload(id)),
      call('technical', `/files/project/${project}`, 'POST', upload(id)),
    ])
    assert.deepEqual(
      a.map((r) => r.status),
      [201, 201],
    )
    const records = await Promise.all(a.map((r) => r.json()))
    assert.equal(records[0].id, records[1].id)
    assert.equal(
      (await readdir(process.env.ATTACHMENT_ROOT!)).length,
      before + 1,
    )
    assert.equal(
      (
        await call(
          'technical',
          `/files/project/${project}`,
          'POST',
          upload(id, '规格.pdf', 'technical', pdf, '冲突标题'),
        )
      ).status,
      409,
    )
    assert.equal(
      (await readdir(process.env.ATTACHMENT_ROOT!)).length,
      before + 1,
    )
  })
  await test('Purchasers access only their current task or assigned issue and can upload receipts', async () => {
    assert.equal(
      (await call('procurement', `/files/project/${project}`)).status,
      403,
    )
    assert.equal(
      (await call('otherBuyer', `/files/tracking/${tracking}`)).status,
      403,
    )
    assert.equal(
      (await call('procurement', `/file-content/${file}`)).status,
      403,
    )
    assert.equal(
      (await call('supervisor', `/files/project/${project}`, 'POST', upload()))
        .status,
      403,
    )
    assert.equal(
      (
        await call(
          'procurement',
          `/files/tracking/${tracking}`,
          'POST',
          upload(),
        )
      ).status,
      403,
    )
    const receipt = await call(
      'procurement',
      `/files/tracking/${tracking}`,
      'POST',
      upload(crypto.randomUUID(), '回执.pdf', 'receipt'),
    )
    assert.equal(receipt.status, 201)
    const id = (await receipt.json()).id
    await db
      .update(schema.npiTrackingItems)
      .set({ ownerId: actors.otherBuyer!.id })
      .where(eq(schema.npiTrackingItems.id, tracking))
    assert.equal((await call('procurement', `/file-content/${id}`)).status, 403)
    assert.equal((await call('otherBuyer', `/file-content/${id}`)).status, 200)
    assert.equal(
      (
        await call(
          'procurement',
          `/files/issue/${issue}`,
          'POST',
          upload(crypto.randomUUID(), '证据.pdf', 'issue'),
        )
      ).status,
      201,
    )
    assert.equal(
      (await call('otherBuyer', `/files/issue/${issue}`)).status,
      403,
    )
  })
  await test('Wrong extensions, invalid signatures, oversize and category mismatch are rejected without storage writes', async () => {
    const before = (await readdir(process.env.ATTACHMENT_ROOT!)).length
    for (const form of [
      upload(crypto.randomUUID(), 'run.exe'),
      upload(
        crypto.randomUUID(),
        'fake.pdf',
        'technical',
        Buffer.from('not a PDF'),
      ),
      upload(
        crypto.randomUUID(),
        'large.pdf',
        'technical',
        Buffer.alloc(5 * 1024 * 1024 + 1),
      ),
      upload(crypto.randomUUID(), 'file.pdf', 'receipt'),
    ]) {
      assert.ok(
        [413, 422].includes(
          (await call('technical', `/files/project/${project}`, 'POST', form))
            .status,
        ),
      )
    }
    assert.equal((await readdir(process.env.ATTACHMENT_ROOT!)).length, before)
    assert.throws(() => attachmentPath('../../.env'))
  })
  await test('Corrupted storage never downloads; archive requires reason and retains readable history', async () => {
    const [row] = await db
      .select()
      .from(schema.npiAttachments)
      .where(eq(schema.npiAttachments.id, file))
    await writeFile(attachmentPath(row!.storageKey), 'corruption')
    assert.equal((await call('technical', `/file-content/${file}`)).status, 409)
    await writeFile(attachmentPath(row!.storageKey), pdf)
    assert.equal(
      (await call('technical', `/file-archive/${file}`, 'POST', {})).status,
      422,
    )
    assert.equal(
      (
        await call('technical', `/file-archive/${file}`, 'POST', {
          reason: '新版替代',
        })
      ).status,
      200,
    )
    assert.equal(
      (
        await call('technical', `/file-archive/${file}`, 'POST', {
          reason: '重复',
        })
      ).status,
      409,
    )
    assert.equal((await call('technical', `/file-content/${file}`)).status, 200)
    const list = await (
      await call('technical', `/files/project/${project}`)
    ).json()
    assert.equal(
      list.files.find((f: { id: string }) => f.id === file).archiveReason,
      '新版替代',
    )
  })
  const path = `/projects/${project}/documents`
  const read = async (role = 'technical'): Promise<ProjectDocuments> => {
    const res = await call(role, path)
    assert.equal(res.status, 200)
    return res.json()
  }
  await test('project documents link text, evidence and report analysis by record, including edits and inactive history', async () => {
    const testId = crypto.randomUUID(),
      note = crypto.randomUUID()
    const stage = (id: string, data: unknown) =>
      call('technical', `/projects/${project}/lifecycle/${id}`, 'PUT', data)
    const record = lifecyclePayload('test')
    assert.equal(
      (await stage(testId, { ...record, action: 'record', expectedVersion: 0 }))
        .status,
      200,
    )
    assert.equal(
      (
        await stage(note, {
          ...lifecyclePayload('design'),
          action: 'submit',
          expectedVersion: 0,
        })
      ).status,
      200,
    )
    const form = upload(
      crypto.randomUUID(),
      '空载试验.pdf',
      'report',
      pdf,
      '空载报告',
    )
    form.set('expectedRecordVersion', '1')
    form.set('analysis', '空载电流与噪声均符合要求')
    form.set('conclusion', 'pass')
    const uploaded = await call(
      'technical',
      '/files/lifecycle/' + testId,
      'POST',
      form,
    )
    assert.equal(uploaded.status, 201)
    const reportId = (await uploaded.json()).id
    const evidence = upload(
      crypto.randomUUID(),
      '现场记录.pdf',
      'evidence',
      pdf,
      '仪器读数',
    )
    evidence.set('expectedRecordVersion', '2')
    assert.equal(
      (await call('technical', '/files/lifecycle/' + testId, 'POST', evidence))
        .status,
      201,
    )
    const docs = await read()
    assert.equal(docs.projectId, project)
    assert.ok(docs.canUpload && docs.canArchive)
    assert.doesNotMatch(
      JSON.stringify(docs),
      /storageKey|requestHash|requestId|fileHash/,
    )
    const direct = await (
      await call('technical', '/files/project/' + project)
    ).json()
    assert.deepEqual(
      docs.files.map((f) => f.id).sort(),
      direct.files.map((f: { id: string }) => f.id).sort(),
    )
    assert.ok(
      docs.files.some((f) => f.id === file && f.archiveReason === '新版替代'),
    )
    assert.ok(!docs.files.some((f) => f.id === reportId))
    const entry = docs.records.find((r) => r.id === testId)!
    assert.equal(entry.kind, 'lifecycle')
    assert.equal(entry.stage, 'test')
    assert.equal(entry.summary, record.data.fields.summary)
    assert.equal(entry.files.length, 2)
    const report = entry.files.find((f) => f.id === reportId)!
    assert.equal(report.analysis, '空载电流与噪声均符合要求')
    assert.equal(report.conclusion, 'pass')
    assert.ok(
      entry.files.some(
        (f) => f.category === 'evidence' && f.title === '仪器读数',
      ),
    )
    const plain = docs.records.find((r) => r.id === note)!
    assert.equal(plain.files.length, 0)
    assert.equal(plain.inactive, false)
    assert.equal(plain.status, 'submitted')
    assert.equal(
      (
        await stage(testId, {
          ...record,
          title: '空载复核',
          action: 'record',
          expectedVersion: 3,
        })
      ).status,
      200,
    )
    assert.equal(
      (
        await call('technical', '/file-archive/' + reportId, 'POST', {
          reason: '复测替代',
          expectedRecordVersion: 4,
        })
      ).status,
      200,
    )
    assert.equal(
      (
        await stage(testId, {
          action: 'cancel',
          reason: '重新验证',
          expectedVersion: 5,
        })
      ).status,
      200,
    )
    const latest = (await read()).records.filter((r) => r.id === testId)
    assert.equal(latest.length, 1)
    assert.equal(latest[0]!.title, '空载复核')
    assert.equal(latest[0]!.inactive, true)
    assert.equal(
      latest[0]!.files.find((f) => f.id === reportId)?.archiveReason,
      '复测替代',
    )
    assert.equal(
      (await call('supervisor', '/file-content/' + reportId)).status,
      200,
    )
  })
  await test('source-specific permissions never grant project-wide access, and parent links stay project-scoped', async () => {
    const q = crypto.randomUUID(),
      p = crypto.randomUUID()
    assert.equal(
      (
        await call('quality', '/quality/projects/' + project, 'POST', {
          id: q,
          kind: 'sample',
          title: '样机质量报告',
          version: 0,
          data: { reportNo: 'Q-73' },
        })
      ).status,
      200,
    )
    assert.equal(
      (
        await call('process', '/process/projects/' + project, 'POST', {
          id: p,
          kind: 'process',
          title: '工艺验证',
          ownerId: actors.process!.id,
          dueDate: today(),
          expectedVersion: 0,
          action: 'save',
        })
      ).status,
      200,
    )
    const empty = await read()
    assert.ok(!empty.records.some((r) => [q, p].includes(r.id)))
    for (const [kind, id] of [
      ['quality', q],
      ['process', p],
    ] as const) {
      assert.equal(
        (await call(kind, `/files/${kind}/${id}`, 'POST', photoForm(1))).status,
        201,
      )
    }
    for (const role of [
      'procurement',
      'otherBuyer',
      'quality',
      'process',
      'unassigned',
    ]) {
      assert.equal((await call(role, path)).status, 403)
    }
    const docs = await read('supervisor')
    assert.ok(!docs.canUpload && !docs.canArchive)
    assert.deepEqual((await read('manufacturing')).records, docs.records)
    for (const [kind, id] of [
      ['issue', issue],
      ['tracking', tracking],
      ['quality', q],
      ['process', p],
    ]) {
      const group = docs.records.find((r) => r.kind === kind && r.id === id)!
      assert.equal(group.files.length, 1)
      assert.equal(group.inactive, false)
      assert.ok(!docs.files.some((f) => f.id === group.files[0]!.id))
    }
    const other = await call('technical', '/projects', 'POST', {
      name: '资料隔离',
      motorModel: 'OTHER',
      technicalOwnerId: actors.technical!.id,
      manufacturingOwnerId: actors.manufacturing!.id,
      requiredKitDate: today(),
      prototypeRequiredDate: today(),
    })
    assert.equal(other.status, 201)
    const otherId = (await other.json()).id
    // Simulate a broken legacy parent reference. It must not become a direct upload.
    const bad = docs.records.find((r) => r.id === p)!.files[0]!
    await db
      .update(schema.npiAttachments)
      .set({ programId: otherId })
      .where(eq(schema.npiAttachments.id, bad.id))
    try {
      const isolated = await (
        await call('technical', '/projects/' + otherId + '/documents')
      ).json()
      assert.deepEqual(isolated.files, [])
      assert.deepEqual(isolated.records, [])
    } finally {
      await db
        .update(schema.npiAttachments)
        .set({ programId: project })
        .where(eq(schema.npiAttachments.id, bad.id))
    }
    await db
      .update(schema.npiProjects)
      .set({ currentNpiStage: 'completed' })
      .where(eq(schema.npiProjects.programId, project))
    const closed = await read()
    assert.ok(!closed.canUpload && !closed.canArchive && closed.records.length)
    await db
      .update(schema.npiProjects)
      .set({ deletedAt: new Date() })
      .where(eq(schema.npiProjects.programId, project))
    assert.equal((await call('technical', path)).status, 404)
  })
} finally {
  await closeDatabase()
}
