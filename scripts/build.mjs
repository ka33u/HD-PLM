import './check-guides.mjs'
import { build as viteBuild } from 'vite'
import { build as serverBuild } from 'esbuild'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
await viteBuild()
// Precompress immutable browser assets here to keep zlib off the server request path.
const assets = 'dist/client/assets'
for (const name of await readdir(assets)) {
  if (!/\.(js|css)$/.test(name)) continue
  const file = assets + '/' + name
  const data = await readFile(file)
  await writeFile(file + '.gz', gzipSync(data, { level: 9 }))
  await writeFile(
    file + '.br',
    brotliCompressSync(data, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 9 },
    }),
  )
}

await serverBuild({
  entryPoints: {
    server: 'src/server/index.ts',
    setup: 'scripts/setup.ts',
    migrate: 'scripts/migrate.ts',
  },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  sourcemap: true,
})
console.log('已生成独立前端与服务端：dist/client + dist/server.mjs')
