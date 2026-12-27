import 'dotenv/config'
import { serve } from '@hono/node-server'
import { clientAssets, spaShell } from './http-performance'
import { app } from './app'
import { closeDatabase } from '../lib/db'

app.use('*', async (c, next) => {
  c.header(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  )
  await next()
})
app.get('/assets/*', clientAssets())
app.on(
  'GET',
  ['/', '/npi', '/npi/trash', '/login', '/register', '/account', '/accounts'],
  spaShell(),
)
app.get('*', (c) => c.text('页面不存在', 404))
const server = serve({
  fetch: app.fetch,
  hostname: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 3410),
})
console.log(
  `新品协同已启动：${process.env.BASE_URL || 'http://localhost:3410'}`,
)
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    server.close(() => {
      void closeDatabase().then(() => process.exit(0))
    })
  })
