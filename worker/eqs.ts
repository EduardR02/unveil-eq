import { byLimit, cleanName, decodeSharedEQ, nameKey, nameLimit, safeCurve, sharedCurve, summarize,
  type PublishError, type SharedDetail, type SharedList, type SharedSummary } from '../src/sharedEQ'
import { allowedName } from './names'
// @ts-expect-error Bun and Wrangler both import .txt files as strings.
import catalog from '../public/autoeq.txt'

export type Statement = {
  run(): Promise<unknown>
  first<T>(): Promise<T | null>
  all<T>(): Promise<{ results: T[] }>
}
export type Database = {
  prepare(sql: string): { bind(...values: (string | number | null)[]): Statement }
  batch(statements: Statement[]): Promise<unknown>
}
type Row = {
  id: string; owner: string; name: string; author: string; model: string; day: string
  graph: string; bands: string; likes: number; liked: number
}

// The model is shown to others too, so it can't be free text.
const models = new Set((catalog as string).trim().split(/\r?\n/))
const listLimit = 100, reportLimit = 3
const cookie = /(?:^|;\s*)eq_browser=([0-9a-f]{32})(?:;|$)/
const route = /^\/api\/eqs(?:\/([0-9a-f-]{36})(?:\/(heard|like|report))?)?$/

const status = (code: number) => new Response(null, { status: code })
const failed = (code: number, error: PublishError) => Response.json({ error }, { status: code })
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

// ?1 is always the caller. Owners still see their own hidden EQs.
const rows = (columns = '', where = '') => `SELECT e.id, e.owner, e.name, e.author, e.model, e.published,
    date(e.published / 1000, 'unixepoch') AS day, e.graph, e.bands, ${columns}
    count(l.eq_id) AS heard, coalesce(sum(l.liked), 0) AS likes, coalesce(max(l.liked AND l.browser = ?1), 0) AS liked
  FROM shared_eqs e LEFT JOIN shared_listeners l ON l.eq_id = e.id
  WHERE (e.hidden = 0 OR e.owner = ?1) ${where} GROUP BY e.id`

const summary = (row: Row, browser: string): SharedSummary => ({
  id: row.id, name: row.name, by: row.author, model: row.model, day: row.day,
  likes: row.likes, liked: !!row.liked, mine: row.owner === browser,
  graph: JSON.parse(row.graph), bands: JSON.parse(row.bands),
})

async function list(db: Database, browser: string, model: string) {
  const [count, found] = await Promise.all([
    db.prepare('SELECT count(*) AS total FROM shared_eqs WHERE hidden = ?').bind(0).first<{ total: number }>(),
    db.prepare(`SELECT * FROM (SELECT *, row_number() OVER (
        ORDER BY model = ?2 DESC, (likes + 1.0) / (heard + 4) DESC, published DESC, id) AS place FROM (${rows()}))
      WHERE place <= ?3 OR owner = ?1 ORDER BY place`).bind(browser, model, listLimit).all<Row>(),
  ])
  const body: SharedList = { total: count!.total, eqs: found.results.map(row => summary(row, browser)) }
  return Response.json(body)
}

async function detail(db: Database, browser: string, id: string) {
  const row = await db.prepare(rows('e.data,', 'AND e.id = ?2')).bind(browser, id).first<Row & { data: string }>()
  if (!row) return status(404)
  const body: SharedDetail = { ...summary(row, browser), eq: JSON.parse(row.data) }
  return Response.json(body)
}

async function publish(db: Database, browser: string, body: unknown) {
  if (typeof body !== 'object' || body === null) return status(400)
  const request = body as Record<string, unknown>
  const name = cleanName(request.name, nameLimit), key = nameKey(name ?? '')
  if (!name || !key || !allowedName(name)) return failed(422, 'name')
  const by = cleanName(request.by ?? '', byLimit)
  if (by === null || !allowedName(by)) return failed(422, 'by')
  const eq = decodeSharedEQ(request.eq)
  if (!eq || !models.has(eq.model) || !safeCurve(sharedCurve(eq))) return failed(422, 'curve')

  const data = JSON.stringify(eq), { graph, bands } = summarize(eq), now = Date.now()
  const values = [name, key, by, now, data, JSON.stringify(graph), JSON.stringify(bands), browser, eq.model]
  const changed = 'eq_id IN (SELECT id FROM shared_eqs WHERE owner = ? AND model = ? AND data <> ?)'
  try {
    // One transaction. A name that is already taken also undoes the deletes.
    await db.batch([
      db.prepare(`DELETE FROM shared_listeners WHERE ${changed}`).bind(browser, eq.model, data),
      db.prepare(`DELETE FROM shared_reports WHERE ${changed}`).bind(browser, eq.model, data),
      db.prepare(`UPDATE shared_eqs SET name = ?, name_key = ?, author = ?, published = ?, data = ?, graph = ?, bands = ?
        WHERE owner = ? AND model = ?`).bind(...values),
      db.prepare(`INSERT INTO shared_eqs (name, name_key, author, published, data, graph, bands, owner, model, id)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
        WHERE NOT EXISTS (SELECT 1 FROM shared_eqs WHERE owner = ?8 AND model = ?9)`).bind(...values, crypto.randomUUID()),
    ])
  } catch (error) {
    if (/UNIQUE constraint failed.*name_key/.test(String(error))) return failed(409, 'taken')
    throw error
  }
  const { id } = (await db.prepare('SELECT id FROM shared_eqs WHERE owner = ? AND model = ?')
    .bind(browser, eq.model).first<{ id: string }>())!
  return detail(db, browser, id)
}

