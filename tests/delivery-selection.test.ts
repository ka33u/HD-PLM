import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, closeSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { deliveryFixture } from './helpers/delivery-fixture'

const f = await deliveryFixture('hd_delivery_selection')
const id = await f.project()
let detail = await f.importBom(id, 55)
const whole = detail.items.find(
  (item: any) => item.sourceType === 'WHOLE_MACHINE',
)
const part = (code: string) =>
  detail.items.find((item: any) => item.bomReference?.materialCode === code)
const finished = part('PART-0'),
  purchased = part('PART-1')
await f.call('manufacturing', `/tracking/${finished.id}/complete`, 'POST', {
  expectedVersion: finished.version,
  actualCompleteDate: '2026-11-19',
})
await f.call('manufacturing', `/projects/${id}/bom/assign`, 'POST', {
  items: [{ id: purchased.bomItemId, expectedVersion: purchased.version }],
  ownerId: f.actors.procurement!.id,
  reason: '交付勾选采购范围验证',
})
async function external(
  name: string,
  category = 'material',
  role = 'manufacturing',
) {
  return f.call(
    'technical',
    `/projects/${id}/external-items`,
    'POST',
    {
      category,
      name,
      trackingType: role === 'procurement' ? 'purchase' : 'material',
      ownerId: f.actors[role]!.id,
      qty: '1',
      unit: '套',
      requiredDate: '2026-11-15',
      requestId: crypto.randomUUID(),
    },
    201,
  )
}
const tooling = await external('定位工装', 'tooling')
const material = await external('BOM外零件')
const purchase = await external('BOM外采购件', 'material', 'procurement')
const targetIds = [whole.id, tooling.id, material.id].sort()
const probe = createServer()
await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
const address = probe.address()
assert(address && typeof address !== 'string')
const root = `http://localhost:${address.port}`
const port = address.port
await new Promise<void>((resolve) => probe.close(() => resolve()))
mkdirSync('runtime/test-evidence', { recursive: true })
const log = openSync('runtime/delivery-selection-server.log', 'w')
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
  const url = `${root}/npi?view=projects&project=${id}&tab=manufacturing`
  async function page(role: string, mobile = false) {
    const context = await browser!.newContext({
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 960 },
    })
    await context.addCookies([
      { name: 'session', value: f.actors[role]!.token, url: root },
    ])
    const p = await context.newPage()
    p.on('pageerror', (error) => errors.push(error.message))
    return p
  }
  const checkbox = (p: Page, itemId: string) =>
    p.locator(`[data-npi-item="${itemId}"]`).getByRole('checkbox')
  async function fillBatch(p: Page, count: number, complete = false) {
    const dialog = p.getByRole('dialog')
    await dialog
      .getByLabel('统一填写日期', { exact: true })
      .fill(complete ? '2026-11-20' : '2026-11-22')
    await dialog.getByRole('button', { name: '统一填入', exact: true }).click()
    await dialog
      .getByRole('button', {
        name: complete ? `确认 ${count} 项已实际完成` : `提交 ${count} 项回复`,
        exact: true,
      })
      .click()
    await expect(dialog).toContainText(
      complete ? `已确认实际完成 ${count} 个部件` : `已回复 ${count} 个部件`,
    )
  }
  await test('delivery checkboxes support Shift selection, preserve hidden choices and update only the selected machine, tooling and external part', async () => {
    const p = await page('manufacturing')
    await p.goto(url)
    await p.getByLabel('交付任务状态', { exact: true }).selectOption('all')
    await expect(checkbox(p, finished.id)).toBeDisabled()
    await expect(checkbox(p, purchased.id)).toBeDisabled()
    await expect(checkbox(p, purchase.id)).toBeDisabled()
    const enabled = p.locator('[data-npi-item] input[type=checkbox]:enabled')
    await enabled.first().check()
    await enabled.nth(2).click({ modifiers: ['Shift'] })
    const selected = await p
      .locator('[data-npi-item]:has(input:checked)')
      .evaluateAll((rows) =>
        rows.map((row) => row.getAttribute('data-npi-item')).sort(),
      )
    assert.deepEqual(selected, targetIds)
    await expect(
      p.getByLabel('选择本页可回复交付任务', { exact: true }),
    ).toHaveJSProperty('indeterminate', true)
    assert(
      (await p.locator('[data-npi-item]').first().boundingBox())!.height <= 36,
    )
    await p.screenshot({
      path: 'runtime/test-evidence/delivery-selection-desktop.png',
    })
    await p.getByLabel('搜索交付任务', { exact: true }).fill('没有匹配项')
    await expect(p.locator('.npi-delivery-selection')).toContainText(
      '3 项在当前筛选外',
    )
    await p.getByRole('button', { name: '批量回复 3 项', exact: true }).click()
    const dialog = p.getByRole('dialog')
    await expect(dialog).toContainText('仅显示从 交付任务 带入的 3 项')
    await expect(dialog.locator('tbody tr')).toHaveCount(3)
    await fillBatch(p, 3)
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    assert.deepEqual(
      (await f.detail(id)).items
        .filter((item: any) => item.currentCommittedDate)
        .map((item: any) => item.id)
        .sort(),
      targetIds,
    )
    await p.getByRole('button', { name: '批量完成 3 项', exact: true }).click()
    await expect(
      dialog.getByRole('button', { name: '实际完成', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await fillBatch(p, 3, true)
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(p.locator('.npi-delivery-selection')).toHaveCount(0)
    const saved = (await f.detail(id)).items.filter((item: any) =>
      targetIds.includes(item.id),
    )
    assert(saved.every((item: any) => item.actualCompleteDate === '2026-11-20'))
    await p.context().close()
  })
  await test('page select-all preserves other pages and 53 selected tasks complete in two batches without adding unselected purchase items', async () => {
    const p = await page('peer')
    await p.goto(url)
    const header = p.getByLabel('选择本页可回复交付任务', { exact: true })
    await header.check()
    const firstCount = await p.locator('[data-npi-item] input:checked').count()
    const pages = p.getByLabel('交付任务分页', { exact: true })
    await pages.getByRole('button', { name: '下一页', exact: true }).click()
    await header.check()
    await expect(p.locator('.npi-delivery-selection')).toContainText(
      '已选 53 项',
    )
    await header.uncheck()
    await expect(p.locator('.npi-delivery-selection')).toContainText(
      `已选 ${firstCount} 项`,
    )
    await header.check()
    await p.getByRole('button', { name: '批量完成 53 项', exact: true }).click()
    const dialog = p.getByRole('dialog')
    await expect(dialog).toContainText('已选 50 项')
    await fillBatch(p, 50, true)
    await expect(dialog).toContainText('已选 3 项')
    await fillBatch(p, 3, true)
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    detail = await f.detail(id)
    assert(
      detail.items
        .filter((item: any) => item.ownerId === f.actors.manufacturing!.id)
        .every((item: any) => item.actualCompleteDate),
    )
    assert(
      detail.items
        .filter((item: any) => item.ownerId === f.actors.procurement!.id)
        .every((item: any) => !item.actualCompleteDate),
    )
    assert.equal(
      detail.items.find((item: any) => item.id === finished.id)
        .actualCompleteDate,
      '2026-11-19',
    )
    await p.context().close()
  })
  await test('procurement department members select external purchase tasks and batch arrival works on mobile', async () => {
    const p = await page('buyerPeer', true)
    await p.goto(`${root}/npi?view=procurement&project=${id}&tab=bom`)
    await p.getByRole('button', { name: /BOM外采购件 ·/ }).click()
    await checkbox(p, purchase.id).check()
    const row = p.locator(`[data-npi-item="${purchase.id}"]`)
    assert((await row.boundingBox())!.height <= 40)
    await expect(row.locator('td').first()).toHaveCSS('display', 'table-cell')
    await p
      .getByRole('button', { name: '批量到货 1 项', exact: true })
      .scrollIntoViewIfNeeded()
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    await p.screenshot({
      path: 'runtime/test-evidence/delivery-selection-mobile.png',
    })
    await p.getByRole('button', { name: '批量到货 1 项', exact: true }).click()
    const dialog = p.getByRole('dialog')
    await expect(
      dialog.getByRole('button', { name: '实际到货', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(dialog.locator('tbody tr')).toHaveCount(1)
    await fillBatch(p, 1, true)
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    assert.equal(
      (await f.detail(id)).items.find((item: any) => item.id === purchase.id)
        .actualCompleteDate,
      '2026-11-20',
    )
    await p.context().close()
  })
  const fresh = await external('后续生产件')
  await test('administrators keep mixed production and procurement selections separate', async () => {
    const p = await page('admin')
    await p.goto(url)
    await checkbox(p, fresh.id).check()
    await checkbox(p, purchased.id).check()
    await p.getByRole('button', { name: '批量回复 1 项', exact: true }).click()
    const dialog = p.getByRole('dialog')
    await expect(dialog.locator('tbody tr')).toHaveCount(1)
    await expect(dialog.locator('tbody')).toContainText('后续生产件')
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await p.getByRole('button', { name: '采购回复 1 项', exact: true }).click()
    await expect(dialog.locator('tbody tr')).toHaveCount(1)
    await expect(dialog.locator('tbody')).toContainText('PART-1')
    await expect(dialog.locator('tbody')).not.toContainText('后续生产件')
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await p.getByRole('button', { name: '清空选择', exact: true }).click()
    await expect(p.locator('.npi-delivery-selection')).toHaveCount(0)
    await p.context().close()
  })
  await test('ownership refresh removes stale selections and supervisors cannot select tasks', async () => {
    const p = await page('manufacturing')
    await p.goto(url)
    await checkbox(p, fresh.id).check()
    await f.call('technical', `/tracking/${fresh.id}/plan`, 'PATCH', {
      expectedVersion: fresh.version,
      ownerId: f.actors.nextMfg!.id,
      reason: '移交独立制造组',
    })
    await p.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(checkbox(p, fresh.id)).toBeDisabled()
    await expect(p.locator('.npi-delivery-selection')).toHaveCount(0)
    await p.context().close()
    const supervisor = await page('supervisor')
    await supervisor.goto(url)
    await expect(
      supervisor.getByLabel('选择本页可回复交付任务', { exact: true }),
    ).toBeDisabled()
    await expect(
      supervisor.locator('[data-npi-item] input[type=checkbox]:enabled'),
    ).toHaveCount(0)
    await supervisor.context().close()
  })
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  server.kill('SIGTERM')
  await delay(250)
  closeSync(log)
  await f.closeDatabase()
}
