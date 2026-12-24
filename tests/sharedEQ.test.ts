import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { flat, hz, type Curve } from '../src/grid'
import { cleanName, decodeSharedEQ, graphPoints, nameKey, pack, safeCurve, sharedCurve, summarize, unpack,
  type SharedDetail, type SharedEQ, type SharedList } from '../src/sharedEQ'
import worker from '../worker'
import { allowedName } from '../worker/names'

const read = (path: string) => Bun.file(new URL(`../${path}`, import.meta.url)).text()
const schema = (await Promise.all(['0001_research', '0002_activity', '0003_starting_eq', '0004_telemetry', '0005_shared_eqs']
  .map(name => read(`migrations/${name}.sql`)))).join('\n')
const models = (await read('public/autoeq.txt')).trim().split(/\r?\n/)
const site = 'https://test.invalid'

const curve = (db: (f: number) => number): Curve => flat().map((_, i) => db(hz(i)))
const eq = (bass = 4, model = models[0]): SharedEQ => ({
  model, start: 'none', base: null, preference: pack(curve(f => f < 150 ? bass : 0)),
  manual: [{ type: 'PK', freq: 3000, gain: -2, q: 1 }],
})

function setup() {
  const db = new Database(':memory:')
  db.exec(schema)
  type Statement = { run(): Promise<unknown> }
  const allow = { async limit() { return { success: true } } }
  const env = {
    DB: {
      prepare: (sql: string) => ({ bind: (...args: (number | string | null)[]) => ({
        async run() { return db.query(sql).run(...args) },
        async first<T>() { return db.query(sql).get(...args) as T | null },
        async all<T>() { return { results: db.query(sql).all(...args) as T[] } },
      }) }),
      // D1 runs a batch as one transaction.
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
  function browser() {
    let cookie = ''
    async function call(method: string, path: string, value?: unknown, origin = site) {
      const headers: Record<string, string> = method === 'GET' ? {} : { origin }
      if (cookie) headers.cookie = cookie
      const body = value === undefined ? undefined : JSON.stringify(value)
      if (body) Object.assign(headers, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) })
      const response = await worker.fetch(new Request(`${site}/api/eqs${path}`, { method, headers, body }), env)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const set = response.headers.get('set-cookie')
      if (set) cookie = set.split(';')[0]
      return { status: response.status, set, json: response.headers.get('content-type')?.includes('json') ? await response.json() : null }
    }
    return {
      call,
      publish: async (name: string, value = eq(), by = '') => {
        const { status, json } = await call('POST', '', { name, by, eq: value })
        expect(status).toBe(200)
        return json as SharedDetail
      },
      list: async (model = '') => (await call('GET', `?model=${encodeURIComponent(model)}`)).json as SharedList,
      like: async (id: string, liked = true) => {
        await call('POST', `/${id}/heard`)
        return (await call('POST', `/${id}/like`, { liked })).json
      },
    }
  }
  return { db, browser }
}

test('the format round-trips, summarizes the full EQ and rejects anything malformed', () => {
  const shape = curve(f => 5 * Math.sin(Math.log2(f)))
  expect(Math.max(...unpack(pack(shape)).map((v, i) => Math.abs(v - shape[i])))).toBeLessThan(0.05)
  expect(decodeSharedEQ(JSON.parse(JSON.stringify(eq())))).toEqual(eq())
  const { graph, bands } = summarize(eq())
  expect(graph).toHaveLength(graphPoints)
  expect(graph[0]).toBe(40)
  expect(bands[0]).toBeGreaterThan(bands[1])

  for (const change of [{ model: '' }, { start: 'Other' }, { base: [] }, { start: 'Diamond' }, { preference: [1, 2] },
    { preference: eq().preference.map(v => v + 0.5) }, { manual: [null] }, { manual: [{ type: 'PK', freq: 1000, gain: 40, q: 1 }] }]) {
    expect(decodeSharedEQ({ ...eq(), ...change })).toBeNull()
  }
})

test('curves that could hurt, or do nothing, are unsafe; overall gain does not matter', () => {
  const safe = (db: (f: number) => number) => safeCurve(curve(db))
  expect(safeCurve(sharedCurve(eq()))).toBe(true)
  expect(safe(f => f < 100 ? 26 : 10)).toBe(true)
  expect(safe(f => f < 100 ? 20 : 0)).toBe(false)
  expect(safe(f => f > 2500 && f < 4000 ? 14 : 0)).toBe(false)
  expect(safe(f => f > 10000 ? NaN : 1)).toBe(false)
  expect(safe(() => 6)).toBe(false)
})

