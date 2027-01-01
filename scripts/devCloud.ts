// Runs the hosted build locally: the built site, and the Worker on a SQLite file.
// `--seed` adds sample EQs so the list opens. Nothing here reaches the live site.
import { Database } from 'bun:sqlite'
import { mkdir, readdir } from 'node:fs/promises'
import { flat, hz } from '../src/grid'
import { idLetters } from '../src/eqLink'
import { graphOf, nameKey, nameStarts, pack, type SharedEQ } from '../src/sharedEQ'
import worker from '../worker'
import { measured } from '../worker/eqs'

process.chdir(`${import.meta.dir}/..`)
await mkdir('.wrangler', { recursive: true })
const db = new Database('.wrangler/dev-cloud.sqlite', { create: true })
if (!db.query("SELECT 1 FROM sqlite_master WHERE name = 'shared_eqs'").get()) {
  for (const file of (await readdir('migrations')).sort()) db.exec(await Bun.file(`migrations/${file}`).text())
}

type Statement = { rows(): never[] }
const allow = { limit: async () => ({ success: true }) }
const env = {
  DB: {
    prepare: (sql: string) => ({ bind: (...args: (number | string | null)[]) => ({
      run: async () => db.query(sql).run(...args),
      first: async <T>() => db.query(sql).get(...args) as T | null,
      all: async <T>() => ({ results: db.query(sql).all(...args) as T[] }),
      rows: () => db.query(sql).all(...args) as never[],
    }) }),
    batch: async (statements: Statement[]) => db.transaction(() => statements.map(statement => ({ results: statement.rows() })))(),
  },
  VISITS: allow, SUBMISSIONS: allow, ASSETS: { fetch: file },
}

