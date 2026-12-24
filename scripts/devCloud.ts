// Runs the hosted build locally: the built site, and the Worker on a SQLite file.
// `--seed` adds sample EQs so the list opens. Nothing here reaches the live site.
import { Database } from 'bun:sqlite'
import { mkdir, readdir } from 'node:fs/promises'
import { flat, hz } from '../src/grid'
import { pack, summarize, nameKey, type SharedEQ } from '../src/sharedEQ'
import worker from '../worker'

process.chdir(`${import.meta.dir}/..`)
await mkdir('.wrangler', { recursive: true })
const db = new Database('.wrangler/dev-cloud.sqlite', { create: true })
if (!db.query("SELECT 1 FROM sqlite_master WHERE name = 'shared_eqs'").get()) {
  for (const file of (await readdir('migrations')).sort()) db.exec(await Bun.file(`migrations/${file}`).text())
}

type Statement = { run(): Promise<unknown> }
const allow = { limit: async () => ({ success: true }) }
const env = {
  DB: {
    prepare: (sql: string) => ({ bind: (...args: (number | string | null)[]) => ({
      run: async () => db.query(sql).run(...args),
      first: async <T>() => db.query(sql).get(...args) as T | null,
      all: async <T>() => ({ results: db.query(sql).all(...args) as T[] }),
    }) }),
    async batch(statements: Statement[]) {
      db.exec('BEGIN')
      try {
        for (const statement of statements) await statement.run()
        db.exec('COMMIT')
      } catch (error) { db.exec('ROLLBACK'); throw error }
    },
  },
  VISITS: allow, SUBMISSIONS: allow,
}

if (Bun.argv.includes('--seed')) {
  const models = ['Sennheiser HD 600', 'Sennheiser HD 650', 'HIFIMAN HE400se', 'Beyerdynamic DT 770 Pro (80 Ohm)']
  const names = ['Warm with soft treble', 'Bass for techno', 'Late night', 'Clear vocals', 'Less boxy', 'Old records']
  const insert = db.query(`INSERT OR IGNORE INTO shared_eqs (id, owner, model, name, name_key, author, published, data, graph, bands)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const listen = db.query('INSERT OR IGNORE INTO shared_listeners (eq_id, browser, liked) VALUES (?, ?, ?)')
  models.forEach((model, m) => names.forEach((name, n) => {
    const bass = [3, 7, 1, -2, 0, 4][n], mids = [0, -1, 0, 2, -4, 1][n], treble = [-3, 1, -4, 2, 1, -5][n]
    const curve = flat().map((_, i) => {
      const f = hz(i)
      return bass / (1 + (f / 140) ** 2) + mids * Math.exp(-((Math.log2(f / 700) / 1.2) ** 2)) + treble / (1 + (5000 / f) ** 2)
    })
    const eq: SharedEQ = { model, start: 'none', base: null, preference: pack(curve),
      manual: n === 1 ? [{ type: 'PK', freq: 3200, gain: -2.5, q: 1.4 }] : [] }
    const { graph, bands } = summarize(eq)
    const id = `00000000-0000-4000-8000-0000000000${m}${n}`
    insert.run(id, `sample-${m}-${n}`, model, name, nameKey(name), ['', 'Mira', 'jk', '', 'Tobi', ''][n],
      Date.now() - (m * 6 + n) * 86400000, JSON.stringify(eq), JSON.stringify(graph), JSON.stringify(bands))
    for (let i = 0; i < 3 + n + m; i++) listen.run(id, `listener-${i}`, i % (2 + m) === 0 ? 1 : 0)
  }))
}

const csp = /Content-Security-Policy: (.+)/.exec(await Bun.file('public/_headers').text())![1]
const server = Bun.serve({
  hostname: 'localhost', port: Number(Bun.env.PORT || 8791),
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname.startsWith('/api/')) return worker.fetch(request, env)
    if (pathname !== '/' && !/^\/[\w-]+(?:\.[\w-]+)+$/.test(pathname)) return new Response(null, { status: 404 })
    const file = Bun.file(pathname === '/' ? '.wrangler/dev-cloud/index.html' : `.wrangler/dev-cloud${pathname}`)
    return await file.exists() ? new Response(file, { headers: { 'Cache-Control': 'no-cache', 'Content-Security-Policy': csp } })
      : new Response(null, { status: 404 })
  },
})
console.log(`Hosted build: ${server.url}`)