test('names are cleaned, and compared without case, spacing or punctuation', () => {
  expect(cleanName('  Warm\u200b   bass ', 40)).toBe('Warm bass')
  expect(cleanName('x'.repeat(41), 40)).toBeNull()
  expect(cleanName('see spam.com', 40)).toBeNull()
  expect(nameKey('Warm-Bass!')).toBe(nameKey('warm bass'))
  expect(nameKey('!!!')).toBe('')
})

test('the name filter blocks slurs and profanity but not ordinary audio names', () => {
  const rejected = ['fuck', 'FUCK this', 'f u c k', 'f.u.c.k', 'fu ck', 'f*ck', 'sh1t', 'n i g g e r', 'ni gger', 'n1gger',
    'faggot', 'Nazi sound', 'n-a-z-i', 'Hitler', 'h1tler', 'heil', 'sieg heil', '1488', '14/88', 'KKK', 'cunt', 'porn']
  const accepted = ['', 'Bass boost', 'Assassin', 'Scunthorpe', 'Analog warmth', 'Cocktail lounge', 'Classic rock',
    'Smooth treble', 'Titanium', 'Grape', 'Bass hit', 'A bit chill', 'The illusion', 'Boosting gain', 'Open is better',
    'Jazz scat', 'A55 but warmer', 'Sennheiser house sound', 'V-shaped + 3 dB', 'Less sibilance', 'Harman 2018', 'Für Klassik', '低音']
  expect(rejected.filter(allowedName)).toEqual([])
  expect(accepted.filter(name => !allowedName(name))).toEqual([])
})

test('publishing replaces the EQ for that model, and only a new curve clears its likes', async () => {
  const { browser, db } = setup(), author = browser(), fan = browser()
  const first = await author.publish('Warm', eq(), 'Sam')
  expect(first).toMatchObject({ name: 'Warm', by: 'Sam', model: models[0], likes: 0, liked: false, mine: true, eq: eq() })
  expect(first.day).toBe(new Date().toISOString().slice(0, 10))
  expect(await fan.like(first.id)).toEqual({ likes: 1 })

  expect(await author.publish('Warmer')).toMatchObject({ id: first.id, name: 'Warmer', by: '', likes: 1 })
  expect((await fan.call('GET', `/${first.id}`)).json).toMatchObject({ liked: true, mine: false })
  expect(await author.publish('Warmer', eq(6))).toMatchObject({ id: first.id, likes: 0, eq: eq(6) })
  expect((await fan.call('POST', `/${first.id}/like`, { liked: true })).status).toBe(403)

  expect((await author.publish('Warmer', eq(4, models[1]))).id).not.toBe(first.id)
  expect(db.query('SELECT count(*) AS n FROM shared_eqs').get()).toEqual({ n: 2 })
})

test('a name can be used once per model, and a refused publish changes nothing', async () => {
  const { browser } = setup(), a = browser(), b = browser(), fan = browser()
  await a.publish('Warm')
  const own = await b.publish('Bright')
  await fan.like(own.id)
  expect(await b.call('POST', '', { name: 'W A R M!', by: '', eq: eq(6) })).toMatchObject({ status: 409, json: { error: 'taken' } })
  expect((await b.call('GET', `/${own.id}`)).json).toMatchObject({ name: 'Bright', likes: 1, eq: eq() })
  await b.publish('Warm', eq(4, models[1]))
})

test('invalid publishes are refused with the reason', async () => {
  const { browser } = setup(), { call } = browser()
  const request = { name: 'Warm', by: '', eq: eq() }
  for (const [change, error] of [
    [{ name: '...' }, 'name'], [{ name: 'fuck' }, 'name'], [{ by: 'Hitler' }, 'by'], [{ by: 'x'.repeat(25) }, 'by'],
    [{ eq: eq(30) }, 'curve'], [{ eq: eq(4, 'Not a headphone') }, 'curve'], [{ eq: null }, 'curve'],
  ] as const) expect(await call('POST', '', { ...request, ...change })).toEqual({ status: 422, set: null, json: { error } })
  expect((await call('POST', '', null)).status).toBe(400)
  expect((await call('POST', '', { ...request, extra: 'x'.repeat(33000) })).status).toBe(413)
  expect((await call('POST', '', request, 'https://other.invalid')).status).toBe(403)
  expect((await call('PUT', '', request)).status).toBe(405)
  expect((await call('GET', '/nope')).status).toBe(404)
})

