// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'
import { serveStatic } from '@hono/node-server/serve-static'
import type { Handler, MiddlewareHandler } from 'hono'
import { routePath } from 'hono/route'
import { parseAccept } from 'hono/utils/accept'

type Encoding = 'br' | 'gzip' | 'identity'
const suffix = { br: '.br', gzip: '.gz', identity: '' }
const encodings = ['br', 'gzip', 'identity'] as const

// Explicit weights override "*" and identity remains the fallback unless excluded.
function preferred(
  header: string | undefined,
  available: (e: Encoding) => boolean = () => true,
) {
  if (!header) return 'identity'
  const accepts = parseAccept(header)
  const weight = (encoding: string) =>
    accepts.find((v) => v.type.toLowerCase() === encoding)?.q
  const wildcard = weight('*')
  let best: Encoding | undefined
  let quality = 0
  for (const encoding of encodings) {
    const q =
      weight(encoding) ??
      (encoding === 'identity'
        ? wildcard === 0
          ? 0
          : Number.MIN_VALUE
        : (wildcard ?? 0))
    if (q > quality && available(encoding)) {
      best = encoding
      quality = q
    }
  }
  return best
}

export function clientAssets(root = './dist/client'): MiddlewareHandler {
  // Only Vite's fingerprinted files receive permanent caching. Older retained
  // chunks without precompressed siblings still work after a rolling upgrade.
  const files = readdir(root + '/assets').then(
    (names) => new Set(names),
    () => new Set<string>(),
  )
  const handlers = Object.fromEntries(
    encodings.map((encoding) => [
      encoding,
      serveStatic({
        root,
        rewriteRequestPath: (path) => path + suffix[encoding],
      }),
    ]),
  )
  return async (c, next) => {
    const name = /^\/assets\/([\w.-]+-[\w-]{8}\.(js|css))$/.exec(c.req.path)
    if (!name) return handlers.identity(c, next)
    const names = await files
    if (!names.has(name[1])) return next()
    c.header('Vary', 'Accept-Encoding')
    const encoding = preferred(c.req.header('Accept-Encoding'), (e) =>
      names.has(name[1] + suffix[e]),
    )
    if (!encoding) return c.body(null, 406)
    const result = await handlers[encoding](c, next)
    if (result?.ok) {
      result.headers.set('Cache-Control', 'public, max-age=31536000, immutable')
      if (encoding !== 'identity') {
        result.headers.set('Content-Encoding', encoding)
        result.headers.set(
          'Content-Type',
          name[2] === 'css' ? 'text/css' : 'text/javascript',
        )
      }
    }
    return result
  }
}

export function spaShell(file = 'dist/client/index.html'): Handler {
  let cached: { html: string; tag: string } | undefined
  return async (c) => {
    c.header('Cache-Control', 'no-cache')
    if (!cached) {
      try {
        const html = await readFile(file, 'utf8')
        const tag =
          '"' + createHash('sha256').update(html).digest('base64url') + '"'
        cached = { html, tag }
      } catch {
        return c.text(
          '请先执行 npm run build，或通过 npm run dev 启动前端',
          503,
        )
      }
    }
    const { html, tag } = cached
    c.header('ETag', tag)
    const validators = c.req.header('If-None-Match')?.split(',')
    if (
      validators?.some(
        (v) => v.trim() === '*' || v.trim().replace(/^W\//, '') === tag,
      )
    )
      return c.body(null, 304)
    c.header('Content-Length', String(Buffer.byteLength(html)))
    return c.html(html)
  }
}

const compressBr = promisify(brotliCompress)
const compressGzip = promisify(gzip)
// Compress successful read-only business JSON only. Never cache private
// responses or compress credentials, error text, uploads, or file streams.
export const compressNpiJson: MiddlewareHandler = async (c, next) => {
  await next()
  const res = c.res
  const h = res.headers
  if (
    c.req.method !== 'GET' ||
    res.status !== 200 ||
    !h.get('Content-Type')?.startsWith('application/json') ||
    h.has('Content-Encoding') ||
    h.has('Content-Range') ||
    h.has('Content-Disposition') ||
    h.has('Set-Cookie') ||
    h.get('Cache-Control')?.includes('no-transform')
  )
    return
  h.append('Vary', 'Accept-Encoding')
  const header = c.req.header('Accept-Encoding')
  const encoding = preferred(header)
  if (encoding === 'identity') return
  if (!encoding) {
    c.res = new Response(null, { status: 406 })
    c.res.headers.delete('Content-Length')
    return
  }
  const data = new Uint8Array(await res.arrayBuffer())
  const useEncoding =
    data.byteLength >= 2048 || !preferred(header, (e) => e === 'identity')
  const output = !useEncoding
    ? data
    : encoding === 'br'
      ? await compressBr(data, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 3 },
        })
      : await compressGzip(data, { level: 2 })
  c.res = new Response(output, res)
  c.res.headers.set('Content-Length', String(output.byteLength))
  if (useEncoding) c.res.headers.set('Content-Encoding', encoding)
}

export function logSlowRequests(
  ms = Number(process.env.SLOW_REQUEST_MS ?? 200),
): MiddlewareHandler {
  return async (c, next) => {
    if (!Number.isFinite(ms) || ms <= 0) return next()
    const start = performance.now()
    await next()
    const duration = performance.now() - start
    if (duration < ms) return
    const res = c.res
    const bytes = res.headers.get('Content-Length')
    // Log route templates, never IDs, queries, credentials, or request data.
    console.warn(
      JSON.stringify({
        event: 'slow_http',
        method: c.req.method,
        route: routePath(c),
        status: res.status,
        ms: Math.round(duration),
        bytes:
          c.req.method === 'HEAD' || res.status === 304
            ? 0
            : bytes !== null
              ? Number(bytes)
              : null,
      }),
    )
  }
}
