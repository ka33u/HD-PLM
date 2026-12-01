import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, closeSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { deliveryFixture } from './helpers/delivery-fixture'

const f = await deliveryFixture('hd_bom_completion')
const id = await f.project()
await f.importBom(id, 6)
const parts = (await f.detail(id)).items.filter(
  (item: any) => item.sourceType === 'ERP_BOM',
)
const part = (code: string) =>
  parts.find((item: any) => item.bomReference.materialCode === code)
// Access the fixture's public BOM identity without relying on database order.
const current = () => f.detail(id)
const probe = createServer()
await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
const address = probe.address()
assert(address && typeof address !== 'string')
const port = address.port
await new Promise<void>((resolve) => probe.close(() => resolve()))
const root = `http://localhost:${port}`
mkdirSync('runtime/test-evidence', { recursive: true })
const log = openSync('runtime/bom-completion-server.log', 'w')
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
  async function saveCompletion(p: Page, date = '2026-11-20') {
    const dialog = p.getByRole('dialog', { name: '确认完成', exact: true })
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('实际完成日期', { exact: true }).fill(date)
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }
  await test('manufacturing can see and save actual completion directly from a BOM row before replying a forecast', async () => {
    const p = await page('manufacturing')
    // Existing browser width preferences must not clip the newly visible action.
    await p.addInitScript(() =>
      localStorage.setItem(
        'hd-plm:bom-column-widths:v1',
        JSON.stringify({ actions: 56 }),
      ),
    )
    await p.goto(`${root}/npi?view=manufacturing&project=${id}&tab=bom`)
    const button = p.getByRole('button', {
      name: '确认PART-0第6行完成',
      exact: true,
    })
    await expect(button).toBeVisible()
    const row = p.locator(`[data-bom-row="${part('PART-0').bomItemId}"]`)
    assert((await row.boundingBox())!.height <= 36)
    const cellBox = (await row.locator('td').last().boundingBox())!
    const buttonBox = (await button.boundingBox())!
    assert(buttonBox.x + buttonBox.width <= cellBox.x + cellBox.width)
    await p.screenshot({
      path: 'runtime/test-evidence/bom-completion-manufacturing.png',
    })
    await p.setViewportSize({ width: 390, height: 844 })
    await row.scrollIntoViewIfNeeded()
    await p.locator('.npi-bom-grid').evaluate((grid) => {
      grid.scrollLeft = 0
    })
    await expect(button).toBeInViewport()
    await p.screenshot({
      path: 'runtime/test-evidence/bom-completion-mobile-row.png',
    })
    await button.click()
    await saveCompletion(p)
    await expect(row).toContainText('已完成')
    await expect(button).toHaveCount(0)
    await p.reload()
    await expect(row).toContainText('已完成')
    const completed = (await current()).items.find(
      (item: any) => item.id === part('PART-0').id,
    )
    assert.equal(completed.actualCompleteDate, '2026-11-20')
    assert.equal(completed.firstCommittedDate, null)
    await p.context().close()
  })
  await test('project BOM details expose completion at the top on mobile and persist the saved date', async () => {
    const p = await page('manufacturing', true)
    await p.goto(`${root}/npi?view=projects&project=${id}&tab=bom`)
    await p.getByRole('button', { name: '完整BOM', exact: true }).click()
    await p
      .getByRole('button', { name: '查看PART-1第7行明细', exact: true })
      .click()
    const dialog = p.getByRole('dialog')
    const complete = dialog.getByRole('button', {
      name: '确认完成',
      exact: true,
    })
    await expect(complete).toBeInViewport()
    await p.screenshot({
      path: 'runtime/test-evidence/bom-completion-mobile-detail.png',
    })
    await complete.click()
    await saveCompletion(p)
    await p
      .getByRole('button', { name: '查看PART-1第7行明细', exact: true })
      .click()
    await expect(dialog).toContainText('2026-11-20')
    await expect(
      dialog.getByRole('button', { name: '确认完成', exact: true }),
    ).toHaveCount(0)
    assert.equal(
      (await current()).items.find((item: any) => item.id === part('PART-1').id)
        .actualCompleteDate,
      '2026-11-20',
    )
    await p.context().close()
  })
  await test('a manufacturing department colleague can complete a shared part from its task detail', async () => {
    const p = await page('peer')
    await p.goto(`${root}/npi?view=manufacturing&project=${id}&tab=bom`)
    await p
      .getByRole('button', { name: '查看PART-2第8行明细', exact: true })
      .click()
    await p
      .getByRole('dialog')
      .getByRole('button', { name: '确认完成', exact: true })
      .click()
    await saveCompletion(p)
    assert.equal(
      (await current()).items.find((item: any) => item.id === part('PART-2').id)
        .actualCompleteDate,
      '2026-11-20',
    )
    await p.context().close()
  })
  await test('procurement gets an arrival action while manufacturing and supervisors cannot complete its task', async () => {
    const buyer = part('PART-4')
    await f.call('manufacturing', `/projects/${id}/bom/assign`, 'POST', {
      items: [{ id: buyer.bomItemId, expectedVersion: buyer.version }],
      ownerId: f.actors.procurement!.id,
      reason: '采购到货入口验证',
    })
    const p = await page('manufacturing')
    await p.goto(`${root}/npi?view=projects&project=${id}&tab=bom`)
    await expect(
      p.getByRole('button', { name: '确认PART-4第10行到货', exact: true }),
    ).toHaveCount(0)
    await p
      .getByRole('button', { name: '查看PART-4第10行明细', exact: true })
      .click()
    await expect(
      p
        .getByRole('dialog')
        .getByRole('button', { name: '确认到货', exact: true }),
    ).toHaveCount(0)
    const assigned = (await current()).items.find(
      (item: any) => item.id === buyer.id,
    )
    for (const role of ['manufacturing', 'supervisor'])
      await f.call(
        role,
        `/tracking/${buyer.id}/complete`,
        'POST',
        { expectedVersion: assigned.version, actualCompleteDate: '2026-11-20' },
        403,
      )
    await p.context().close()
    const supervisor = await page('supervisor')
    await supervisor.goto(`${root}/npi?view=projects&project=${id}&tab=bom`)
    await expect(
      supervisor.getByRole('button', {
        name: '确认PART-3第9行完成',
        exact: true,
      }),
    ).toHaveCount(0)
    await supervisor
      .getByRole('button', { name: '查看PART-3第9行明细', exact: true })
      .click()
    await expect(
      supervisor
        .getByRole('dialog')
        .getByRole('button', { name: '确认完成', exact: true }),
    ).toHaveCount(0)
    await supervisor.context().close()
    const procurement = await page('buyerPeer')
    await procurement.goto(`${root}/npi?view=procurement&project=${id}&tab=bom`)
    await procurement
      .getByRole('button', { name: '确认PART-4第10行到货', exact: true })
      .click()
    const dialog = procurement.getByRole('dialog', {
      name: '确认到货',
      exact: true,
    })
    await dialog.getByLabel('实际到货日期', { exact: true }).fill('2026-11-20')
    await dialog.getByRole('button', { name: '保存到货', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    assert.equal(
      (await current()).items.find((item: any) => item.id === buyer.id)
        .actualCompleteDate,
      '2026-11-20',
    )
    await procurement.context().close()
  })
  await test('historical BOM views do not expose completion actions', async () => {
    const before = await current()
    await f.importBom(id, 6, true)
    const p = await page('manufacturing')
    await p.goto(`${root}/npi?view=projects&project=${id}&tab=bom`)
    await p
      .getByLabel('BOM版本', { exact: true })
      .selectOption(before.activeBomImportId)
    await expect(p.getByLabel('BOM版本内容', { exact: true })).toBeVisible()
    await p
      .getByRole('button', { name: '查看PART-3第9行明细', exact: true })
      .click()
    await expect(
      p
        .getByRole('dialog')
        .getByRole('button', { name: '确认完成', exact: true }),
    ).toHaveCount(0)
    await p.keyboard.press('Escape')
    await expect(
      p.getByRole('button', { name: '确认PART-3第9行完成', exact: true }),
    ).toHaveCount(0)
    await p.context().close()
  })
  await test('whole-machine completion remains visible in delivery tasks and saves the actual date', async () => {
    const projectId = await f.project()
    const p = await page('manufacturing', true)
    await p.goto(
      `${root}/npi?view=projects&project=${projectId}&tab=manufacturing`,
    )
    const row = p.locator('[data-npi-item]').filter({ hasText: '整机完成' })
    await row.scrollIntoViewIfNeeded()
    await p.locator('.npi-delivery-grid').evaluate((grid) => {
      grid.scrollLeft = 0
    })
    await expect(
      row.getByRole('button', { name: '完成', exact: true }),
    ).toBeInViewport()
    await row.getByRole('button', { name: '完成', exact: true }).click()
    await saveCompletion(p)
    const whole = (await f.detail(projectId)).items.find(
      (item: any) => item.sourceType === 'WHOLE_MACHINE',
    )
    assert.equal(whole.actualCompleteDate, '2026-11-20')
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
