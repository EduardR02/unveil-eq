import { cp, rm, watch } from 'node:fs/promises'

process.chdir(import.meta.dir)
const production = Bun.argv.includes('--build')
const cloud = production && Bun.argv.includes('--cloud')
const outdir = cloud ? '.cloud' : 'dist'
// Only explicitly listed assets belong in either build.
await rm(outdir, { recursive: true, force: true })

async function bundle() {
  const build = await Bun.build({
    entrypoints: ['src/main.tsx', 'src/fit.worker.ts', 'src/track.worker.ts', 'src/live-ring.worklet.ts'], outdir, target: 'browser',
    naming: { entry: '[name].[ext]', asset: '[name]-[hash].[ext]' },
    minify: production,
    define: { 'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development'), CLOUD_BUILD: String(cloud) }
  })
  if (!build.success) throw new AggregateError(build.logs, 'Browser bundle failed')
}

const assets = ['_headers', 'autoeq.bin', 'autoeq.txt', 'autoeq-license.txt', 'manifest.webmanifest', 'mark.svg', 'github.svg', 'preview.png']
const copyPublic = () => Promise.all(assets.map(file => cp(`public/${file}`, `${outdir}/${file}`)))

// Keep recordings outside Git. Pin the exact public-domain excerpts used by the player.
const samples = {
  'bugablue.flac': 'da65e6901632cff16c761d8a4cd963be076331aa804f496aa646587e0c174dd4',
  'bugablue.ogg': '8c9fd08c2c34de02e594f7401d031fb31a4049d894251620e5c810157d9d49d4',
  'marriage-of-figaro.flac': '8e93cf2400aef690ef401bbbb3db2902a2afebdf214815b7105f07fa87f14901',
  'marriage-of-figaro.ogg': 'a4b2fc8dea92dbf549088822c620285b1761811f19f789ce25f89c31f980e57b',
}
async function copySample([file, sha256]: [string, string]) {
  const cached = Bun.file(`.samples/${file}`)
  const missing = !await cached.exists()
  let bytes: Uint8Array
  if (missing) {
    const response = await fetch(`https://unveil-eq.lightconelabs.workers.dev/${file}`, { redirect: 'error' })
    if (!response.ok) throw new Error(`Could not download ${file}: HTTP ${response.status}`)
    bytes = await response.bytes()
  } else bytes = await cached.bytes()
  if (Bun.CryptoHasher.hash('sha256', bytes, 'hex') !== sha256) throw new Error(`Unexpected sample data: ${file}`)
  if (missing) await Bun.write(cached, bytes)
  await Bun.write(`${outdir}/${file}`, bytes)
}
const copyPage = () => cp('index.html', `${outdir}/index.html`)
await bundle()
await Promise.all([
  copyPublic(), copyPage(),
  ...Object.entries(samples).map(copySample),
  cp('LICENSE', `${outdir}/license.txt`),
  cp('node_modules/@fontsource-variable/manrope/LICENSE', `${outdir}/manrope-license.txt`),
  cp('node_modules/@fontsource/ibm-plex-mono/LICENSE', `${outdir}/ibm-plex-mono-license.txt`)
])

if (!production) {
  const server = Bun.serve({
    hostname: '127.0.0.1', port: Number(Bun.env.PORT || 5173),
    async fetch(req) {
      const path = new URL(req.url).pathname
      // The distribution is flat. Never pass an absolute or nested path to the OS.
      if (path !== '/' && !/^\/[\w-]+(?:\.[\w-]+)+$/.test(path)) return new Response(null, { status: 404 })
      const file = Bun.file(path === '/' ? 'dist/index.html' : `dist${path}`)
      if (!await file.exists()) return new Response(null, { status: 404 })
      return new Response(file, { headers: {
        'Cache-Control': 'no-cache',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
      } })
    }
  })
  console.log(`Unveil EQ: ${server.url}`)
  async function rebuild(path: string, run: () => Promise<unknown>) {
    for await (const _ of watch(path, { recursive: path === 'src' })) {
      try { await run() } catch (error) { console.error(error) }
    }
  }
  await Promise.all([rebuild('src', bundle), rebuild('public', copyPublic), rebuild('index.html', copyPage)])
}