async function remove(db: Database, browser: string, id: string) {
  const mine = 'eq_id IN (SELECT id FROM shared_eqs WHERE id = ? AND owner = ?)'
  await db.batch([
    db.prepare(`DELETE FROM shared_listeners WHERE ${mine}`).bind(id, browser),
    db.prepare(`DELETE FROM shared_reports WHERE ${mine}`).bind(id, browser),
    db.prepare('DELETE FROM shared_eqs WHERE id = ? AND owner = ?').bind(id, browser),
  ])
  return status(204)
}

// Owners are never listeners, so they can't like their own EQ either.
const visitor = 'SELECT id, ?1 FROM shared_eqs WHERE id = ?2 AND owner <> ?1 AND hidden = 0'

async function heard(db: Database, browser: string, id: string) {
  await db.prepare(`INSERT INTO shared_listeners (eq_id, browser) ${visitor} ON CONFLICT DO NOTHING`).bind(browser, id).run()
  return status(204)
}

async function like(db: Database, browser: string, id: string, body: unknown) {
  const liked = (body as { liked?: unknown } | null)?.liked
  if (typeof liked !== 'boolean') return status(400)
  const listener = await db.prepare('UPDATE shared_listeners SET liked = ? WHERE eq_id = ? AND browser = ? RETURNING eq_id')
    .bind(liked ? 1 : 0, id, browser).first()
  if (!listener) return status(403)
  return Response.json(await db.prepare('SELECT coalesce(sum(liked), 0) AS likes FROM shared_listeners WHERE eq_id = ?')
    .bind(id).first<{ likes: number }>())
}

async function report(db: Database, browser: string, id: string) {
  await db.batch([
    db.prepare(`INSERT INTO shared_reports (eq_id, browser) ${visitor} ON CONFLICT DO NOTHING`).bind(browser, id),
    db.prepare(`UPDATE shared_eqs SET hidden = 1
      WHERE id = ?1 AND (SELECT count(*) FROM shared_reports WHERE eq_id = ?1) >= ?2`).bind(id, reportLimit),
  ])
  return status(204)
}

export type EQRoute = { action: 'list' | 'detail' | 'publish' | 'delete' | 'heard' | 'like' | 'report'; id: string }

export function eqRoute(method: string, pathname: string): EQRoute | number {
  const match = route.exec(pathname)
  if (!match) return 404
  const [, id = '', verb] = match
  if (method === 'GET' && !verb) return { action: id ? 'detail' : 'list', id }
  if (method === 'POST' && (verb || !id)) return { action: (verb ?? 'publish') as EQRoute['action'], id }
  if (method === 'DELETE' && id && !verb) return { action: 'delete', id }
  return 405
}

// `body` is the parsed JSON for publish and like. The other actions take none.
export async function handleEQs(request: Request, db: Database, { action, id }: EQRoute, body?: unknown) {
  const known = cookie.exec(request.headers.get('Cookie') ?? '')?.[1]
  const reads = action === 'list' || action === 'detail'
  const token = known ?? (reads ? '' : hex(crypto.getRandomValues(new Uint8Array(16))))
  // Only the hash is stored, so the database can't be used to act as someone.
  const browser = token && hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))))

  async function respond() {
    if (action === 'list') return list(db, browser, new URL(request.url).searchParams.get('model') ?? '')
    if (action === 'detail') return detail(db, browser, id)
    if (action === 'publish') return publish(db, browser, body)
    const target = await db.prepare('SELECT owner, hidden FROM shared_eqs WHERE id = ?').bind(id)
      .first<{ owner: string; hidden: number }>()
    if (!target || (target.hidden && target.owner !== browser)) return status(404)
    if (action === 'delete') return target.owner === browser ? remove(db, browser, id) : status(403)
    return action === 'heard' ? heard(db, browser, id) : action === 'like' ? like(db, browser, id, body) : report(db, browser, id)
  }
  const response = await respond()
  if (!known && !reads && response.ok) {
    response.headers.set('Set-Cookie', `eq_browser=${token}; Path=/api; Max-Age=${400 * 86400}; HttpOnly; Secure; SameSite=Strict`)
  }
  return response
}
