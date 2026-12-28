import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, closeSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'
import ExcelJS from 'exceljs'
import { deliveryFixture } from './helpers/delivery-fixture'
import { eq } from 'drizzle-orm'
import { stages, today } from '../src/lib/npi/domain'
import { deliveryPercent } from '../src/lib/npi/project-progress'
import type { Page } from '@playwright/test'
const f = await deliveryFixture('hd_project_progress')
const { users } = await import('../src/lib/db/schema/users')
for (const [role, name] of [
  ['technical', '设计甲'],
  ['manufacturing', '制造乙'],
] as const)
  await f.db.update(users).set({ name }).where(eq(users.id, f.actors[role]!.id))
const day = today()
const offset = (days: number) =>
  new Date(Date.parse(day) + days * 86400000).toISOString().slice(0, 10)
const models = [
  'YE5-250M-4 55kW',
  'TYJX-180L-6',
  'YBX5-160M-4',
  'YVF-315S-8',
  'TY-225M-2',
]
const types = [
  '直接交付电机',
  '永磁同步电动机',
  '三相异步电动机',
  '磁阻电机',
  '直驱电机',
]
const projectNote =
  '交货前确认端盖开孔。\n图纸号 ' + 'REV-B'.repeat(65) + '\n客户要求带载复测。'
const ids: string[] = []
for (let i = 0; i < 28; i++) {
  const index = i % 5
  const { id } = await f.call(
    'technical',
    '/projects',
    'POST',
    {
      name: types[index],
      motorModel: models[index],
      code: '000' + String(i + 1).padStart(2, '0'),
      technicalOwnerId: f.actors.technical!.id,
      manufacturingOwnerId:
        i === 26 ? f.actors.nextMfg!.id : f.actors.manufacturing!.id,
      motorCode: '0000' + (i + 1),
      orderQuantity: String(i + 3),
      customer: i === 0 ? '=样机验证' : '客户' + i,
      description: i === 0 ? projectNote : i === 26 ? '独立项目备忘' : '',
      application: i === 0 ? '输送带驱动' : '',
      ...(i === 0
        ? { ratedPowerKw: '55', ratedVoltageV: '380', poles: '4' }
        : {}),
      requiredKitDate: offset(i - 4),
      prototypeRequiredDate: offset(i - 1),
    },
    201,
  )
  ids.push(id)
  // Seed stage distribution independently of the stage transition suite.
  await f.db
    .update(f.s.npiProjects)
    .set({ currentNpiStage: stages[index] })
    .where(eq(f.s.npiProjects.programId, id))
}
const id = ids[0]!
const detail = await f.importBom(id, 4)
const part = detail.items.find(
  (i: any) => i.bomReference?.materialCode === 'PART-0',
)
const overdue = detail.items.find(
  (i: any) => i.bomReference?.materialCode === 'PART-1',
)
await f.call('manufacturing', '/tracking/' + part.id + '/complete', 'POST', {
  expectedVersion: part.version,
  actualCompleteDate: day,
})
await f.call('manufacturing', '/tracking/' + overdue.id + '/promise', 'POST', {
  expectedVersion: overdue.version,
  committedDate: offset(-2),
})
// Exercise partial progress, revised BOM rows, and the difference between kit and whole machine.
for (const index of [10, 15, 20]) {
  const project = await f.importBom(ids[index]!, 4)
  const parts = project.items
    .filter((i: any) => i.bomReference)
    .sort((a: any, b: any) => b.bomReference.rowNo - a.bomReference.rowNo)
  for (const item of parts.slice(0, index / 5)) {
    await f.call(
      'manufacturing',
      '/tracking/' + item.id + '/complete',
      'POST',
      { expectedVersion: item.version, actualCompleteDate: day },
    )
  }
  if (index === 10) await f.importBom(ids[index]!, 4, true)
}
for (const i of [1, 2, 3, 4, 5, 27]) {
  const item = (await f.detail(ids[i]!)).items[0]
  const done = i === 5 || i === 27
  await f.call(
    'manufacturing',
    '/tracking/' + item.id + (done ? '/complete' : '/promise'),
    'POST',
    {
      expectedVersion: item.version,
      ...(done
        ? { actualCompleteDate: day }
        : { committedDate: offset(i === 1 ? 4 : i - 1) }),
    },
  )
}
await f.db
  .update(f.s.npiProjects)
  .set({ currentNpiStage: 'completed' })
  .where(eq(f.s.npiProjects.programId, ids[27]!))