test('a like needs a listen first, counts once and is never your own', async () => {
  const { browser, db } = setup(), author = browser(), fan = browser()
  const { id } = await author.publish('Warm')
  expect((await fan.call('POST', `/${id}/like`, { liked: true })).status).toBe(403)
  expect(await fan.like(id)).toEqual({ likes: 1 })
  expect(await fan.like(id)).toEqual({ likes: 1 })
  expect((await fan.call('POST', `/${id}/like`, { liked: 1 })).status).toBe(400)
  expect(await fan.like(id, false)).toEqual({ likes: 0 })

  expect((await author.call('POST', `/${id}/heard`)).status).toBe(204)
  expect((await author.call('POST', `/${id}/like`, { liked: true })).status).toBe(403)
  expect(db.query('SELECT count(*) AS n FROM shared_listeners').get()).toEqual({ n: 1 })
})

test('three different browsers hide an EQ from everyone but its owner, for good', async () => {
  const { browser } = setup(), author = browser(), reporters = [browser(), browser(), browser()]
  const { id } = await author.publish('Warm')
  for (let i = 0; i < 3; i++) await reporters[0].call('POST', `/${id}/report`)
  await author.call('POST', `/${id}/report`)
  await reporters[1].call('POST', `/${id}/report`)
  expect((await reporters[0].list()).total).toBe(1)
  expect((await reporters[2].call('POST', `/${id}/report`)).status).toBe(204)
  for (let round = 0; round < 2; round++) {
    expect(await reporters[0].list()).toEqual({ total: 0, eqs: [] })
    expect((await reporters[0].call('GET', `/${id}`)).status).toBe(404)
    expect((await reporters[0].call('POST', `/${id}/heard`)).status).toBe(404)
    expect((await author.call('GET', `/${id}`)).status).toBe(200)
    expect((await author.publish('Warm again', eq(6))).id).toBe(id)
  }
})

test('only the owner can delete, from the same site', async () => {
  const { browser, db } = setup(), author = browser(), other = browser()
  const { id } = await author.publish('Warm')
  await other.like(id)
  expect((await other.call('DELETE', `/${id}`)).status).toBe(403)
  expect((await author.call('DELETE', `/${id}`, undefined, 'https://other.invalid')).status).toBe(403)
  expect((await author.call('DELETE', `/${id}`)).status).toBe(204)
  expect((await author.call('GET', `/${id}`)).status).toBe(404)
  expect(db.query('SELECT count(*) AS n FROM shared_listeners').get()).toEqual({ n: 0 })
})

test('the list puts the model first, then ranks, and always includes your own', async () => {
  const { browser, db } = setup(), author = browser(), fan = browser(), other = browser()
  const plain = await author.publish('Plain', eq(4, models[1]))
  const liked = await fan.publish('Liked', eq(4, models[1]))
  const skipped = await other.publish('Skipped', eq(4, models[1]))
  const mine = await other.publish('Match', eq(4, models[2]))
  await author.like(liked.id)
  await author.call('POST', `/${skipped.id}/heard`)
  const { total, eqs } = await author.list(models[2])
  expect(total).toBe(4)
  expect(eqs.map(e => e.id)).toEqual([mine.id, liked.id, plain.id, skipped.id])
  expect(eqs.map(e => e.mine)).toEqual([false, false, true, false])
  expect(eqs[1]).toMatchObject({ likes: 1, liked: true })
  expect(eqs[0]).not.toHaveProperty('eq')

  const row = db.query('SELECT * FROM shared_eqs WHERE id = ?').get(plain.id) as Record<string, string>
  const insert = db.query(`INSERT INTO shared_eqs (id, owner, model, name, name_key, author, published, data, graph, bands)
    VALUES (?, ?, ?, 'x', ?, '', ?, '{}', ?, ?)`)
  for (let i = 0; i < 120; i++) insert.run(`id${i}`, `owner${i}`, models[2], `x${i}`, Date.now() + 1000, row.graph, row.bands)
  const full = await author.list(models[2])
  expect(full.total).toBe(124)
  expect(full.eqs).toHaveLength(101)
  expect(full.eqs.at(-1)).toMatchObject({ id: plain.id, mine: true })
})

test('only a write sets the cookie, once, and only its hash is stored', async () => {
  const { browser, db } = setup(), author = browser(), fan = browser()
  const { id } = await author.publish('Warm')
  expect((await fan.call('GET', '')).set).toBeNull()
  expect((await fan.call('GET', `/${id}`)).set).toBeNull()
  const { set } = await fan.call('POST', `/${id}/heard`)
  expect(set).toMatch(/^eq_browser=[0-9a-f]{32}; Path=\/api; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict$/)
  expect((await fan.call('POST', `/${id}/heard`)).set).toBeNull()
  const { browser: stored } = db.query('SELECT browser FROM shared_listeners').get() as { browser: string }
  expect(stored).toBe(new Bun.CryptoHasher('sha256').update(set!.slice(11, 43)).digest('hex'))
})
