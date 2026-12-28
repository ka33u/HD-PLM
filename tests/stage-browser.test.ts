import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { deliveryFixture } from './helpers/delivery-fixture'
import { processPdf } from './helpers/lifecycle-fixture'
import { today } from '../src/lib/npi/domain'

const f = await deliveryFixture('hd_stage_browser')
const { users } = await import('../src/lib/db/schema/users')
await f.db
  .update(users)
  .set({ name: '项目负责人 陈工（演示）' })
  .where(eq(users.id, f.actors.technical!.id))
const pid = (
  await f.call(
    'technical',
    '/projects',
    'POST',
    {
      name: '永磁同步电动机',
      motorModel: 'TY-160M-4 15 kW',
      motorCode: 'HD-TY160-01',
      orderQuantity: 3,
      technicalOwnerId: f.actors.technical!.id,
      manufacturingOwnerId: f.actors.manufacturing!.id,
      requiredKitDate: today(),
      prototypeRequiredDate: today(),
    },
    201,
  )
).id
const probe = createServer()
await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
const address = probe.address()
assert(address && typeof address !== 'string')
const root = `http://127.0.0.1:${address.port}`
await new Promise<void>((r) => probe.close(() => r()))
const server = spawn(process.execPath, ['dist/server.mjs'], {
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(address.port),
    BASE_URL: root,
  },
  stdio: 'pipe',
})
let logs = ''
server.stderr.on('data', (x) => (logs += x))
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
const shots = 'runtime/stage-qa'
mkdirSync(shots, { recursive: true })
try {
  let ready = false
  for (let n = 0; n < 60; n++) {
    if (
      await fetch(root + '/api/health')
        .then((r) => r.ok)
        .catch(() => false)
    ) {
      ready = true
      break
    }
    await delay(100)
  }
  assert(ready, logs)
  browser = await chromium.launch(process.env.CI ? {} : { channel: 'chrome' })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  })
  context.setDefaultTimeout(10000)
  await context.addCookies([
    { name: 'session', value: f.actors.technical!.token, url: root },
  ])
  const page = await context.newPage(),
    errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const url = `${root}/npi?view=projects&project=${pid}&tab=overview`
  await test('an administrator advances a project from the project flow page without becoming its owner', async () => {
    const id = await f.project()
    const link = `${root}/npi?view=projects&project=${id}&tab=overview`
    for (const role of ['supervisor', 'manufacturing', 'admin']) {
      const ctx = await browser!.newContext({
        viewport: { width: 1440, height: 960 },
      })
      try {
        await ctx.addCookies([
          { name: 'session', value: f.actors[role]!.token, url: root },
        ])
        const viewer = await ctx.newPage()
        viewer.setDefaultTimeout(8000)
        viewer.on('pageerror', (e) => errors.push(e.message))
        await viewer.goto(link)
        await expect(
          viewer.getByText('下一阶段 · 制造准备', { exact: true }),
        ).toBeVisible()
        await expect(
          viewer.getByRole('button', { name: '新增记录', exact: true }),
        ).toHaveCount(0)
        const button = viewer.getByRole('button', {
          name: '推进阶段 · 制造准备',
          exact: true,
        })
        if (role !== 'admin') {
          await expect(button).toHaveCount(0)
          continue
        }
        await expect(button).toBeEnabled()
        await viewer.screenshot({
          path: shots + '/admin-stage.png',
          fullPage: true,
        })
        await button.click()
        const dialog = viewer.getByRole('dialog')
        await expect(
          dialog.getByLabel('图纸实际完成日期', { exact: true }),
        ).toHaveValue(today())
        await dialog
          .getByRole('button', { name: '确认推进', exact: true })
          .click()
        await expect(dialog).toHaveCount(0)
        await expect(
          viewer.getByRole('button', {
            name: '推进阶段 · 样机制作',
            exact: true,
          }),
        ).toBeEnabled()
        await viewer.reload()
        await expect(
          viewer.locator('.npi-lifecycle-steps [aria-current="step"]'),
        ).toHaveText('制造准备')
        await expect(
          viewer.getByRole('button', { name: '新增记录', exact: true }),
        ).toHaveCount(0)
        assert.equal(
          (await f.detail(id)).technicalOwnerId,
          f.actors.technical!.id,
        )
      } finally {
        await ctx.close()
      }
    }
  })
  await test('owner advances without records, confirms the next stage and cannot skip stages', async () => {
    await page.goto(url)
    const next = page.getByRole('button', {
      name: '推进阶段 · 制造准备',
      exact: true,
    })
    await expect(next).toBeEnabled()
    await page.screenshot({
      path: shots + '/01-stage-overview.png',
      fullPage: true,
    })
    await next.click()
    const d = page.getByRole('dialog')
    await expect(d.getByLabel('图纸实际完成日期', { exact: true })).toHaveValue(
      today(),
    )
    await page.screenshot({
      path: shots + '/02-stage-confirm.png',
      fullPage: true,
    })
    await d.getByRole('button', { name: '确认推进', exact: true }).click()
    await expect(d).toHaveCount(0)
    await expect(
      page.locator('.npi-lifecycle-steps [aria-current="step"]'),
    ).toHaveText('制造准备')
    assert.equal(
      (await f.call('technical', `/projects/${pid}/lifecycle`)).records.length,
      0,
    )
  })
  await test('minimal notes save without conclusions or files; lost replies are reconciled without duplication', async () => {
    await page.getByRole('button', { name: '新增记录', exact: true }).click()
    const d = page.getByRole('dialog')
    await expect(d.getByLabel('记录日期', { exact: true })).toHaveValue(today())
    await expect(d.getByLabel('结论', { exact: true })).toHaveCount(0)
    await expect(d.locator('textarea')).toHaveCount(1)
    await d.getByLabel('记录标题', { exact: true }).fill('试制准备进展')
    await d
      .getByLabel('记录内容', { exact: true })
      .fill('工艺已核对，工装正在准备；下周与生产确认试制安排。')
    await page.screenshot({
      path: shots + '/03-simple-record.png',
      fullPage: true,
    })
    let intercepted = false
    await page.route(
      `**/api/v1/npi/projects/${pid}/lifecycle/*`,
      async (route) => {
        if (route.request().method() === 'PUT' && !intercepted) {
          intercepted = true
          await route.fetch()
          await route.abort('failed')
        } else await route.continue()
      },
    )
    await d.getByRole('button', { name: '保存记录', exact: true }).click()
    await expect(
      d.getByRole('button', { name: '核对服务器记录' }),
    ).toBeVisible()
    page.once('dialog', (dialog) => dialog.accept())
    await d.getByRole('button', { name: '核对服务器记录' }).click()
    await expect(d.getByRole('alert')).toHaveCount(0)
    await page.unroute(`**/api/v1/npi/projects/${pid}/lifecycle/*`)
    await d.getByRole('button', { name: '关闭', exact: true }).click()
    let records = (await f.call('technical', `/projects/${pid}/lifecycle`))
      .records
    assert.equal(records.length, 1)
    assert.equal(records[0].files, 0)
    assert.equal(records[0].status, 'recorded')
    await page.screenshot({
      path: shots + '/04-record-list.png',
      fullPage: true,
    })
    await page
      .getByRole('button', { name: '查看流程记录 试制准备进展', exact: true })
      .click()
    await d
      .getByLabel('记录内容', { exact: true })
      .fill('工装已准备完成，生产正在核对首件。')
    await d.getByRole('button', { name: '保存记录', exact: true }).click()
    await expect(d).toHaveCount(0)
    records = (await f.call('technical', `/projects/${pid}/lifecycle`)).records
    assert.equal(records.length, 1)
    assert.match(records[0].data.fields.summary, /首件/)
  })
  await test('mobile optional uploads can be added after a note is saved; unsaved text is protected', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page
      .getByRole('button', { name: '查看流程记录 试制准备进展', exact: true })
      .click()
    const d = page.getByRole('dialog')
    await page.screenshot({ path: shots + '/05-mobile-note.png' })
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    assert(await d.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await d
      .getByRole('button', { name: '照片与附件（选填）', exact: true })
      .click()
    await expect(d.getByLabel('拍照选择')).toHaveAttribute(
      'capture',
      'environment',
    )
    await d.getByText('上传报告或其他文件', { exact: true }).click()
    await expect(d.getByLabel('报告分析', { exact: true })).toHaveCount(0)
    await d.getByLabel('选择文件或照片', { exact: true }).setInputFiles({
      name: '准备进展.pdf',
      mimeType: 'application/pdf',
      buffer: processPdf,
    })
    await d.getByRole('button', { name: '上传资料', exact: true }).click()
    await expect(
      d.getByText('资料已上传成功，无需重复上传。', { exact: true }),
    ).toBeVisible()
    await page.screenshot({ path: shots + '/06-mobile-files.png' })
    await d.getByLabel('记录内容', { exact: true }).fill('尚未保存的现场补充')
    page.once('dialog', (x) => x.dismiss())
    await d.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(d).toBeVisible()
    await d.getByRole('button', { name: '保存记录', exact: true }).click()
    await expect(d).toHaveCount(0)
    await page.setViewportSize({ width: 1440, height: 1000 })
  })
  await test('closure still requires deliveries; notes at each phase are optional and closed projects are read-only', async () => {
    for (const label of ['样机制作', '样机试验', '客户试用']) {
      await page
        .getByRole('button', { name: '推进阶段 · ' + label, exact: true })
        .click()
      await page
        .getByRole('dialog')
        .getByRole('button', { name: '确认推进', exact: true })
        .click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    await expect(
      page.getByRole('button', { name: '推进阶段 · 定型结项', exact: true }),
    ).toBeDisabled()
    await page.screenshot({
      path: shots + '/07-closure-check.png',
      fullPage: true,
    })
    const p = await f.detail(pid)
    await f.call('manufacturing', '/tracking/batch-reply', 'POST', {
      operation: 'complete',
      items: p.items.map((i: any) => ({
        id: i.id,
        expectedVersion: i.version,
        date: today(),
      })),
    })
    await page.reload()
    await page
      .getByRole('button', { name: '推进阶段 · 定型结项', exact: true })
      .click()
    await page.screenshot({
      path: shots + '/08-closure-confirm.png',
      fullPage: true,
    })
    await page
      .getByRole('dialog')
      .getByRole('button', { name: '确认推进', exact: true })
      .click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(
      page.locator('.npi-lifecycle-steps [aria-current="step"]'),
    ).toHaveText('定型结项')
    await expect(
      page.getByRole('button', { name: '新增记录', exact: true }),
    ).toHaveCount(0)
    assert.equal((await f.detail(pid)).currentNpiStage, 'completed')
    assert.equal(
      (await f.call('technical', `/projects/${pid}/lifecycle`)).records.length,
      1,
    )
    await page.screenshot({ path: shots + '/09-completed.png', fullPage: true })
    assert.deepEqual(errors, [])
  })
  await test('supervisor and production view the same records without editing or advancing', async () => {
    for (const role of ['supervisor', 'manufacturing']) {
      const c = await browser!.newContext({
        viewport: { width: 1440, height: 1000 },
      })
      await c.addCookies([
        { name: 'session', value: f.actors[role]!.token, url: root },
      ])
      const p = await c.newPage()
      p.setDefaultTimeout(10000)
      await p.goto(url)
      await expect(
        p.getByRole('button', {
          name: '查看流程记录 试制准备进展',
          exact: true,
        }),
      ).toBeVisible()
      await expect(
        p.getByRole('button', { name: '新增记录', exact: true }),
      ).toHaveCount(0)
      await expect(p.getByRole('button', { name: /推进阶段 ·/ })).toHaveCount(0)
      await c.close()
    }
  })
  await test('project files immediately reflect prototype test reports and notes, with one editable source and read-only access for supervisors', async () => {
    const id = await f.project()
    const path = `/projects/${id}`
    const projectUrl = `${root}/npi?view=projects&project=${id}`
    const noteId = crypto.randomUUID()
    await f.call('technical', `${path}/lifecycle/${noteId}`, 'PUT', {
      expectedVersion: 0,
      action: 'record',
      kind: 'design',
      title: '设计评审纪要',
      performedDate: today(),
      data: { fields: { summary: '确认样机验收条件。' } },
    })
    for (const stage of ['manufacturing', 'prototype', 'test']) {
      await f.call('technical', path + '/stage', 'PATCH', {
        expectedVersion: (await f.detail(id)).version,
        currentNpiStage: stage,
        drawingCompleteDate: today(),
      })
    }
    await page.goto(projectUrl + '&tab=overview')
    await page.getByRole('button', { name: '新增记录', exact: true }).click()
    const d = page.getByRole('dialog')
    const title = '样机温升试验报告'
    const summary = '额定负载运行两小时，绕组温升稳定。'
    const revised = '复测温升 62 K，符合验收要求。'
    const filename = 'TY160-RPT-017.pdf'
    await expect(d.getByLabel('所属阶段')).toHaveValue('test')
    await d.getByLabel('记录标题').fill(title)
    await d.getByLabel('记录内容').fill(summary)
    await d.getByRole('button', { name: '照片与附件（选填）' }).click()
    await d.getByText('上传报告或其他文件', { exact: true }).click()
    await d.getByLabel('选择文件或照片').setInputFiles({
      name: filename,
      mimeType: 'application/pdf',
      buffer: processPdf,
    })
    await d.getByRole('button', { name: '上传资料', exact: true }).click()
    await expect(d.getByText('资料已上传成功，无需重复上传。')).toBeVisible()
    await d.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(d).toHaveCount(0)
    const { records } = await f.call('technical', path + '/lifecycle')
    assert.equal(records.length, 2)
    const saved = records.find((r: { kind: string }) => r.kind === 'test')
    assert.equal(saved.files, 1)
    const selector = `article[data-record-id="${saved.id}"]`
    const report = page.locator(selector)
    const note = page.locator(`article[data-record-id="${noteId}"]`)
    await page.getByRole('tab', { name: '资料与记录' }).click()
    await expect(report).toContainText(title)
    await expect(report).toContainText(summary)
    await expect(report).toContainText(filename)
    await expect(note).toContainText('确认样机验收条件。')
    await page.screenshot({
      path: shots + '/10-linked-reports.png',
      fullPage: true,
    })
    const source = page.getByLabel('资料来源', { exact: true })
    const search = page.getByLabel('搜索资料与记录', { exact: true })
    await source.selectOption('design')
    await expect(report).toHaveCount(0)
    await expect(note).toBeVisible()
    await source.selectOption('test')
    await expect(report).toBeVisible()
    await expect(note).toHaveCount(0)
    await source.selectOption('all')
    await search.fill('验收条件')
    await expect(note).toBeVisible()
    await expect(report).toHaveCount(0)
    await search.fill('RPT-017')
    await expect(note).toHaveCount(0)
    const link = report.getByRole('link', { name: '下载文件' })
    const { files } = await f.call('technical', `/files/lifecycle/${saved.id}`)
    assert.equal(files.length, 1)
    await expect(link).toHaveAttribute(
      'href',
      `/api/v1/npi/file-content/${files[0].id}`,
    )
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      link.click(),
    ])
    assert.equal(download.suggestedFilename(), filename)
    assert.deepEqual(await readFile(await download.path()), processPdf)
    await search.clear()
    await report.getByRole('button', { name: '查看原记录' }).click()
    await expect(d.getByLabel('记录标题')).toHaveValue(title)
    await d.getByLabel('记录内容').fill(revised)
    await d.getByRole('button', { name: '保存记录', exact: true }).click()
    await expect(d).toHaveCount(0)
    await expect(report).toContainText(revised)
    await expect(report).not.toContainText(summary)
    await expect(link).toHaveCount(1)
    await page.getByRole('tab', { name: '项目流程' }).click()
    await page.getByRole('button', { name: '查看流程记录 ' + title }).click()
    await expect(d.getByLabel('记录内容')).toHaveValue(revised)
    await d.getByRole('button', { name: '关闭', exact: true }).click()
    await page
      .getByRole('button', { name: '查看附件 ' + title, exact: true })
      .click()
    await expect(report).toHaveAttribute('data-focused', 'true')
    await expect(page).toHaveURL(new RegExp('tab=files&record=' + saved.id))
    await page.reload()
    await expect(report).toHaveAttribute('data-focused', 'true')
    await expect(report.getByRole('button', { name: '归档资料' })).toHaveCount(
      0,
    )
    await report.getByRole('button', { name: '查看原记录' }).click()
    await d.getByRole('button', { name: '照片与附件（选填）' }).click()
    await d.getByText('上传报告或其他文件', { exact: true }).click()
    await d.getByLabel('文件分类').selectOption('report')
    await d.getByLabel('报告分析').fill('第二轮实测温升低于设计限值。')
    await d.getByLabel('报告结论').selectOption('pass')
    await d.getByLabel('选择文件或照片').setInputFiles({
      name: '温升复测报告.pdf',
      mimeType: 'application/pdf',
      buffer: processPdf,
    })
    await d.getByRole('button', { name: '上传资料', exact: true }).click()
    await expect(d.getByText('资料已上传成功，无需重复上传。')).toBeVisible()
    await d.getByRole('button', { name: '关闭', exact: true }).click()
    await search.fill('第二轮实测')
    await expect(report).toContainText('温升复测报告.pdf')
    await expect(report).not.toContainText(filename)
    await report.getByText('报告分析 · 通过').click()
    await expect(report.getByText('第二轮实测温升低于设计限值。')).toBeVisible()
    await search.clear()
    await expect(link).toHaveCount(2)
    await report.getByRole('button', { name: '查看原记录' }).click()
    await d.getByRole('button', { name: '照片与附件（选填）' }).click()
    const original = d.locator('.npi-file-card').filter({ hasText: filename })
    await original.getByRole('button', { name: '归档资料' }).click()
    await original.getByLabel('归档原因').fill('以第二轮实测报告为准')
    await original.getByRole('button', { name: '确认归档' }).click()
    await expect(d.getByText(/资料已归档/)).toBeVisible()
    await d.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(link).toHaveCount(1)
    await expect(report).not.toContainText(filename)
    await page.getByLabel('含归档和作废').check()
    await expect(report).toContainText(filename)
    await expect(report).toContainText('以第二轮实测报告为准')
    await page.getByLabel('含归档和作废').uncheck()
    const nextNote = crypto.randomUUID()
    await f.call('technical', path + '/lifecycle/' + nextNote, 'PUT', {
      expectedVersion: 0,
      action: 'record',
      kind: 'trial',
      title: '客户现场反馈',
      performedDate: today(),
      data: { fields: { summary: '另一个页面新增的客户试用记录。' } },
    })
    await page.evaluate(() =>
      document.dispatchEvent(new Event('visibilitychange')),
    )
    await expect(page.getByText('客户现场反馈', { exact: true })).toBeVisible()
    const supervisor = await browser!.newContext({
      viewport: { width: 390, height: 844 },
    })
    try {
      await supervisor.addCookies([
        { name: 'session', value: f.actors.supervisor!.token, url: root },
      ])
      const viewer = await supervisor.newPage()
      viewer.setDefaultTimeout(10000)
      viewer.on('pageerror', (e) => errors.push(e.message))
      await viewer.goto(projectUrl + '&tab=files')
      const mobileReport = viewer.locator(selector)
      await expect(mobileReport).toContainText(revised)
      await expect(
        mobileReport.getByRole('link', { name: '下载文件' }),
      ).toBeVisible()
      await expect(
        viewer.getByRole('button', { name: /上传资料|归档资料/ }),
      ).toHaveCount(0)
      assert(
        await viewer.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      )
      const activeTab = viewer.getByRole('tab', { name: '资料与记录' })
      await expect(activeTab).toBeInViewport({ ratio: 0.95 })
      await viewer.screenshot({
        path: shots + '/11-mobile-linked-reports.png',
        fullPage: true,
      })
      await mobileReport.getByRole('button', { name: '查看原记录' }).click()
      const dialog = viewer.getByRole('dialog')
      await expect(dialog.getByLabel('记录内容')).toBeDisabled()
      await expect(
        dialog.getByRole('button', { name: /保存记录|作废记录/ }),
      ).toHaveCount(0)
    } finally {
      await supervisor.close()
    }
    assert.deepEqual(errors, [])
  })
  await context.close()
} finally {
  await browser?.close()
  if (server.exitCode === null) {
    const exit = new Promise<void>((r) => server.once('exit', () => r()))
    server.kill('SIGTERM')
    await exit
  }
  await f.closeDatabase()
}