if (Bun.argv.includes('--seed')) {
  const catalog = new Set((await Bun.file('public/autoeq.txt').text()).trim().split(/\r?\n/))
  // The first model gets the long list. The others share the rest.
  const models = ['HIFIMAN Ananda Nano', 'Sennheiser HD 600', 'Sennheiser HD 650', 'Sennheiser HD 560S', 'Sennheiser HD 800 S', 'HIFIMAN Sundara',
    'HIFIMAN HE400se', 'HIFIMAN Edition XS', 'Beyerdynamic DT 770 Pro (80 Ohm)', 'Beyerdynamic DT 990 Pro', 'AKG K371', 'AKG K702',
    'Audio-Technica ATH-M50x', 'Sony WH-1000XM4', 'Apple AirPods Max', 'Focal Clear', 'Audeze LCD-X']
  const unknown = models.filter(model => !catalog.has(model))
  if (unknown.length) throw new Error(`Not in the catalog: ${unknown.join(', ')}`)
  // Each part of a name says what its curve does: bass, low mids, presence and treble in dB.
  const lows: [string, number, number][] = [['Warm', 3, 1], ['Bass boost', 7, 0], ['Sub bass only', 5, -1], ['Lean', -2, -1], ['Less boxy', 0, -4], ['Fuller', 2, 2.5], ['', 1, 0]]
  const highs: [string, number, number][] = [['soft treble', -1, -4], ['more air', 0, 4], ['clear vocals', 3, 0], ['less sibilance', 0, -3], ['calm upper mids', -3.5, -1], ['', 0.5, 1]]
  const own: [string, number, number, number, number][] = [['Late night', -1, 0, -2, -3], ['Techno', 6, -1, 0, 2], ['Old records', 3, 1, 1, -5],
    ['Podcasts', -4, 0, 3, -1], ['Daily', 2, 0, -1, -1], ['Orchestra', 1, 0.5, -1, 2], ['Metal', 3, -3, 2, 0], ['Movies', 5, 0, 2, -1], ['Jazz trio', 2, 1.5, 0.5, 1]]
  const people = ['', 'Mira', '', 'jk', 'Tobi', '', 'lowpass', 'Ana', '', 'Henrik', 'nullsweep', '', 'P. Okafor', 'yuki']
  // The same numbers every time.
  let state = 7
  const random = () => (state = Math.imul(state, 48271) % 0x7fffffff, (state & 0x7fffffff) / 0x7fffffff)
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)]

  const insert = db.query(`INSERT INTO shared_eqs (id, owner, model, name, name_key, author, published, data, graph, measured)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const addWord = db.query('INSERT INTO shared_words VALUES (?, ?)')
  const listen = db.query('INSERT INTO shared_listeners (eq_id, browser, liked) VALUES (?, ?, ?)')
  db.transaction(() => {
    for (const table of ['shared_listeners', 'shared_reports', 'shared_words']) db.exec(`DELETE FROM ${table} WHERE eq_id IN (SELECT id FROM shared_eqs WHERE owner LIKE 'sample-%')`)
    db.exec("DELETE FROM shared_eqs WHERE owner LIKE 'sample-%'")
    models.forEach((model, m) => {
      const used = new Set<string>()
      for (let n = 0; n < (m ? 5 + m % 6 : 34);) {
        const [low, bass, mids] = pick(lows), [high, presence, treble] = pick(highs)
        const [name, ...gains] = random() < 0.25 ? pick(own)
          : [low && high ? `${low}, ${high}` : low || high && high[0].toUpperCase() + high.slice(1), bass, mids, presence, treble] as const
        const key = nameKey(name)
        if (!key || used.has(key) || db.query('SELECT 1 FROM shared_eqs WHERE model = ? AND name_key = ?').get(model, key)) continue
        used.add(key)
        const [b, l, p, t] = gains.map(gain => gain * (0.7 + 0.7 * random())), corner = 90 + 90 * random(), dip = 5500 + 3500 * random()
        const curve = flat().map((_, i) => {
          const f = hz(i), bump = (center: number, width: number) => Math.exp(-((Math.log2(f / center) / width) ** 2))
          return b / (1 + (f / corner) ** 2) + l * bump(300, 1.1) + p * bump(3000, 0.8) + t / (1 + (7000 / f) ** 2) - 2 * bump(dip, 0.25)
        })
        const eq: SharedEQ = { model, start: 'none', base: null, preference: pack(curve),
          manual: random() < 0.3 ? [{ type: 'PK', freq: Math.round(1500 + 6000 * random()), gain: -1.5 - Math.round(4 * random()) / 2, q: 2 }] : [] }
        const place = String(m * 100 + n++).padStart(12, '0'), id = Array.from({ length: 8 }, () => pick([...idLetters])).join('')
        insert.run(id, `sample-${place}`, model, name, key, pick(people), Date.now() - Math.floor(random() ** 2 * 200 * 86400000), JSON.stringify(eq), JSON.stringify(graphOf(eq)), Number(measured(model)))
        for (const start of nameStarts(name)) addWord.run(id, start)
        // A few are well known, many have barely been heard.
        const listeners = Math.floor(random() ** 3 * 160), liking = 0.1 + 0.5 * random()
        for (let i = 0; i < listeners; i++) listen.run(id, `listener-${i}`, random() < liking ? 1 : 0)
      }
    })
  })()
}

const csp = /Content-Security-Policy: (.+)/.exec(await Bun.file('public/_headers').text())![1]
async function file(request: Request) {
  const { pathname } = new URL(request.url)
  if (pathname !== '/' && !/^\/[\w-]+(?:\.[\w-]+)+$/.test(pathname)) return new Response(null, { status: 404 })
  const file = Bun.file(pathname === '/' ? '.wrangler/dev-cloud/index.html' : `.wrangler/dev-cloud${pathname}`)
  return await file.exists() ? new Response(file, { headers: { 'Cache-Control': 'no-cache', 'Content-Security-Policy': csp } })
    : new Response(null, { status: 404 })
}
const server = Bun.serve({
  hostname: Bun.env.HOST || 'localhost', port: Number(Bun.env.PORT || 8791),
  // As in production, the Worker gets /api/ and whatever isn't a file.
  async fetch(request) {
    const response = new URL(request.url).pathname.startsWith('/api/') ? null : await file(request)
    return response?.ok ? response : worker.fetch(request, env)
  },
})
console.log(`Hosted build: ${server.url}`)
