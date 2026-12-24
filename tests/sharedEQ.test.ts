import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { flat, hz, type Curve } from '../src/grid'
import { cleanName, decodeSharedEQ, graphPoints, nameKey, pack, safeCurve, sharedCurve, graphOf, unpack,
  type OtherEQs, type SharedDetail, type SharedEQ, type SharedList } from '../src/sharedEQ'
import { linkedEQ } from '../src/eqLink'
import worker from '../worker'
import { network } from '../worker/browser'
import { rank } from '../worker/eqs'
import { allowedName } from '../worker/names'
import { pageHeaders } from '../worker/page'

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

function setup({ limit = Infinity, secret = undefined as string | undefined } = {}) {
  const db = new Database(':memory:')
  db.exec(schema)
  type Statement = { all(): Promise<{ results: never[] }> }
  const allow = { async limit() { return { success: true } } }
  const queries: { sql: string; args: (number | string | null)[] }[] = [], used = new Map<string, number>()
  const env = {
    DB: {
      prepare: (sql: string) => ({ bind: (...args: (number | string | null)[]) => (queries.push({ sql, args }), {
        async run() { return db.query(sql).run(...args) },
        async first<T>() { return db.query(sql).get(...args) as T | null },
        async all<T>() { return { results: db.query(sql).all(...args) as T[] } },
      }) }),
      // D1 runs a batch as one transaction.
      async batch(statements: Statement[]) {
        const results = []
        db.exec('BEGIN')
        try {
          for (const statement of statements) results.push(await statement.all())
          db.exec('COMMIT')
          return results
        } catch (error) { db.exec('ROLLBACK'); throw error }
      },
    },
    VISITS: allow,
    SUBMISSIONS: { async limit({ key }: { key: string }) {
      used.set(key, (used.get(key) ?? 0) + 1)
      return { success: used.get(key)! <= limit }
    } },
    ASSETS: { fetch: async () => new Response(await read('index.html'), { headers: { ETag: 'x', 'Content-Type': 'text/html' } }) },
    TURNSTILE_SECRET: secret,
  }
  function browser(cookie = '') {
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
      others: async (model: string, q = '') => ((await call('GET', `?${new URLSearchParams({ not: model, q })}`)).json as OtherEQs).eqs,
      like: async (id: string, liked = true) => {
        await call('POST', `/${id}/heard`)
        return (await call('POST', `/${id}/like`, { liked })).json
      },
    }
  }
  const page = (path: string) => worker.fetch(new Request(site + path), env)
  return { db, browser, page, queries }
}

test('the format round-trips, summarizes the full EQ and rejects anything malformed', () => {
  const shape = curve(f => 5 * Math.sin(Math.log2(f)))
  expect(Math.max(...unpack(pack(shape)).map((v, i) => Math.abs(v - shape[i])))).toBeLessThan(0.0006)
  expect(decodeSharedEQ(JSON.parse(JSON.stringify(eq())))).toEqual(eq())
  const graph = graphOf(eq())
  expect(graph).toHaveLength(graphPoints)
  expect(graph[0]).toBe(40)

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
  const own = await b.publish('Bright', eq(3))
  await fan.like(own.id)
  expect(await b.call('POST', '', { name: 'W A R M!', by: '', eq: eq(6) })).toMatchObject({ status: 409, json: { error: 'taken' } })
  expect((await b.call('GET', `/${own.id}`)).json).toMatchObject({ name: 'Bright', likes: 1, eq: eq(3) })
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

  expect(await author.call('POST', `/${id}/heard`)).toMatchObject({ status: 200, json: { tries: 1 } })
  expect((await author.call('POST', `/${id}/like`, { liked: true })).status).toBe(403)
  expect(db.query('SELECT count(*) AS n FROM shared_listeners').get()).toEqual({ n: 1 })
})

