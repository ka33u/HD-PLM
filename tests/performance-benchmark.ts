// SPDX-License-Identifier: AGPL-3.0-or-later
// Build first. TEST_DATABASE_URL must end in _test. BENCH_SCALE=10 and
// BENCH_BROWSER=0 are useful for server-only capacity measurements.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { writeFile, mkdir } from 'node:fs/promises'
import { Agent, get } from 'node:http'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Page } from '@playwright/test'
import { deliveryFixture } from './helpers/delivery-fixture'
import { seedPerformance } from './helpers/perf-data'

const limitedNetwork = process.env.BENCH_NETWORK === '1'
const scale = Number(process.env.BENCH_SCALE || 1)
const repeats = Number(process.env.BENCH_REPEATS || 5)
const rounds = Number(process.env.BENCH_BROWSER ?? 3)
for (const [n, min, max] of [
  [scale, 1, 10],
  [repeats, 1, 30],
  [rounds, 0, 10],
])
  assert(Number.isInteger(n) && n >= min && n <= max)
const round = (value: number) => Math.round(100 * value) / 100
function stats(values: number[]) {
  const times = [...values].sort((a, b) => a - b)
  const mid = Math.floor(times.length / 2)
  return {
    n: times.length,
    medianMs: round((times[mid]! + times[times.length - mid - 1]!) / 2),
    p95Ms: round(times[Math.ceil(0.95 * times.length) - 1]!),
    maxMs: round(times.at(-1)!),
  }
}
const agent = new Agent({ keepAlive: true, maxSockets: 16 })
const f = await deliveryFixture('hd_perf')
let server: ReturnType<typeof spawn> | undefined

// Node fetch transparently decompresses responses. Count raw response bytes on
// the wire instead, excluding headers. Decode and validate JSON outside timings.
function read(url: string, role = 'admin', encoding = 'identity') {
  return new Promise<{
    ms: number
    bytes: number
    coding: string
    body: Buffer
  }>((resolve, reject) => {
    const chunks: Buffer[] = []
    const start = performance.now()
    const req = get(
      url,
      {
        agent,
        headers: {
          cookie: 'session=' + f.actors[role]!.token,
          'accept-encoding': encoding,
        },
      },
      (res) => {
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () => {
          const ms = performance.now() - start
          if (res.statusCode !== 200)
            return reject(
              new Error(
                'GET ' + url + ' ' + role + ' returned ' + res.statusCode,
              ),
            )
          const body = Buffer.concat(chunks)
          resolve({
            ms,
            bytes: body.length,
            coding: res.headers['content-encoding'] || 'identity',
            body,
          })
        })
      },
    )
    req.setTimeout(30000, () => req.destroy(new Error('Request timed out')))
    req.on('error', reject)
  })
}
async function measureApi(root: string, id: string) {
  const prefix = '/api/v1/npi'
  const project = '/projects/' + id
  const endpoints = [
    '/dashboard',
    '/meta',
    '/workbench/manufacturing',
    '/workbench/projects?kind=manufacturing',
    '/workbench/projects?kind=procurement',
    '/quality/projects',
    '/process/projects',
    '/guides',
    '/process-guide',
    '/departments',
    '/project-trash',
    project + '?view=workspace',
    project,
    ...[
      '/bom/tree?format=compact',
      '/bom/tree',
      '/bom/reconciliation',
      '/events',
      '/issues',
      '/kit-status',
      '/lifecycle',
    ].map((p) => project + p),
    '/api/accounts',
    '/api/accounts/history',
    '/api/auth/me',
    '/api/auth/register',
  ]
  const roles = [
    ['technical', '/dashboard'],
    ['supervisor', '/dashboard'],
    ['manufacturing', '/workbench/projects?kind=manufacturing'],
    ['procurement', '/workbench/projects?kind=procurement'],
    ['manufacturing', '/workbench/projects?kind=manufacturing&projectId=' + id],
    ['procurement', '/workbench/projects?kind=procurement&projectId=' + id],
    [
      'manufacturing',
      '/workbench/projects?kind=manufacturing&projectId=' +
        id +
        '&format=compact',
    ],
    [
      'procurement',
      '/workbench/projects?kind=procurement&projectId=' +
        id +
        '&format=compact',
    ],
    ['quality', '/quality/projects'],
    ['process', '/process/projects'],
  ]
  const requests: Record<string, unknown> = {}
  for (const [role, path] of [
    ...endpoints.map((p) => ['admin', p]),
    ...roles,
  ]) {
    const url = root + (path.startsWith('/api/') ? '' : prefix) + path
    const { body, bytes } = await read(url, role)
    if (path !== '/process-guide') {
      const data = JSON.parse(body.toString())
      if (path === '/dashboard') assert.equal(data.projects.length, scale * 8)
    }
    const packed = await read(url, role, 'br, gzip')
    const samples = []
    for (let i = 0; i < repeats; i++) samples.push((await read(url, role)).ms)
    requests[role + ' ' + path.replace(id, ':id')] = {
      ...stats(samples),
      bytes,
      wireBytes: packed.bytes,
      coding: packed.coding,
    }
  }
  const parallel: Record<string, unknown> = {}
  for (const workers of [1, 2, 4, 8]) {
    const batch = () =>
      Promise.all(
        Array.from({ length: workers }, () =>
          read(root + prefix + '/dashboard'),
        ),
      )
    await batch()
    const times: number[] = [],
      wall: number[] = []
    for (let n = 0; n < repeats; n++) {
      const start = performance.now()
      const results = await batch()
      wall.push(performance.now() - start)
      times.push(...results.map((r) => r.ms))
    }
    parallel[workers] = { ...stats(times), batch: stats(wall) }
  }
  return { requests, parallel }
}

