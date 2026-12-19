// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect, type Locator, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { today } from '../src/lib/npi/domain'
import { deliveryFixture } from './helpers/delivery-fixture'
import { processPhoto } from './helpers/lifecycle-fixture'

const desktop = { width: 1440, height: 1000 }
const phone = { width: 390, height: 844 }
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true })
const row = (page: Page, title: string) =>
  page
    .locator('.proc-records tbody tr')
    .filter({ has: page.getByText(title, { exact: true }) })
async function shot(page: Page, scene: string) {
  await page.screenshot({
    path: 'runtime/test-evidence/process-' + scene + '.png',
    animations: 'disabled',
  })
  if (page.viewportSize()?.width !== phone.width) return
  const overflow = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        'html, .proc-panel, .proc-scroll, .proc-dialog, .proc-body, .proc-footer',
      ),
    )
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => [
        el.className || el.tagName,
        el.scrollWidth,
        el.clientWidth,
      ]),
  )
  assert.deepEqual(overflow, [], 'Horizontal overflow at 390px in ' + scene)
}

await test('process workbench, tooling, trials, mobile follow-up and project permissions', async () => {
  const f = await deliveryFixture('hd_process_browser')
  let server: ReturnType<typeof spawn> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    const { users } = await import('../src/lib/db/schema/users')
    const { hashPassword } = await import('../src/lib/auth/accounts')
    const email = 'process@example.invalid'
    const password = 'Process-test-' + crypto.randomUUID()
    await f.db
      .update(users)
      .set({
        email,
        name: '工艺员 李工',
        passwordHash: await hashPassword(password),
      })
      .where(eq(users.id, f.actors.process!.id))
    for (const [role, name] of Object.entries({
      technical: '设计部 陈工',
      manufacturing: '制造部 赵工',
      processPeer: '工艺员 周工',
    })) {
      await f.db
        .update(users)
        .set({ name })
        .where(eq(users.id, f.actors[role]!.id))
    }
    const day = today()
    const model = 'TY-160M-4 15 kW'
    const pid = (
      await f.call(
        'technical',
        '/projects',
        'POST',
        {
          name: '永磁同步电动机',
          motorModel: model,
          motorCode: 'HD-TY160-01',
          orderQuantity: 3,
          technicalOwnerId: f.actors.technical!.id,
          manufacturingOwnerId: f.actors.manufacturing!.id,
          requiredKitDate: day,
          prototypeRequiredDate: day,
        },
        201,
      )
    ).id
    await f.project()
    const tool = await f.call(
      'technical',
      '/projects/' + pid + '/external-items',
      'POST',
      {
        category: 'tooling',
        trackingType: 'material',
        name: '绕线定位夹具',
        specification: 'J-012',
        qty: '1',
        unit: '套',
        ownerId: f.actors.manufacturing!.id,
        requiredDate: day,
        requestId: crypto.randomUUID(),
      },
      201,
    )
    await f.call('manufacturing', '/tracking/' + tool.id + '/promise', 'POST', {
      committedDate: day,
      expectedVersion: tool.version,
    })

    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const address = probe.address()
    assert(address && typeof address !== 'string')
    const root = 'http://127.0.0.1:' + address.port
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    server = spawn(process.execPath, ['dist/server.mjs'], {
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(address.port),
        BASE_URL: root,
      },
      stdio: 'pipe',
    })
    let logs = ''
    server.stderr?.on('data', (x) => (logs += x))
    let ready = false
    for (let i = 0; i < 80; i++) {
      ready = await fetch(root + '/api/health')
        .then((r) => r.ok)
        .catch(() => false)
      if (ready || server.exitCode !== null) break
      await delay(125)
    }
    assert(ready, logs || 'Isolated process test server did not start')
    await mkdir('runtime/test-evidence', { recursive: true })
    browser = await chromium.launch(process.env.CI ? {} : { channel: 'chrome' })
    const errors: string[] = []
    const openPage = async (role?: string) => {
      const context = await browser!.newContext({ viewport: desktop })
      context.setDefaultTimeout(10000)
      if (role)
        await context.addCookies([
          { name: 'session', value: f.actors[role]!.token, url: root },
        ])
      const page = await context.newPage()
      page.on('pageerror', (e) => errors.push(e.message))
      return page
    }

    const page = await openPage()
    await page.goto(root + '/login')
    await page.getByLabel('邮箱', { exact: true }).fill(email)
    await page.getByLabel('密码', { exact: true }).fill(password)
    await button(page, '登录').click()
    const projects = page.getByRole('region', { name: '工艺项目', exact: true })
    const entries = projects.getByRole('button', { name: /^打开.+工艺台账$/ })
    await expect(entries).toHaveCount(2)
    await shot(page, '01-workbench')
    await projects.getByLabel('搜索工艺项目').fill('TY-160M')
    await expect(entries).toHaveCount(1)
    const selected = entries.filter({ hasText: model })
    await selected.click()
    await expect(button(page, '登记新工艺')).toBeVisible()
    await expect(page).toHaveURL(new RegExp('project=' + pid))
    await page.reload()
    const dialog = page.getByRole('dialog')
    const processName = '定子绕线端部成型试制'
    const fixtureName = '绕线夹具定位精度验证'
    const processRow = row(page, processName)
    const toolRow = row(page, fixtureName)
    for (const [kind, title, description] of [
      ['新工艺', processName, '调整绕线张力，首件测量端部高度并记录回弹量。'],
      ['新工装', fixtureName, '装配限位块，试装三件并记录重复定位偏差。'],
    ]) {
      await button(page, '登记' + kind).click()
      await dialog.getByLabel('事项名称').fill(title)
      await expect(dialog.getByLabel('责任人', { exact: true })).toHaveValue(
        f.actors.process!.id,
      )
      if (kind === '新工装')
        await dialog
          .getByLabel('责任人', { exact: true })
          .selectOption(f.actors.processPeer!.id)
      await dialog.getByLabel('计划完成日期').fill(day)
      await dialog.getByLabel('适用零件或工序').fill('定子线圈 · 绕线成型')
      await dialog.getByLabel('要求与方案').fill(description)
      await dialog.getByLabel('关联交付工装').selectOption(tool.id)
      await expect(
        dialog.getByText('预计 ' + day, { exact: true }),
      ).toBeVisible()
      await shot(page, kind === '新工艺' ? '02-register' : '03-tooling')
      await button(dialog, '保存登记').click()
      await expect(dialog).toHaveCount(0)
      await expect(row(page, title)).toContainText('待开展')
      await expect(row(page, title)).toContainText('绕线定位夹具')
    }
    await expect(toolRow).toContainText('工艺员 周工')
    const follow = async (status: string, note: string, scene?: string) => {
      await button(processRow, '跟进').click()
      await dialog.getByLabel('跟进状态').selectOption({ label: status })
      await expect(dialog.getByLabel('跟进日期')).toHaveValue(day)
      await dialog.getByLabel('进展与验证结论').fill(note)
      if (scene) await shot(page, scene)
      await button(dialog, '保存跟进').click()
      await expect(dialog).toHaveCount(0)
      await expect(processRow).toContainText(status)
      await expect(processRow).toContainText(note)
    }
    await follow('进行中', '首件试制完成，准备测量绕组端部高度。')
    const defect = '端部高度超差，调整限位块后重新试制。'
    await follow('待整改', defect, '04-follow')
    await button(page, '返回工艺项目').click()
    await projects.getByLabel('工艺项目筛选').selectOption('rework')
    await expect(selected.locator('[data-caption="待整改"]')).toHaveText('1')
    await expect(selected.locator('[data-caption="待跟进"]')).toHaveText('2')
    await page.setViewportSize(phone)
    await shot(page, '05-mobile-workbench')
    await selected.click()
    await expect(processRow).toContainText('待整改')
    await shot(page, '06-mobile-ledger')
    await button(processRow, '详情').click()
    await dialog.locator('input[type=file][multiple]').setInputFiles({
      name: '首件现场.png',
      mimeType: 'image/png',
      buffer: processPhoto,
    })
    await dialog.getByRole('button', { name: /上传照片（1）/ }).click()
    await expect(dialog.getByText(/本批 1 张照片已全部上传/)).toBeVisible()
    await button(dialog, '返回列表').click()
    await follow('待验证', '限位块已修正，提交三件复验。', '07-mobile-follow')
    const result = '复验三件端部高度均符合图纸要求，验证通过。'
    await follow('已完成', result)
    await expect(button(processRow, '跟进')).toHaveCount(0)
    await expect(button(toolRow, '跟进')).toBeVisible()
    await button(processRow, '详情').click()
    const history = dialog.getByRole('region', { name: '跟踪历史' })
    await expect(history).toContainText(defect)
    await expect(history.locator('li').first()).toContainText(result)
    await expect(dialog.getByRole('button', { name: /查看照片/ })).toHaveCount(
      1,
    )
    await expect(dialog.locator('input[type=file]')).toHaveCount(0)
    await shot(page, '08-mobile-history')
    await page.setViewportSize(desktop)
    await shot(page, '09-history')
    await button(dialog, '返回列表').click()
    await page.getByLabel('工艺事项状态').selectOption('open')
    await expect(processRow).toHaveCount(0)
    await expect(toolRow).toBeVisible()
    await page.context().close()

    for (const role of ['technical', 'supervisor']) {
      const viewer = await openPage(role)
      await viewer.goto(
        role === 'technical'
          ? root + '/npi?view=process&project=' + pid
          : root + '/npi?view=projects&project=' + pid + '&tab=process',
      )
      const ledger = viewer.getByRole('region', { name: '项目工艺台账' })
      await expect(ledger).toBeVisible()
      await expect(row(viewer, processName)).toContainText(result)
      const pending = row(viewer, fixtureName)
      await expect(pending).toContainText('待开展')
      const owner = role === 'technical'
      await expect(button(ledger, '登记新工艺')).toHaveCount(owner ? 1 : 0)
      await expect(button(pending, '跟进')).toHaveCount(owner ? 1 : 0)
      await shot(viewer, '10-' + role)
      await viewer.getByRole('tab', { name: '项目流程' }).click()
      await expect(
        viewer.getByText('工艺工装待跟进 1 项', { exact: true }),
      ).toBeVisible()
      await button(viewer, '查看工艺工装').click()
      await expect(pending).toBeVisible()
      await button(pending, '详情').click()
      const detail = viewer.getByRole('dialog')
      await expect(detail.getByText('登记 · 待开展')).toBeVisible()
      await expect(button(detail, '编辑')).toHaveCount(owner ? 1 : 0)
      if (!owner) {
        await expect(
          detail.getByRole('button', { name: /^(作废|跟进|重新跟进)$/ }),
        ).toHaveCount(0)
        await expect(detail.locator('input[type=file]')).toHaveCount(0)
      }
      await viewer.context().close()
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser?.close()
    if (server && server.exitCode === null) {
      const exit = new Promise<void>((resolve) =>
        server!.once('exit', () => resolve()),
      )
      server.kill('SIGTERM')
      await exit
    }
    await f.closeDatabase()
  }
})