test('three different listeners hide an EQ from everyone but its owner, for good', async () => {
  const { browser } = setup(), author = browser(), reporters = [browser(), browser(), browser()]
  const { id } = await author.publish('Warm')
  expect((await reporters[0].call('POST', `/${id}/report`)).status).toBe(403)
  for (const reporter of reporters) await reporter.call('POST', `/${id}/heard`)
  for (let i = 0; i < 3; i++) await reporters[0].call('POST', `/${id}/report`)
  await author.call('POST', `/${id}/report`)
  await reporters[1].call('POST', `/${id}/report`)
  expect((await reporters[0].list()).total).toBe(1)
  expect((await reporters[2].call('POST', `/${id}/report`)).status).toBe(204)
  for (let round = 0; round < 2; round++) {
    expect(await reporters[0].list()).toEqual({ total: 0, others: 0, eqs: [] })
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

const counts = (id: string, likes: number, heard: number, published = 0) => ({ id, likes, heard, published })

test('ranks by likes per listener, then age, with few-listener EQs in every 4th place', () => {
  const known = Array.from({ length: 30 }, (_, i) => counts(`known${i}`, 40 - i, 60))
  const unheard = Array.from({ length: 12 }, (_, i) => counts(`new${i}`, 0, i % 10, i))
  const eqs = [...unheard, ...known], day = '2026-01-01', ranked = rank(eqs, day)
  expect(new Set(ranked)).toEqual(new Set(eqs))
  expect(ranked).toHaveLength(eqs.length)
  ranked.slice(0, 40).forEach((eq, i) => expect(eq.heard < 10).toBe(i % 4 === 3))
  expect(ranked.filter(eq => eq.heard >= 10)).toEqual(known)

  expect(rank(eqs.toReversed(), day)).toEqual(ranked)
  expect(rank(eqs, '2026-01-02')).not.toEqual(ranked)
  // One like from one listener doesn't beat many, and newer wins a tie.
  expect(rank([counts('lucky', 1, 1), counts('old', 0, 20, 1), counts('newer', 0, 20, 2), counts('loved', 30, 50)], day).map(eq => eq.id))
    .toEqual(['loved', 'lucky', 'newer', 'old'])
  expect(rank([], day)).toEqual([])
})

test('the list has the model’s EQs and always your own', async () => {
  const { browser, db } = setup(), author = browser(), fan = browser(), other = browser()
  const plain = await author.publish('Plain', eq(4, models[1]))
  const liked = await fan.publish('Liked', eq(5, models[1]))
  const skipped = await other.publish('Skipped', eq(6, models[1]))
  const elsewhere = await author.publish('Elsewhere', eq(4, models[2]))
  await author.like(liked.id)
  await author.call('POST', `/${skipped.id}/heard`)
  const { total, others, eqs } = await author.list(models[1])
  expect({ total, others }).toEqual({ total: 4, others: 1 })
  expect(eqs[0]).toMatchObject({ id: liked.id, likes: 1, liked: true, mine: false })
  expect(eqs.map(e => e.id).toSorted()).toEqual([plain.id, liked.id, skipped.id, elsewhere.id].toSorted())
  expect(eqs.at(-1)).toMatchObject({ id: elsewhere.id, mine: true })
  expect((await fan.list(models[1])).eqs).toHaveLength(3)
  expect(new Map(eqs.map(e => [e.id, e.tries]))).toEqual(new Map([[plain.id, 0], [liked.id, 1], [skipped.id, 1], [elsewhere.id, 0]]))
  for (const e of eqs) {
    expect(e).not.toHaveProperty('eq')
  }

  const row = db.query('SELECT * FROM shared_eqs WHERE id = ?').get(plain.id) as Record<string, string>
  const insert = db.query(`INSERT INTO shared_eqs (id, owner, model, name, name_key, author, published, data, graph)
    VALUES (?, ?, ?, 'x', ?, '', ?, '{}', ?)`)
  for (let i = 0; i < 220; i++) insert.run(`id${i}`, `owner${i}`, models[2], `x${i}`, Date.now() + 1000, row.graph)
  const listen = db.query('INSERT INTO shared_listeners (eq_id, browser) VALUES (?, ?)')
  for (let i = 0; i < 10; i++) listen.run(elsewhere.id, `listener${i}`)
  const full = await author.list(models[2])
  expect(full.total).toBe(224)
  expect(full.eqs).toHaveLength(202)
  expect(full.eqs.filter(e => e.mine).map(e => e.id)).toEqual([elsewhere.id, plain.id])
  expect((await fan.others(models[1]))).toHaveLength(200)
})

test('finds EQs for other headphones by model or name', async () => {
  const { browser, db } = setup(), a = browser(), b = browser()
  const first = await a.publish('100% Bass_line', eq(4, 'Sennheiser HD 600'))
  const second = await b.publish('Soft', eq(4, 'AKG K371'))
  await b.publish('Mine', eq(4, models[0]))
  const ids = async (q?: string) => (await a.others(models[0], q)).map(e => e.id).toSorted()
  expect(await ids()).toEqual([first.id, second.id].toSorted())
  for (const q of ['hd 600', 'HD600', 'sennheiser', 'bass', '100%', 'bass_']) expect(await ids(q)).toEqual([first.id])
  for (const q of ['k3_1', 'b%s', 'mine', 'x'.repeat(300)]) expect(await ids(q)).toEqual([])
  expect((await a.others('AKG K371', ' soft ')).length).toBe(0)
  db.query('UPDATE shared_eqs SET hidden = 1 WHERE id = ?').run(second.id)
  expect(await ids()).toEqual([first.id])
  expect((await a.list(models[0])).others).toBe(1)
})

test('every write renews the cookie, and only its hash is stored', async () => {
  const { browser, db } = setup(), author = browser(), fan = browser()
  const { id } = await author.publish('Warm')
  expect((await fan.call('GET', '')).set).toBeNull()
  expect((await fan.call('GET', `/${id}`)).set).toBeNull()
  const { set } = await fan.call('POST', `/${id}/heard`)
  expect(set).toMatch(/^eq_browser=[0-9a-f]{32}\.[0-9a-f]{64}; Path=\/api; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict$/)
  expect((await fan.call('POST', `/${id}/heard`)).set).toBe(set)
  const { browser: stored } = db.query('SELECT browser FROM shared_listeners').get() as { browser: string }
  expect(stored).toBe(new Bun.CryptoHasher('sha256').update(set!.slice(11, 43)).digest('hex'))
})

type Stats = { heard: number; likes: number; hidden: number }
const stats = (db: Database, id: string) => db.query('SELECT heard, likes, hidden FROM shared_eqs WHERE id = ?').get(id) as Stats
// What the counters should say, counted from scratch.
function expectCounts(db: Database) {
  expect(db.query(`SELECT id FROM shared_eqs e WHERE heard <> (SELECT count(*) FROM shared_listeners WHERE eq_id = e.id)
    OR likes <> (SELECT coalesce(sum(liked), 0) FROM shared_listeners WHERE eq_id = e.id)`).all()).toEqual([])
  const visible = db.query('SELECT model, count(*) AS eqs FROM shared_eqs WHERE hidden <> 1 GROUP BY model ORDER BY model').all() as { eqs: number }[]
  expect(db.query("SELECT model, eqs FROM shared_counts WHERE model <> '' AND eqs <> 0 ORDER BY model").all()).toEqual(visible)
  expect(db.query("SELECT eqs FROM shared_counts WHERE model = ''").get()).toEqual({ eqs: visible.reduce((sum, { eqs }) => sum + eqs, 0) })
}

test('the stored counts stay right through every change', async () => {
  const { browser, db } = setup(), author = browser(), fans = [browser(), browser(), browser()]
  const { id } = await author.publish('Warm'), other = await author.publish('Warm', eq(4, models[1]))
  for (const fan of fans) await fan.like(id)
  await fans[0].like(id)
  await fans[1].like(id, false)
  await fans[1].like(id, false)
  await fans[2].like(other.id)
  expect(stats(db, id)).toMatchObject({ heard: 3, likes: 2 })
  expectCounts(db)

  const { published } = db.query('SELECT published FROM shared_eqs WHERE id = ?').get(id) as { published: number }
  db.query('UPDATE shared_eqs SET published = published - 1000').run()
  await author.publish('Renamed')
  expect(stats(db, id)).toMatchObject({ heard: 3, likes: 2 })
  expect(db.query('SELECT published FROM shared_eqs WHERE id = ?').get(id)).toEqual({ published: published - 1000 })
  await author.publish('Renamed', eq(6))
  expect(stats(db, id)).toMatchObject({ heard: 0, likes: 0 })
  expect(db.query('SELECT published > ? AS newer FROM shared_eqs WHERE id = ?').get(published - 1000, id)).toEqual({ newer: 1 })
  expectCounts(db)

  for (const fan of fans) { await fan.like(id); await fan.call('POST', `/${id}/report`) }
  expect(stats(db, id).hidden).toBe(1)
  expectCounts(db)
  await author.call('DELETE', `/${id}`)
  await author.call('DELETE', `/${other.id}`)
  expectCounts(db)
})

test('lists use an index and never sort or scan all EQs, except to search', async () => {
  const { browser, db, queries } = setup(), author = browser()
  await author.publish('Warm')
  queries.length = 0
  await author.list(models[0])
  await author.others(models[1])
  expect(queries.length).toBeGreaterThan(8)
  for (const { sql, args } of queries) {
    const plan = db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]
    for (const { detail } of plan) expect(detail).not.toMatch(/SCAN (?!e USING (COVERING )?INDEX|sent)|TEMP B-TREE/)
  }
})

test('a popular EQ needs more reports, an approved one can’t be hidden, and a hidden one gives up its name', async () => {
  const { browser, db } = setup(), author = browser(), other = browser(), reporters = Array.from({ length: 6 }, () => browser())
  const { id } = await author.publish('Warm')
  const listen = db.query('INSERT INTO shared_listeners (eq_id, browser) VALUES (?, ?)')
  for (let i = 0; i < 90; i++) listen.run(id, `listener${i}`)
  const report = async (count: number) => {
    for (const reporter of reporters.slice(0, count)) {
      await reporter.call('POST', `/${id}/heard`)
      expect((await reporter.call('POST', `/${id}/report`)).status).toBe(204)
    }
  }
  await report(4) // 5% of 94 listeners is 4.7.
  expect(stats(db, id).hidden).toBe(0)
  await report(5)
  expect(stats(db, id).hidden).toBe(1)
  await other.publish('Warm', eq(5))
  expect(await author.publish('Warm')).toMatchObject({ id, name: 'Warm' })

  db.query('UPDATE shared_eqs SET hidden = 2 WHERE id = ?').run(id)
  expectCounts(db)
  await report(6)
  expect(stats(db, id).hidden).toBe(2)
  expect((await other.call('GET', `/${id}`)).status).toBe(200)
  await author.publish('Warm again')
  expect(stats(db, id).hidden).toBe(0)
  await report(1)
  expect(stats(db, id).hidden).toBe(0)
})

test('made-up cookies count as none, and new browsers are limited', async () => {
  const { browser, db } = setup({ limit: 2 }), author = browser()
  const { id } = await author.publish('Warm') // Publishing and being new are counted apart.
  const [, real] = /eq_browser=([^;]+)/.exec((await browser().call('POST', `/${id}/heard`)).set!)!
  const forged = [`${'1'.repeat(32)}`, `${'1'.repeat(32)}.${'2'.repeat(64)}`, `${'1'.repeat(32)}${real.slice(32)}`]
  for (const value of forged) {
    const fake = browser(`eq_browser=${value}`)
    expect(await fake.call('POST', `/${id}/heard`)).toMatchObject({ status: 429, set: null })
    expect((await fake.call('POST', `/${id}/report`)).status).toBe(403)
    expect((await fake.call('DELETE', `/${id}`)).status).toBe(403)
  }
  expect(await browser(`eq_browser=${real}`).call('POST', `/${id}/heard`)).toMatchObject({ status: 200, json: { tries: 1 } })
  expect(stats(db, id).heard).toBe(1)
})

test('counts an IPv6 household as one address', () => {
  expect(network('203.0.113.7')).toBe('203.0.113.7')
  expect(network('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2')
  expect(network('2001:db8::6')).toBe('2001:db8:0:0')
  expect(network('::1')).toBe('0:0:0:0')
})

test('refuses a boost hidden by the starting EQ, and copies of someone else’s EQ', async () => {
  const { browser } = setup(), a = browser(), b = browser()
  const bump = (db: number) => pack(curve(f => f > 2500 && f < 4500 ? db : 0))
  const hiding = { ...eq(), start: 'Diamond' as const, base: bump(-40), preference: bump(44), manual: [] }
  expect(safeCurve(sharedCurve(hiding))).toBe(true)
  expect(await a.call('POST', '', { name: 'Warm', by: '', eq: hiding })).toMatchObject({ status: 422, json: { error: 'curve' } })
  await a.publish('Barely', { ...hiding, base: bump(-4), preference: bump(0.3) })

  await a.publish('Mine')
  expect(await b.call('POST', '', { name: 'Copy', by: '', eq: eq() })).toMatchObject({ status: 409, json: { error: 'copy' } })
  await a.publish('Still mine')
  await b.publish('Other headphones', eq(4, models[1]))
})

test('a link serves the app with a preview, and a removed EQ is a 404', async () => {
  const { browser, db, page } = setup(), author = browser()
  const { id } = await author.publish('A "B" <i>& C'), found = await page(`/eq/anything-${id}`), html = await found.text()
  expect(found.status).toBe(200)
  expect(html).toContain(`<title>A "B" &lt;i&gt;&amp; C · ${models[0]}</title>`)
  expect(html).toContain(`property="og:title" content="A &quot;B&quot; <i>&amp; C · ${models[0]}"`)
  expect(html.split(`content="An EQ for the ${models[0]}. Try it with your own music."`)).toHaveLength(3)
  expect(html).toContain(`rel="canonical" href="${site}/eq/a-b-i-c-${id}"`)
  expect(html).toContain('<meta name="robots" content="noindex" />')
  expect(found.headers.has('etag')).toBe(false)
  const file = await read('public/_headers')
  for (const [name, value] of Object.entries(pageHeaders)) {
    expect(file).toContain(`${name}: ${value}`)
    expect(found.headers.get(name)).toBe(value)
  }

  db.query('UPDATE shared_eqs SET hidden = 1').run()
  for (const path of [`/eq/${id}`, '/eq/bcdfghjk', '/eq/nope']) {
    const missing = await page(path), text = await missing.text()
    expect(missing.status).toBe(404)
    expect(text).toContain('<title>Unveil EQ · Tune')
    expect(text).not.toContain('B&quot;')
  }
  db.exec('DROP TABLE shared_eqs')
  expect((await page(`/eq/${id}`)).status).toBe(200)
  expect(linkedEQ(`/eq/anything-${id}`)).toBe(id)
})

test('publishing needs a Turnstile token once a key is set', async () => {
  const { fetch } = globalThis, { browser } = setup({ secret: 'key' }), { call } = browser(), sent: string[] = []
  globalThis.fetch = (async (_url: string, { body }: { body: URLSearchParams }) => {
    sent.push(String(body))
    return Response.json({ success: body.get('response') === 'good' })
  }) as unknown as typeof fetch
  try {
    const request = { name: 'Warm', by: '', eq: eq() }
    expect(await call('POST', '', request)).toMatchObject({ status: 422, json: { error: 'turnstile' } })
    expect((await call('POST', '', { ...request, turnstile: 'bad' })).status).toBe(422)
    expect((await call('POST', '', { ...request, turnstile: 'good' })).status).toBe(200)
    expect(sent).toEqual(['secret=key&response=bad', 'secret=key&response=good'])
  } finally { globalThis.fetch = fetch }
})