// Count from click to data visible and two consecutive render frames without DOM mutations.
const modules = [
  ['新品项目', '[aria-label="新品项目目录"] .pm-table tbody tr'],
  ['生产任务', '[aria-label="生产项目"] .npi-workbench-card'],
  ['采购管理', '[aria-label="采购项目"] .npi-workbench-card'],
  ['工艺管理', 'button.proc-project-row'],
  ['质量管理', 'button.quality-project'],
  ['流程与 SOP', '.npi-guide-card'],
  ['系统设置', '.account-card tbody tr'],
  ['项目回收站', '.npi-trash-table tbody tr'],
  ['首页', '.pm-kpis'],
]
async function stable(page: Page, selector: string, label = '') {
  return page.evaluate(
    async ({ selector, label }) => {
      const start = performance.now()
      if (label) {
        const target = [
          ...document.querySelectorAll<HTMLButtonElement>(
            'nav[aria-label="主导航"] button',
          ),
        ].find((b) => b.textContent?.trim() === label)
        if (!target) throw Error('Missing button ' + label)
        target.click()
      }
      let frames = 0
      const observer = new MutationObserver(() => {
        frames = 0
      })
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      })
      try {
        while (frames < 2) {
          await new Promise(requestAnimationFrame)
          if (performance.now() - start > 20000)
            throw Error('Could not render ' + selector)
          frames =
            (document.querySelector<HTMLElement>(selector)?.offsetWidth ?? 0) >
            0
              ? frames + 1
              : 0
        }
        return performance.now() - (label ? start : 0)
      } finally {
        observer.disconnect()
      }
    },
    { selector, label },
  )
}
async function measureBrowser(root: string) {
  const browser = await chromium.launch(
    process.env.CI
      ? {}
      : { channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome' },
  )
  try {
    const newContext = async () => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      })
      await context.addCookies([
        { name: 'session', url: root, value: f.actors.admin!.token },
      ])
      return context
    }
    let context = await newContext()
    const nav: Record<string, number[]> = {}
    const first: Record<string, number[]> = {}
    const fresh = []
    const network = limitedNetwork
      ? {
          offline: false,
          latency: 40,
          downloadThroughput: 1_250_000,
          uploadThroughput: 625_000,
        }
      : undefined
    const openings = []
    const errors: string[] = []
    // On a shaped connection use a fresh browser context for each pair of
    // cold and repeat visits, including first access to each module.
    const visits = network ? rounds * 2 : rounds + 1
    for (let n = 0; n < visits; n++) {
      const cold = network ? n % 2 === 0 : n === 0
      if (n && cold) {
        await context.close()
        context = await newContext()
      }
      const page = await context.newPage()
      if (network) {
        const session = await context.newCDPSession(page)
        await session.send('Network.enable')
        await session.send('Network.emulateNetworkConditions', network)
      }
      const apiCalls = new Map<string, number>()
      page.on('request', (req) => {
        const url = new URL(req.url())
        if (req.method() === 'GET' && url.pathname.startsWith('/api/')) {
          const key = url.pathname + url.search
          apiCalls.set(key, (apiCalls.get(key) ?? 0) + 1)
        }
      })
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('response', (r) => {
        if (r.status() >= 400)
          errors.push(r.status() + ' ' + new URL(r.url()).pathname)
      })
      await page.goto(root + '/npi', { waitUntil: 'load' })
      const readyMs = round(await stable(page, '.pm-table tbody tr'))
      const timing = await page.evaluate(() => {
        const document = performance.getEntriesByType(
          'navigation',
        )[0] as PerformanceNavigationTiming
        const resources = (
          performance.getEntriesByType(
            'resource',
          ) as PerformanceResourceTiming[]
        ).filter((e) => /^\/(api|assets)\//.test(new URL(e.name).pathname))
        return {
          loadMs: document.loadEventEnd,
          htmlMs: document.responseEnd,
          fcpMs: performance.getEntriesByName('first-contentful-paint')[0]
            ?.startTime,
          assetsBytes: resources
            .filter((r) => new URL(r.name).pathname.startsWith('/assets/'))
            .reduce((n, r) => n + r.transferSize, 0),
          resources: resources.map((r) => ({
            path: new URL(r.name).pathname,
            wire: r.encodedBodySize,
            bytes: r.decodedBodySize,
            transfer: r.transferSize,
            ms: r.duration,
          })),
        }
      })
      const sample = { readyMs, ...timing }
      if (cold) fresh.push(sample)
      else openings.push(sample)
      for (const [label, selector] of modules) {
        const ms = await stable(page, selector, label)
        const timings = cold ? first : nav
        ;(timings[label] ??= []).push(ms)
      }
      for (const [path, count] of apiCalls)
        assert.equal(
          count,
          1,
          'Duplicate read in one navigation cycle: ' + path,
        )
      await page.close()
    }
    assert.deepEqual(errors, [])
    return {
      version: browser.version(),
      network,
      cold: fresh[0],
      coldReady: stats(fresh.map((t) => t.readyMs)),
      firstNavigation: Object.fromEntries(
        Object.entries(first).map(([key, times]) => [key, stats(times)]),
      ),
      warm: openings,
      warmReady: stats(openings.map((t) => t.readyMs)),
      navigation: Object.fromEntries(
        Object.entries(nav).map(([key, times]) => [key, stats(times)]),
      ),
    }
  } finally {
    await browser.close()
  }
}

try {
  const { id, counts, plans } = await seedPerformance(f, scale)
  console.log('Seeded synthetic workload', counts)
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
      BASE_URL: root,
      PORT: String(address.port),
    },
    stdio: 'inherit',
  })
  let ready
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) break
    const response = await fetch(root + '/api/health').catch(() => null)
    if (response?.ok) {
      ready = await response.json()
      break
    }
    await delay(100)
  }
  assert(ready, 'No healthy benchmark server')
  const browser = rounds ? await measureBrowser(root) : undefined
  const { requests, parallel } = await measureApi(root, id)
  const result = {
    version: ready.version,
    node: process.version,
    scale,
    repeats,
    rounds,
    counts,
    requests,
    parallel,
    browser,
    plans,
  }
  await mkdir('runtime', { recursive: true })
  await writeFile('runtime/bench.json', JSON.stringify(result, null, 2) + '\n')
  console.log('runtime/bench.json', requests['admin /dashboard'], parallel)
} finally {
  agent.destroy()
  if (server && server.exitCode === null && server.pid) {
    const exit = new Promise<void>((resolve) =>
      server!.once('exit', () => resolve()),
    )
    server.kill('SIGTERM')
    await exit
  }
  await f.closeDatabase()
}
