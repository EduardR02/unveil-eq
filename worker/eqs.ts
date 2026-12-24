import { byLimit, cleanName, decodeSharedEQ, nameKey, nameLimit, safeCurve, sharedCurve, graphOf,
  type OtherEQs, type PublishError, type SharedDetail, type SharedList, type SharedSummary } from '../src/sharedEQ'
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
  heard: number; likes: number; liked: number
}

// The model is shown to others too, so it can't be free text.
const models = new Set((catalog as string).trim().split(/\r?\n/))
const listLimit = 200, reportLimit = 3
const cookie = /(?:^|;\s*)eq_browser=([0-9a-f]{32})(?:;|$)/
const route = /^\/api\/eqs(?:\/([0-9a-f-]{36})(?:\/(heard|like|report))?)?$/

const status = (code: number) => new Response(null, { status: code })
const failed = (code: number, error: PublishError) => Response.json({ error }, { status: code })
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

// ?1 is always the caller. Owners still see their own hidden EQs.
const rows = (columns = '', where = '') => `SELECT e.id, e.owner, e.name, e.author, e.model, e.published,
    date(e.published / 1000, 'unixepoch') AS day, ${columns}
    count(l.eq_id) AS heard, coalesce(sum(l.liked), 0) AS likes, coalesce(max(l.liked AND l.browser = ?1), 0) AS liked
  FROM shared_eqs e LEFT JOIN shared_listeners l ON l.eq_id = e.id
  WHERE (e.hidden = 0 OR e.owner = ?1) ${where} GROUP BY e.id`

const summary = (row: Row & { graph: string }, browser: string): SharedSummary => ({
  id: row.id, name: row.name, by: row.author, model: row.model, day: row.day,
  tries: row.heard, likes: row.likes, liked: !!row.liked, mine: row.owner === browser,
  graph: JSON.parse(row.graph),
})

// Short, and stable for a day because the date is part of the text.
function hash(text: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  h = Math.imul(h ^ h >>> 16, 0x85ebca6b)
  return (h ^ h >>> 13) >>> 0
}

export type Counts = { id: string; published: number; heard: number; likes: number }
const score = ({ likes, heard }: Counts) => likes / (heard + 8)

// Best liked for how many have heard it, then newest. Every 4th place goes to an EQ
// with few listeners, in an order that changes daily, so new ones get heard too.
export function rank<T extends Counts>(eqs: readonly T[], day: string): T[] {
  const best = eqs.toSorted((a, b) => score(b) - score(a) || b.published - a.published || (a.id < b.id ? -1 : 1))
  const unheard = best.filter(eq => eq.heard < 10).map(eq => ({ eq, order: hash(eq.id + day) }))
    .sort((a, b) => a.order - b.order)
  const placed = new Set<T>()
  let next = 0
  for (const eq of best) {
    if (placed.has(eq)) continue
    if (placed.size % 4 === 3) {
      while (next < unheard.length && placed.has(unheard[next].eq)) next++
      if (next < unheard.length) placed.add(unheard[next].eq)
    }
    placed.add(eq)
  }
  return [...placed]
}
const today = () => new Date().toISOString().slice(0, 10)

type Found = Row & Counts
// Rank every match by its counts, then load the graphs of the ones that are sent.
const find = async (db: Database, where: string, ...values: string[]) =>
  (await db.prepare(rows('', where)).bind(...values).all<Found>()).results
async function summaries(db: Database, browser: string, eqs: Found[]) {
  const { results } = await db.prepare('SELECT id, graph FROM shared_eqs WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(eqs.map(eq => eq.id))).all<{ id: string; graph: string }>()
  const graphs = new Map(results.map(({ id, graph }) => [id, graph]))
  // One may have been deleted in between.
  return eqs.flatMap(eq => {
    const graph = graphs.get(eq.id)
    return graph === undefined ? [] : [summary({ ...eq, graph }, browser)]
  })
}

async function list(db: Database, browser: string, model: string) {
  const [count, found] = await Promise.all([
    db.prepare('SELECT count(*) AS total, coalesce(sum(model <> ?), 0) AS others FROM shared_eqs WHERE hidden = 0')
      .bind(model).first<Omit<SharedList, 'eqs'>>(),
    find(db, 'AND (e.model = ?2 OR e.owner = ?1)', browser, model),
  ])
  const ranked = rank(found.filter(eq => eq.model === model), today()).filter((eq, i) => i < listLimit || eq.owner === browser)
  const body: SharedList = { ...count!, eqs: await summaries(db, browser, ranked.concat(found.filter(eq => eq.model !== model))) }
  return Response.json(body)
}

// D1 limits LIKE patterns to 50 bytes, so compare the text itself. Without spaces, HD600 finds HD 600 too.
const plain = (text: string) => `replace(lower(${text}), ' ', '')`
const matches = `AND e.model <> ?2 AND (instr(${plain('e.model')}, ${plain('?3')}) OR instr(${plain('e.name')}, ${plain('?3')}))`

async function listOthers(db: Database, browser: string, model: string, text: string) {
  const found = await find(db, matches, browser, model, text)
  const body: OtherEQs = { eqs: await summaries(db, browser, rank(found, today()).slice(0, listLimit)) }
  return Response.json(body)
}

async function detail(db: Database, browser: string, id: string) {
  const row = await db.prepare(rows('e.graph, e.data,', 'AND e.id = ?2')).bind(browser, id).first<Row & { graph: string; data: string }>()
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

  const data = JSON.stringify(eq)
  const values = [name, key, by, Date.now(), data, JSON.stringify(graphOf(eq)), browser, eq.model]
  const changed = 'eq_id IN (SELECT id FROM shared_eqs WHERE owner = ? AND model = ? AND data <> ?)'
  try {
    // One transaction. A name that is already taken also undoes the deletes.
    await db.batch([
      db.prepare(`DELETE FROM shared_listeners WHERE ${changed}`).bind(browser, eq.model, data),
      db.prepare(`DELETE FROM shared_reports WHERE ${changed}`).bind(browser, eq.model, data),
      db.prepare(`UPDATE shared_eqs SET name = ?, name_key = ?, author = ?, published = ?, data = ?, graph = ?
        WHERE owner = ? AND model = ?`).bind(...values),
      db.prepare(`INSERT INTO shared_eqs (name, name_key, author, published, data, graph, owner, model, id)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
        WHERE NOT EXISTS (SELECT 1 FROM shared_eqs WHERE owner = ?7 AND model = ?8)`).bind(...values, crypto.randomUUID()),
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
  return Response.json(await db.prepare('SELECT count(*) AS tries FROM shared_listeners WHERE eq_id = ?').bind(id).first<{ tries: number }>())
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
    if (action === 'list') {
      const query = new URL(request.url).searchParams, not = query.get('not')
      return not === null ? list(db, browser, query.get('model') ?? '') : listOthers(db, browser, not, query.get('q') ?? '')
    }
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
