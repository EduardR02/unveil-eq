import { cp, mkdir, rm, watch } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { publishCloud } from './scripts/cloudAssets'

process.chdir(import.meta.dir)
const production = Bun.argv.includes('--build')
const cloud = production && Bun.argv.includes('--cloud')
// Local test builds must not replace the last release or the files it keeps for open tabs.
const local = Bun.argv.includes('--local')
// The hosted app also opens at /eq/…, so its files need paths from the root. A local copy can be anywhere.
const root = cloud ? '/' : './'
// Leave the last release intact until the new bundle and retained assets are ready.
const outdir = cloud ? local ? '.wrangler/dev-stage' : '.wrangler/unveil-stage' : 'dist'
// Only explicitly listed assets belong in either build.
await rm(outdir, { recursive: true, force: true })
await mkdir(outdir, { recursive: true })

function shortHash(bytes: Uint8Array) {
  return new Bun.CryptoHasher('sha256').update(bytes).digest('hex').slice(0, 8)
}

function gitBuild(): string | null {
  try {
    const out = Bun.spawnSync(['git', 'rev-parse', '--short', 'HEAD'])
    const sha = out.exitCode === 0 ? out.stdout.toString().trim() : ''
    return /^[a-zA-Z0-9._-]{1,16}$/.test(sha) ? sha : null
  } catch {
    return null
  }
}
const appBuild = production ? gitBuild() : 'dev'

// Fonts and the few icons used by the stylesheet stay files. The page's security policy blocks inlined images.
let mainFont = ''
const externalAssets: Bun.BunPlugin = {
  name: 'external-assets',
  setup(build) {
    build.onResolve({ filter: /\.(woff2|svg)$/ }, async args => {
      const full = resolve(args.resolveDir, args.path)
      const bytes = await Bun.file(full).bytes()
      const ext = extname(full), stem = basename(full, ext)
      const name = `${stem}${production ? `-${shortHash(bytes)}` : ''}${ext}`
      if (stem === 'manrope-latin-wght-normal') mainFont = name
      await Bun.write(join(outdir, name), bytes)
      return { path: `./${name}`, external: true }
    })
  },
}

const staticAssets = ['_headers', 'autoeq-license.txt', 'manifest.webmanifest', 'mark.svg', 'apple-touch-icon.png', 'github.svg', 'preview.png']
const autoeqFiles: Record<'autoeq.txt' | 'autoeq.bin', string> = { 'autoeq.txt': 'autoeq.txt', 'autoeq.bin': 'autoeq.bin' }

async function copyPublic() {
  await Promise.all([
    ...staticAssets.map(file => cp(`public/${file}`, `${outdir}/${file}`)),
    ...(['autoeq.txt', 'autoeq.bin'] as const).map(async file => {
      const bytes = await Bun.file(`public/${file}`).bytes()
      const ext = extname(file)
      const stem = basename(file, ext)
      const name = production ? `${stem}.${shortHash(bytes)}${ext}` : file
      autoeqFiles[file] = name
      await Bun.write(join(outdir, name), bytes)
    }),
  ])
}

let mainJs = 'main.js'
let mainCss = 'main.css'
let themeJs = 'theme.boot.js'

async function writePage() {
  const html = (await Bun.file('index.html').text())
    .replace('./main.css', `./${mainCss}`)
    .replace('./main.js', `./${mainJs}`)
    .replace('./theme.boot.js', `./${themeJs}`)
    .replace('./manrope.woff2', `./${mainFont}`)
  if (![mainCss, mainJs, themeJs, mainFont].every(file => file && html.includes(`./${file}`))) {
    throw new Error('Could not inject bundle URLs into index.html')
  }
  await Bun.write(join(outdir, 'index.html'), html.replaceAll('="./', `="${root}`))
}

function outputName(build: Awaited<ReturnType<typeof Bun.build>>, prefix: string, ext: string) {
  const match = build.outputs.find(o => {
    const file = basename(o.path)
    return (file === `${prefix}${ext}` || file.startsWith(`${prefix}-`)) && file.endsWith(ext)
  })
  if (!match) throw new Error(`Missing build output for ${prefix}${ext}`)
  return basename(match.path)
}

async function bundle() {
  const naming = production
    ? { entry: '[name]-[hash].[ext]', chunk: '[name]-[hash].[ext]', asset: '[name]-[hash].[ext]' }
    : { entry: '[name].[ext]', chunk: '[name].[ext]', asset: '[name].[ext]' }
  const baseDefine = {
    'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development'),
    CLOUD_BUILD: String(cloud),
    APP_BUILD: JSON.stringify(appBuild),
  }
  const workers = await Bun.build({
    entrypoints: ['src/fit.worker.ts', 'src/track.worker.ts', 'src/eq.worker.ts', 'src/motion.worker.ts', 'src/live-ring.worklet.ts', 'src/theme.boot.ts'],
    outdir, target: 'browser', naming, minify: production, define: baseDefine,
  })
  if (!workers.success) throw new AggregateError(workers.logs, 'Worker bundle failed')
  const fitWorker = outputName(workers, 'fit.worker', '.js')
  const trackWorker = outputName(workers, 'track.worker', '.js')
  const eqWorker = outputName(workers, 'eq.worker', '.js')
  const motionWorker = outputName(workers, 'motion.worker', '.js')
  const liveRingWorklet = outputName(workers, 'live-ring.worklet', '.js')
  themeJs = outputName(workers, 'theme.boot', '.js')

  const app = await Bun.build({
    entrypoints: ['src/main.tsx'],
    outdir, target: 'browser', publicPath: './', naming, minify: production,
    plugins: [externalAssets],
    define: {
      ...baseDefine,
      FIT_WORKER_URL: JSON.stringify(`${root}${fitWorker}`),
      TRACK_WORKER_URL: JSON.stringify(`${root}${trackWorker}`),
      EQ_WORKER_URL: JSON.stringify(`${root}${eqWorker}`),
      MOTION_WORKER_URL: JSON.stringify(`${root}${motionWorker}`),
      LIVE_RING_WORKLET_URL: JSON.stringify(`${root}${liveRingWorklet}`),
      AUTOEQ_TXT_URL: JSON.stringify(`${root}${autoeqFiles['autoeq.txt']}`),
      AUTOEQ_BIN_URL: JSON.stringify(`${root}${autoeqFiles['autoeq.bin']}`),
    },
  })
  if (!app.success) throw new AggregateError(app.logs, 'Browser bundle failed')
  mainJs = outputName(app, 'main', '.js')
  mainCss = outputName(app, 'main', '.css')
  await writePage()
  if (cloud) {
    await publishCloud(outdir, local ? '.wrangler/dev-cloud' : '.cloud', `.wrangler/${local ? 'dev' : 'unveil'}-assets.json`, [
      fitWorker, trackWorker, eqWorker, motionWorker, liveRingWorklet, ...Object.values(autoeqFiles),
    ])
  }
}

await Promise.all([
  copyPublic(),
  cp('LICENSE', `${outdir}/license.txt`),
  cp('node_modules/@fontsource-variable/manrope/LICENSE', `${outdir}/manrope-license.txt`),
  cp('node_modules/@fontsource/ibm-plex-mono/LICENSE', `${outdir}/ibm-plex-mono-license.txt`),
])
await bundle()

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
  await Promise.all([rebuild('src', bundle), rebuild('public', copyPublic), rebuild('index.html', writePage)])
}
