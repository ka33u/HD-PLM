import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, closeSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'
import ExcelJS from 'exceljs'
import { deliveryFixture } from './helpers/delivery-fixture'

const f = await deliveryFixture('hd_date_search')
const id = await f.project()
const workbook = new ExcelJS.Workbook()
await workbook.xlsx.load(Buffer.from(await f.workbook(105)))
workbook.worksheets[0]!.getCell('E105').value = '规格含2026-12-03和12/3'
workbook.worksheets[0]!.getCell('A110').value = '++' // PART-104 belongs to PART-103.
const form = new FormData()
form.set(
  'file',
  new File(
    [new Uint8Array(await workbook.xlsx.writeBuffer())],
    'date-search.xlsx',
  ),
)
const preview = await f.call(
  'technical',
  `/projects/${id}/bom/import-preview`,
  'POST',
  form,
)
await f.call(
  'technical',
  `/projects/${id}/bom/import`,
  'POST',
  { previewToken: preview.previewToken },
  201,
)
let detail = await f.detail(id)
const part = (code: string) =>
  detail.items.find((item: any) => item.bomReference?.materialCode === code)
async function promise(code: string, date: string, role = 'manufacturing') {
  const item = part(code)
  await f.call(role, `/tracking/${item.id}/promise`, 'POST', {
    expectedVersion: item.version,
    committedDate: date,
    reason: item.currentCommittedDate ? '日期搜索改期验证' : undefined,
  })
  detail = await f.detail(id)
}
await promise('PART-104', '2026-12-03')
await promise('PART-103', '2026-12-30')
await f.call('technical', `/tracking/${part('PART-103').id}/plan`, 'PATCH', {
  expectedVersion: part('PART-103').version,
  requiredDate: '2026-12-03',
  reason: '同一天命中不同日期字段验证',
})
detail = await f.detail(id)
await promise('PART-98', '2026-12-30')
await f.call(
  'manufacturing',
  `/tracking/${part('PART-98').id}/complete`,
  'POST',
  {
    expectedVersion: part('PART-98').version,
    actualCompleteDate: '2026-12-03',
  },
)
detail = await f.detail(id)
await promise('PART-102', '2026-12-01')
await promise('PART-102', '2026-12-09')
await f.call(
  'manufacturing',
  `/tracking/${part('PART-101').id}/complete`,
  'POST',
  {
    expectedVersion: part('PART-101').version,
    actualCompleteDate: '2026-11-19',
  },
)
await f.call('manufacturing', `/projects/${id}/bom/assign`, 'POST', {
  items: [
    {
      id: part('PART-100').bomItemId,
      expectedVersion: part('PART-100').version,
    },
  ],
  ownerId: f.actors.procurement!.id,
  reason: '日期搜索采购范围验证',
})
detail = await f.detail(id)
await promise('PART-100', '2026-12-03', 'procurement')
const probe = createServer()
await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
const address = probe.address()
assert(address && typeof address !== 'string')
const port = address.port
await new Promise<void>((resolve) => probe.close(() => resolve()))
const root = `http://localhost:${port}`
mkdirSync('runtime/test-evidence', { recursive: true })
const log = openSync('runtime/date-search-server.log', 'w')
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
  await test('project BOM searches all pages by required, forecast and actual dates, without confusing December 3 and 30', async () => {
    const p = await page('technical')
    await p.goto(`${root}/npi?view=projects&project=${id}&tab=bom`)
    const search = p.getByLabel('搜索BOM', { exact: true })
    const rows = p.locator('[data-bom-row]')
    await expect(rows).toHaveCount(100)
    await search.fill('2026/12/3')
    await expect(rows).toHaveCount(2)
    await expect(rows).toContainText(['PART-100', 'PART-104'])
    await search.fill('12/30')
    await expect(rows).toHaveCount(2)
    await expect(rows).toContainText(['PART-98', 'PART-103'])
    await search.fill('2026-12')
    await expect(rows).toHaveCount(5)
    await search.fill('12/1')
    await expect(rows).toHaveCount(0) // Historical first commitment is not the current forecast.
    await search.fill('2026-11-19')
    await expect(rows).toHaveCount(0)
    await p
      .getByLabel('BOM日期字段', { exact: true })
      .selectOption('actualCompleteDate')
    await expect(p.locator('.npi-bom-table thead th').nth(6)).toContainText(
      '实际完成',
    )
    await expect(rows).toHaveCount(1)
    await expect(rows.locator('td').nth(6)).toHaveText('2026-11-19')
    await expect(rows).toContainText(['PART-101'])
    await search.fill('11/20')
    await p
      .getByLabel('BOM日期字段', { exact: true })
      .selectOption('requiredDate')
    await expect(p.locator('.npi-bom-table thead th').nth(6)).toContainText(
      '要求日期',
    )
    await expect(rows).toHaveCount(100) // Required date, with pagination retained.
    await search.fill('part-104')
    await expect(rows).toHaveCount(1)
    await search.fill('2026-12-03')
    const field = p.getByLabel('BOM日期字段', { exact: true })
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText(['PART-103'])
    await expect(rows.locator('td').nth(6)).toHaveText('2026-12-03')
    await field.selectOption('actualCompleteDate')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText(['PART-98'])
    await field.selectOption('text')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText(['PART-99'])
    await field.selectOption('currentCommittedDate')
    await expect(rows).toHaveCount(2)
    await expect(rows).toContainText(['PART-100', 'PART-104'])
    await p.screenshot({ path: 'runtime/test-evidence/date-search-bom.png' })
    await p.context().close()
  })
  await test('manufacturing and procurement project BOM date search respects department and status filters on mobile', async () => {
    const p = await page('peer', true)
    await p.goto(`${root}/npi?view=manufacturing&project=${id}&tab=bom`)
    const search = p.getByLabel('搜索项目BOM', { exact: true })
    const rows = p.locator('[data-bom-row]')
    await p
      .getByLabel('项目BOM分页', { exact: true })
      .getByRole('button', { name: '下一页', exact: true })
      .click()
    await p.getByRole('button', { name: '收起零部件103', exact: true }).click()
    await search.fill('12/3')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText(['PART-104'])
    await search.fill('11/19')
    await p
      .getByLabel('项目BOM日期字段', { exact: true })
      .selectOption('actualCompleteDate')
    await p
      .getByLabel('项目BOM任务状态', { exact: true })
      .selectOption('unfinished')
    await expect(rows).toHaveCount(0)
    await p
      .getByLabel('项目BOM任务状态', { exact: true })
      .selectOption('completed')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText(['PART-101'])
    await expect(rows.locator('td').nth(6)).toHaveText('2026-11-19')
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    await p.screenshot({ path: 'runtime/test-evidence/date-search-mobile.png' })
    await p.context().close()
    const buyer = await page('buyerPeer')
    await buyer.goto(`${root}/npi?view=procurement&project=${id}&tab=bom`)
    await buyer.getByLabel('搜索项目BOM', { exact: true }).fill('2026/12/3')
    await expect(buyer.locator('[data-bom-row]')).toHaveCount(1)
    await expect(buyer.locator('[data-bom-row]')).toContainText(['PART-100'])
    await buyer.context().close()
  })
  await test('delivery date search retains hidden batch selections and finds completed tasks only in the selected status', async () => {
    const p = await page('manufacturing')
    await p.goto(`${root}/npi?view=projects&project=${id}&tab=manufacturing`)
    const search = p.getByLabel('搜索交付任务', { exact: true })
    const rows = p.locator('[data-npi-item]')
    await search.fill('12/30')
    await expect(rows).toHaveCount(1)
    await rows.getByRole('checkbox').check()
    await search.fill('12/3')
    await expect(rows).toHaveCount(2)
    await expect(p.locator('.npi-delivery-selection')).toContainText(
      '1 项在当前筛选外',
    )
    await search.fill('11/19')
    await expect(rows).toHaveCount(0)
    await p
      .getByLabel('交付任务日期字段', { exact: true })
      .selectOption('actualCompleteDate')
    await p
      .getByLabel('交付任务状态', { exact: true })
      .selectOption('completed')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText(['PART-101'])
    await p.getByLabel('交付任务状态', { exact: true }).selectOption('all')
    await search.fill('11/28')
    await p
      .getByLabel('交付任务日期字段', { exact: true })
      .selectOption('requiredDate')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText(['整机完成'])
    await p.context().close()
  })
  await test('quick replies search saved forecasts while retaining pending and department scope', async () => {
    const p = await page('manufacturing')
    await p.goto(`${root}/npi?view=projects&project=${id}&tab=bom`)
    await p.getByLabel('生产完成时间快速回复', { exact: true }).click()
    const dialog = p.getByRole('dialog')
    const search = dialog.getByLabel('搜索快速回复部件', { exact: true })
    await search.fill('12/3')
    await expect(
      dialog.getByLabel('选择 PART-104 110', { exact: true }),
    ).toHaveCount(0)
    await dialog.getByLabel('快速回复状态', { exact: true }).selectOption('all')
    await expect(
      dialog.getByLabel('选择 PART-104 110', { exact: true }),
    ).toBeVisible()
    await expect(
      dialog.getByLabel('选择 PART-100 106', { exact: true }),
    ).toHaveCount(0)
    await expect(
      dialog.getByLabel('选择 PART-103 109', { exact: true }),
    ).toHaveCount(0)
    await dialog
      .getByLabel('快速回复日期字段', { exact: true })
      .selectOption('requiredDate')
    await expect(
      dialog.getByLabel('选择 PART-103 109', { exact: true }),
    ).toBeVisible()
    await expect(
      dialog.getByLabel('选择 PART-104 110', { exact: true }),
    ).toHaveCount(0)
    await dialog
      .getByLabel('快速回复日期字段', { exact: true })
      .selectOption('text')
    await expect(
      dialog.getByLabel('选择 PART-99 105', { exact: true }),
    ).toBeVisible()
    await expect(
      dialog.getByLabel('选择 PART-103 109', { exact: true }),
    ).toHaveCount(0)
    await dialog
      .getByLabel('快速回复日期字段', { exact: true })
      .selectOption('currentCommittedDate')
    await search.fill('2026-12')
    await expect(
      dialog.getByLabel('选择 PART-103 109', { exact: true }),
    ).toBeVisible()
    await expect(
      dialog.getByLabel('选择 PART-102 108', { exact: true }),
    ).toBeVisible()
    await search.fill('12/1')
    await expect(
      dialog.getByLabel('选择 PART-102 108', { exact: true }),
    ).toHaveCount(0)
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