async function download(p: Page, path: string, single = false) {
  const wait = p.waitForEvent('download', { timeout: 12000 })
  await p
    .getByRole('button', { name: single ? '导出项目 Excel' : /^导出 Excel/ })
    .click()
  const file = await wait
  assert.match(file.suggestedFilename(), /项目台账-.+\.xlsx$/)
  const dest = 'runtime/test-evidence/' + path + '.xlsx'
  await file.saveAs(dest)
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(dest)
  assert.deepEqual(
    book.worksheets.map((sheet) => sheet.name),
    ['项目台账', '交付明细'],
  )
  return book.worksheets
}
const probe = createServer()
await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
const address = probe.address()
assert(address && typeof address !== 'string')
const port = address.port
await new Promise<void>((resolve) => probe.close(() => resolve()))
const root = `http://localhost:${port}`
mkdirSync('runtime/test-evidence', { recursive: true })
const log = openSync('runtime/project-progress-server.log', 'w')
const server = spawn(process.execPath, ['dist/server.mjs'], {
  env: { ...process.env, PORT: String(port), BASE_URL: root },
  stdio: ['ignore', log, log],
})
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
const errors: string[] = []
try {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(root + '/api/health')).ok) break
    } catch {}
    await delay(200)
  }
  browser = await chromium.launch(process.env.CI ? {} : { channel: 'chrome' })
  async function page(role: string, mobile = false) {
    const context = await browser!.newContext({
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 960 },
    })
    await context.addCookies([
      { name: 'session', value: f.actors[role]!.token, url: root },
    ])
    const page = await context.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    return page
  }

  await test('dashboard uses current deliveries, six stages and all pages in the Excel snapshot', async () => {
    assert.equal(deliveryPercent(0, 0), null)
    assert.equal(deliveryPercent(399, 400), 99)
    const p = await page('technical')
    await p.goto(root + '/npi')
    const row = p.locator('.pm-table tr[data-project-id="' + id + '"]')
    await expect(row).toBeVisible()
    await expect(row.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '20',
    )
    await expect(row.locator('.pm-due')).toContainText('超期 1 天')
    await expect(row.locator('.pm-follow')).toContainText('零部件1')
    await expect(p.locator('.pm-stages button')).toHaveCount(6)
    await expect(p.locator('.pm-table tbody tr')).toHaveCount(23)
    await p.screenshot({ path: 'runtime/test-evidence/dashboard.png' })
    assert.ok((await row.boundingBox())!.height <= 52)
    assert.ok(
      await p
        .locator('.pm-scroll')
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    )
    const toggle = row.getByRole('button', { name: '项目备注 00001' })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()
    const notePanel = p.getByRole('region', { name: '00001 的项目备注' })
    await expect(notePanel).toBeVisible()
    assert.equal(await notePanel.textContent(), projectNote)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await toggle.press('Enter')
    await expect(notePanel).toHaveCount(0)
    const todos = p.getByRole('region', { name: '今日待办' })
    await expect(todos.locator('[data-brief-id]')).toHaveCount(5)
    const [expanded] = await Promise.all([
      p.waitForResponse((r) => r.url().includes('/dashboard?include=todos')),
      todos.getByRole('button', { name: '查看全部待办' }).click(),
    ])
    assert.equal(expanded.status(), 200)
    await expect(todos.locator('[data-brief-id]').nth(5)).toBeVisible()
    await todos.getByRole('button', { name: '收起待办' }).click()
    await expect(todos.locator('[data-brief-id]')).toHaveCount(5)
    const [projects, tasks] = await download(p, 'projects')
    assert.equal(projects!.rowCount, 32)
    assert.equal(tasks!.rowCount, 48)
    assert.equal(
      tasks!.getColumn('N').values.filter((v) => v === '否 · 待复核').length,
      1,
    )
    const revised = projects!.getColumn('B').values.indexOf('00011')
    assert.equal(projects!.getCell('F' + revised).result, 0.4)
    assert.equal(projects!.getCell('H' + revised).value, 5)
    assert.equal(projects!.getCell('AB' + revised).value, 1)
    assert.equal(projects!.getCell('B6').value, '00001')
    assert.equal(projects!.getCell('F6').result, 0.2)
    assert.equal(projects!.getCell('F6').numFmt, '0%')
    assert.equal(
      (projects!.getCell('K6').value as Date).toISOString().slice(0, 10),
      offset(-1),
    )
    assert.equal(projects!.getCell('AC6').value, '=样机验证')
    assert.equal(projects!.getCell('AD6').value, 3)
    assert.equal(projects!.getCell('AI5').value, '项目备注')
    assert.equal(projects!.getCell('AI6').value, projectNote)
    assert.equal(projects!.getCell('AJ6').value, 55)
    assert.equal(projects!.getCell('AK6').value, 380)
    assert.equal(projects!.getCell('AL6').value, 4)
    assert.ok(projects!.autoFilter)
    assert.equal(projects!.views[0]!.state, 'frozen')
    assert.equal(tasks!.getColumn('E').values.includes('PART-1'), true)
    await row.locator('.pm-follow button').click()
    await expect(p).toHaveURL(new RegExp('item=' + overdue.id))
    const [one, items] = await download(p, 'one', true)
    assert.equal(one!.rowCount, 6)
    assert.equal(items!.rowCount, 10)
    await p.context().close()
  })
  await test('stage, deadline, search, directory pagination and exports agree', async () => {
    const p = await page('supervisor')
    await p.goto(root + '/npi')
    await p.locator('.pm-stages [data-stage=completed]').click()
    await expect(p.locator('.pm-table tbody tr')).toHaveCount(1)
    await expect(p.locator('.pm-table .pm-due')).toContainText('已按期完成')
    await p.getByRole('button', { name: '重置筛选' }).click()
    await p.getByLabel('项目跟进事项').selectOption('review')
    await expect(p.locator('.pm-table tbody tr')).toHaveCount(1)
    await expect(p.locator('.pm-table .pm-progress')).toContainText('40%')
    await expect(p.locator('.pm-table .pm-follow')).toContainText('BOM 待复核')
    await p.getByLabel('项目跟进事项').selectOption('soon')
    await expect(p.locator('.pm-table tbody tr')).toHaveCount(6)
    await p.getByLabel('项目跟进事项').selectOption('late')
    await expect(p.locator('.pm-table tbody tr')).toHaveCount(1)
    await p.getByLabel('搜索项目', { exact: true }).fill('样机验证')
    await p.locator('.pm-title').click()
    await p.getByRole('button', { name: '返回首页' }).click()
    await expect(p.getByLabel('搜索项目', { exact: true })).toHaveValue(
      '样机验证',
    )
    await expect(p.getByLabel('项目跟进事项')).toHaveValue('late')
    const [filtered] = await download(p, 'filtered')
    assert.equal(filtered!.rowCount, 6)
    await p.getByLabel('搜索项目', { exact: true }).fill('无匹配数据')
    await expect(p.getByRole('button', { name: /^导出 Excel/ })).toBeDisabled()
    await p.goto(root + '/npi?view=projects')
    await expect(p.locator('.pm-table tbody tr')).toHaveCount(25)
    const [all] = await download(p, 'all')
    assert.equal(all!.rowCount, 33)
    assert.equal(all!.getCell('B33').value, '00028')
    const search = p.getByLabel('模块项目搜索')
    for (const query of ['带载复测', '输送带驱动']) {
      await search.fill(query)
      await expect(p.locator('.pm-table tbody tr')).toHaveCount(1)
      await expect(p.locator('.pm-table tbody tr')).toHaveAttribute(
        'data-project-id',
        id,
      )
    }
    await search.fill('nextMfg')
    await expect(p.locator('.pm-table tbody tr')).toHaveCount(1)
    await p.context().close()
  })
  await test('phone layout fits and manufacturing only exports assigned projects', async () => {
    const p = await page('manufacturing', true)
    await p.goto(root + '/npi?view=projects')
    await expect(p.locator('.pm-table tbody tr').first()).toBeVisible()
    await p.screenshot({ path: 'runtime/test-evidence/phone.png' })
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    const [scoped] = await download(p, 'department')
    assert.equal(scoped!.rowCount, 32)
    assert.equal(scoped!.getColumn('B').values.includes('00027'), false)
    await p.setViewportSize({ width: 320, height: 844 })
    const toggle = p.getByRole('button', { name: '项目备注 00001' })
    await expect(p.locator('.pm-note-toggle')).toHaveCount(1)
    await toggle.click()
    const panel = p.getByRole('region', { name: '00001 的项目备注' })
    await expect(panel).toBeVisible()
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    await toggle.click()
    await p.getByLabel('模块项目搜索').fill('独立项目备忘')
    await expect(p.locator('.pm-table tbody tr')).toHaveCount(0)
    await p.setViewportSize({ width: 390, height: 844 })
    await p.goto(root + '/npi?view=dashboard')
    await expect(p.locator('.pm-kpis')).toBeVisible()
    await p.screenshot({ path: 'runtime/test-evidence/phone-board.png' })
    for (const width of [320, 390, 1024, 1280]) {
      await p.setViewportSize({ width, height: width >= 1024 ? 768 : 844 })
      await expect(p.locator('.pm-totals>span')).toHaveCount(5)
      assert.ok(
        await p
          .locator('.pm-totals>span')
          .evaluateAll((nodes) =>
            nodes.every(
              (n) =>
                n.clientHeight <=
                Math.ceil(parseFloat(getComputedStyle(n).lineHeight)),
            ),
          ),
        'wrapped statistic at width ' + width,
      )
      assert.ok(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        'page overflow at ' + width,
      )
      if (width === 320 || width === 1024)
        await p.screenshot({
          path: 'runtime/test-evidence/board-' + width + '.png',
        })
    }
    await p.context().close()
  })
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  server.kill('SIGTERM')
  await delay(250)
  closeSync(log)
  await f.closeDatabase()
}
