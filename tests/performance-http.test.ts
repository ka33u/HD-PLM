// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { Hono } from 'hono'
import {
  clientAssets,
  spaShell,
  compressNpiJson,
  logSlowRequests,
} from '../src/server/http-performance'

const accept = (encoding: string) => ({
  headers: { 'Accept-Encoding': encoding },
})
async function decode(res: Response, encoding: string | null) {
  assert.equal(res.headers.get('Content-Encoding'), encoding)
  assert.match(res.headers.get('Vary') || '', /Accept-Encoding/i)
  const bytes = Buffer.from(await res.arrayBuffer())
  assert.equal(Number(res.headers.get('Content-Length')), bytes.length)
  return encoding === 'br'
    ? brotliDecompressSync(bytes)
    : encoding === 'gzip'
      ? gunzipSync(bytes)
      : bytes
}

test('Vite bundles use their build-time representations and negotiate quality, including exclusions', async () => {
  const app = new Hono().get('/assets/*', clientAssets())
  const assets = await readdir('dist/client/assets')
  for (const ext of ['js', 'css']) {
    const name = assets.find(
      (n) => n.startsWith('index-') && n.endsWith('.' + ext),
    )
    assert.ok(name)
    const url = '/assets/' + name
    const plain = await readFile('dist/client' + url)
    for (const [header, encoding] of [
      ['gzip, br', 'br'],
      ['br;q=0.2, gzip;q=0.9', 'gzip'],
      ['br;q=0, *;q=0.6', 'gzip'],
      ['gzip;q=0.2,identity;q=1', null],
      ['gzip;q=0, br;q=0', null],
      ['', null],
    ] as const) {
      const res = await app.request(url, accept(header))
      assert.equal(res.status, 200)
      assert.equal(
        res.headers.get('Cache-Control'),
        'public, max-age=31536000, immutable',
      )
      assert.match(
        res.headers.get('Content-Type') || '',
        ext === 'js' ? /javascript/ : /text\/css/,
      )
      if (encoding)
        assert.ok(Number(res.headers.get('Content-Length')) < plain.length)
      assert.deepEqual(await decode(res, encoding), plain)
    }
    const head = await app.request(url, { method: 'HEAD', ...accept('br') })
    assert.equal(head.headers.get('Content-Encoding'), 'br')
    assert.equal((await head.arrayBuffer()).byteLength, 0)
    assert.equal((await app.request(url, accept('*;q=0'))).status, 406)
  }
  const missing = await app.request(
    '/assets/old-missing9999.js',
    accept('gzip'),
  )
  assert.equal(missing.status, 404)
  assert.equal(missing.headers.get('Cache-Control'), null)
})

test('SPA documents always revalidate and only matching validators receive a bodyless 304', async () => {
  const app = new Hono().on('GET', ['/login', '/npi'], spaShell())
  const first = await app.request('/npi')
  const tag = first.headers.get('ETag')
  assert.ok(tag)
  assert.equal(first.headers.get('Cache-Control'), 'no-cache')
  assert.equal(
    await first.text(),
    await readFile('dist/client/index.html', 'utf8'),
  )
  for (const value of [tag, '*', '"previous", W/' + tag]) {
    const hit = await app.request('/login', {
      headers: { 'If-None-Match': value },
    })
    assert.equal(hit.status, 304)
    assert.equal(hit.headers.get('ETag'), tag)
    assert.equal(await hit.text(), '')
  }
  assert.equal(
    (await app.request('/npi', { headers: { 'If-None-Match': '"old"' } }))
      .status,
    200,
  )
})

const payload = {
  records: Array.from({ length: 400 }, (_, i) => ({
    i,
    title: '试制工艺任务',
  })),
}
test('only large read-only business JSON is compressed and API cache controls are preserved', async () => {
  const app = new Hono()
  app.use('/api/v1/npi/*', compressNpiJson)
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  app.get('/api/v1/npi/dashboard', (c) => c.json(payload))
  app.get('/api/v1/npi/tiny', (c) => c.json({ ok: true }))
  app.get('/api/v1/npi/error', (c) => c.json(payload, 403))
  app.get('/api/v1/npi/report', (c) => c.body(new Uint8Array(4500)))
  app.get('/api/v1/npi/file', (c) => {
    c.header('Content-Disposition', 'attachment')
    return c.json(payload)
  })
  app.post('/api/v1/npi/change', (c) => c.json(payload))
  app.get('/api/auth/me', (c) => c.json(payload))
  for (const coding of ['br', 'gzip']) {
    const res = await app.request('/api/v1/npi/dashboard', accept(coding))
    assert.equal(res.headers.get('Cache-Control'), 'no-store')
    assert.deepEqual(
      JSON.parse((await decode(res, coding)).toString()),
      payload,
    )
  }
  const plain = await app.request(
    '/api/v1/npi/dashboard',
    accept('br;q=0,gzip;q=0'),
  )
  assert.deepEqual(await plain.json(), payload)
  assert.equal(plain.headers.get('Content-Encoding'), null)
  for (const path of [
    'tiny',
    'error',
    'report',
    'file',
    'change',
    '/api/auth/me',
  ]) {
    const res = await app.request(
      path.startsWith('/') ? path : '/api/v1/npi/' + path,
      { ...accept('gzip'), method: path === 'change' ? 'POST' : 'GET' },
    )
    assert.equal(res.headers.get('Content-Encoding'), null)
  }
})

test('slow logs contain route patterns and transfer size without actual IDs, query strings or credentials', async (t) => {
  const logs: string[] = []
  t.mock.method(console, 'warn', (line: string) => logs.push(line))
  const app = new Hono()
  app.use('*', logSlowRequests(0.001))
  app.use('/api/v1/npi/*', compressNpiJson)
  app.get('/api/v1/npi/projects/:id', (c) => c.json(payload))
  const res = await app.request(
    '/api/v1/npi/projects/hidden-id?search=private',
    { headers: { 'Accept-Encoding': 'gzip', Cookie: 'session=secret' } },
  )
  assert.equal(logs.length, 1)
  assert.doesNotMatch(logs[0], /hidden-id|search|private|secret/)
  const entry = JSON.parse(logs[0])
  assert.equal(entry.route, '/api/v1/npi/projects/:id')
  assert.equal(entry.bytes, (await res.arrayBuffer()).byteLength)
  assert.equal(entry.status, 200)
})
