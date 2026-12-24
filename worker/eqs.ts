import { byLimit, cleanName, decodeSharedEQ, leastSwing, nameKey, nameLimit, safeCurve, sharedCurve, swing, graphOf,
  type OtherEQs, type PublishError, type SharedDetail, type SharedEQ, type SharedList, type SharedSummary } from '../src/sharedEQ'
import { idLetters, newID } from '../src/eqLink'
import { knownBrowser, newBrowser } from './browser'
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
  batch<T>(statements: Statement[]): Promise<{ results: T[] }[]>
}
type Row = {
  id: string; owner: string; name: string; author: string; model: string
  published: number; heard: number; likes: number
}
type Shown = { graph: string; liked: number | null }

// The model is shown to others too, so it can't be free text.
const models = new Set((catalog as string).trim().split(/\r?\n/))
const listLimit = 200, newLimit = 50
const leastReports = 3, reportShare = 0.05
const route = /^\/api\/eqs(?:\/([a-z0-9]{8})(?:\/(heard|like|report))?)?$/

const status = (code: number) => new Response(null, { status: code })
type Refusal = PublishError | 'copy' // The same curve as someone else's.
const failed = (code: number, error: Refusal) => Response.json({ error }, { status: code })

const columns = 'e.id, e.owner, e.name, e.author, e.model, e.published, e.heard, e.likes'
const summary = (row: Row & Shown, browser: string): SharedSummary => ({
  id: row.id, name: row.name, by: row.author, model: row.model, day: new Date(row.published).toISOString().slice(0, 10),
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

// The best, and some that few have heard. Ids are random, so a daily place to start
// among them gives every one its turn. Each query reads little more than it returns.
async function candidates(db: Database, where: string, model: string, day: string) {
  const seed = hash(day), from = [1, 28, 784].map(place => idLetters[Math.floor(seed / place) % 28]).join('')
  const pick = (rest: string, ...values: (string | number)[]) =>
    db.prepare(`SELECT ${columns} FROM shared_eqs e WHERE ${where} AND e.hidden <> 1 ${rest}`).bind(model, ...values)
  const [best, after, before] = await db.batch<Row>([
    pick('ORDER BY e.score DESC, e.published DESC, e.id LIMIT ?', listLimit),
    pick('AND e.heard < 10 AND e.id >= ? ORDER BY e.id LIMIT ?', from, newLimit),
    pick('AND e.heard < 10 AND e.id < ? ORDER BY e.id LIMIT ?', from, newLimit),
  ])
  return [...best.results, ...after.results.concat(before.results).slice(0, newLimit)]
}
const unique = (eqs: Row[]) => [...new Map(eqs.map(eq => [eq.id, eq])).values()]

// Everything that isn't needed for ranking, only for the EQs that are sent.
async function summaries(db: Database, browser: string, eqs: Row[]) {
  const { results } = await db.prepare(`SELECT e.id, e.graph, l.liked FROM json_each(?) sent JOIN shared_eqs e ON e.id = sent.value
    LEFT JOIN shared_listeners l ON l.eq_id = e.id AND l.browser = ?`)
    .bind(JSON.stringify(eqs.map(eq => eq.id)), browser).all<Shown & { id: string }>()
  const shown = new Map(results.map(row => [row.id, row]))
  // One may have been deleted in between.
  return eqs.flatMap(eq => {
    const more = shown.get(eq.id)
    return more ? [summary({ ...eq, ...more }, browser)] : []
  })
}

async function list(db: Database, browser: string, model: string) {
  const day = today()
  const [counts, found, own] = await Promise.all([
    db.prepare("SELECT model, eqs FROM shared_counts WHERE model IN ('', ?)").bind(model).all<{ model: string; eqs: number }>(),
    candidates(db, 'e.model = ?', model, day),
    // Owners still see their own hidden EQs.
    browser ? db.prepare(`SELECT ${columns} FROM shared_eqs e WHERE e.owner = ? LIMIT ?`).bind(browser, listLimit).all<Row>() : { results: [] },
  ])
  const count = (name: string) => counts.results.find(row => row.model === name)?.eqs ?? 0
  const total = count(''), others = total - (model ? count(model) : 0)
  const ranked = rank(unique(found.concat(own.results.filter(eq => eq.model === model))), day)
    .filter((eq, i) => i < listLimit || eq.owner === browser)
  const body: SharedList = { total, others, eqs: await summaries(db, browser, ranked.concat(own.results.filter(eq => eq.model !== model))) }
  return Response.json(body)
}

// D1 limits LIKE patterns to 50 bytes, so compare the text itself. Without spaces, HD600 finds HD 600 too.
const plain = (text: string) => `replace(lower(${text}), ' ', '')`
const matches = `e.model <> ?1 AND (e.hidden <> 1 OR e.owner = ?3)
  AND (instr(${plain('e.model')}, ${plain('?2')}) OR instr(${plain('e.name')}, ${plain('?2')}))`

async function listOthers(db: Database, browser: string, model: string, text: string) {
  const day = today()
  // A search reads every EQ once. Sorting the matches in SQL would be far slower.
  const found = text.trim()
    ? (await db.prepare(`SELECT ${columns} FROM shared_eqs e WHERE ${matches}`).bind(model, text, browser).all<Row>()).results
    : unique(await candidates(db, 'e.model <> ?', model, day))
  const body: OtherEQs = { eqs: await summaries(db, browser, rank(found, day).slice(0, listLimit)) }
  return Response.json(body)
}

async function detail(db: Database, browser: string, id: string) {
  const row = await db.prepare(`SELECT ${columns}, e.graph, e.data, l.liked FROM shared_eqs e
    LEFT JOIN shared_listeners l ON l.eq_id = e.id AND l.browser = ?1
    WHERE e.id = ?2 AND (e.hidden <> 1 OR e.owner = ?1)`).bind(browser, id).first<Row & Shown & { data: string }>()
  if (!row) return status(404)
  const body: SharedDetail = { ...summary(row, browser), eq: JSON.parse(row.data) }
  return Response.json(body)
}

// On other headphones the starting EQ is replaced, so what's left has to be safe without it.
function safe(eq: SharedEQ) {
  const own = sharedCurve({ ...eq, base: null })
  return safeCurve(sharedCurve(eq)) && (swing(own) < leastSwing || safeCurve(own))
}

async function publish(db: Database, browser: string, body: unknown): Promise<Response> {
  if (typeof body !== 'object' || body === null) return status(400)
  const request = body as Record<string, unknown>
  const name = cleanName(request.name, nameLimit), key = nameKey(name ?? '')
  if (!name || !key || !allowedName(name)) return failed(422, 'name')
  const by = cleanName(request.by ?? '', byLimit)
  if (by === null || !allowedName(by)) return failed(422, 'by')
  const eq = decodeSharedEQ(request.eq)
  if (!eq || !models.has(eq.model) || !safe(eq)) return failed(422, 'curve')

  const { model } = eq, data = JSON.stringify(eq), graph = JSON.stringify(graphOf(eq))
  if (await db.prepare('SELECT 1 AS found FROM shared_eqs WHERE model = ? AND graph = ? AND owner <> ?').bind(model, graph, browser).first()) return failed(409, 'copy')
  // A new curve starts over. Any change to an approved EQ needs a new approval.
  const mine = 'eq_id IN (SELECT id FROM shared_eqs WHERE owner = ?1 AND model = ?2 AND'
  const edited = 'hidden = 2 AND (data <> ?3 OR name <> ?4 OR author <> ?5)'
  try {
    // One transaction. A name that is already taken also undoes the deletes.
    await db.batch([
      db.prepare(`DELETE FROM shared_listeners WHERE ${mine} data <> ?3)`).bind(browser, model, data),
      db.prepare(`DELETE FROM shared_reports WHERE ${mine} (data <> ?3 OR ${edited}))`).bind(browser, model, data, name, by),
      db.prepare(`UPDATE shared_eqs SET name = ?4, author = ?5, data = ?3, graph = ?6,
        name_key = iif(hidden = 1, NULL, ?7), hidden = iif(${edited}, 0, hidden),
        published = iif(data = ?3, published, ?8), heard = iif(data = ?3, heard, 0), likes = iif(data = ?3, likes, 0)
        WHERE owner = ?1 AND model = ?2`).bind(browser, model, data, name, by, graph, key, Date.now()),
      db.prepare(`INSERT INTO shared_eqs (owner, model, data, name, author, graph, name_key, published, id)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
        WHERE NOT EXISTS (SELECT 1 FROM shared_eqs WHERE owner = ?1 AND model = ?2)`)
        .bind(browser, model, data, name, by, graph, key, Date.now(), newID()),
    ])
  } catch (error) {
    if (/UNIQUE constraint failed.*name_key/.test(String(error))) return failed(409, 'taken')
    if (/UNIQUE constraint failed: shared_eqs\.id/.test(String(error))) return publish(db, browser, body)
    throw error
  }
  const { id } = (await db.prepare('SELECT id FROM shared_eqs WHERE owner = ? AND model = ?')
    .bind(browser, model).first<{ id: string }>())!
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

async function heard(db: Database, browser: string, id: string) {
  // Owners are never listeners, so they can't like or report their own EQ either.
  await db.prepare(`INSERT INTO shared_listeners (eq_id, browser)
    SELECT id, ?1 FROM shared_eqs WHERE id = ?2 AND owner <> ?1 AND hidden <> 1 ON CONFLICT DO NOTHING`).bind(browser, id).run()
  return Response.json(await db.prepare('SELECT heard AS tries FROM shared_eqs WHERE id = ?').bind(id).first<{ tries: number }>())
}

async function like(db: Database, browser: string, id: string, body: unknown) {
  const liked = (body as { liked?: unknown } | null)?.liked
  if (typeof liked !== 'boolean') return status(400)
  const listener = await db.prepare('UPDATE shared_listeners SET liked = ? WHERE eq_id = ? AND browser = ? RETURNING eq_id')
    .bind(liked ? 1 : 0, id, browser).first()
  if (!listener) return status(403)
  return Response.json(await db.prepare('SELECT likes FROM shared_eqs WHERE id = ?').bind(id).first<{ likes: number }>())
}

async function report(db: Database, browser: string, id: string) {
  const listener = await db.prepare('SELECT 1 AS found FROM shared_listeners WHERE eq_id = ? AND browser = ?').bind(id, browser).first()
  if (!listener) return status(403)
  await db.batch([
    db.prepare('INSERT INTO shared_reports (eq_id, browser) SELECT id, ?2 FROM shared_eqs WHERE id = ?1 AND hidden = 0 ON CONFLICT DO NOTHING').bind(id, browser),
    db.prepare(`UPDATE shared_eqs SET hidden = 1, name_key = NULL WHERE id = ?1 AND hidden = 0
      AND (SELECT count(*) FROM shared_reports WHERE eq_id = ?1) >= max(?2, heard * ?3)`).bind(id, leastReports, reportShare),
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
// `admit` limits how many new browsers can come from one place.
export async function handleEQs(request: Request, db: Database, { action, id }: EQRoute, admit: () => Promise<Response | null>, body?: unknown) {
  let browser = await knownBrowser(db, request)
  const reader = browser?.hash ?? ''
  if (action === 'list') {
    const query = new URL(request.url).searchParams, not = query.get('not')
    return not === null ? list(db, reader, query.get('model') ?? '') : listOthers(db, reader, not, query.get('q') ?? '')
  }
  if (action === 'detail') return detail(db, reader, id)

  if (action !== 'publish') {
    const target = await db.prepare('SELECT owner, hidden FROM shared_eqs WHERE id = ?').bind(id)
      .first<{ owner: string; hidden: number }>()
    if (!target || (target.hidden === 1 && target.owner !== reader)) return status(404)
    if (action === 'delete' && target.owner !== reader) return status(403)
  }
  if (!browser) {
    // Only publishing and listening make someone known.
    if (action !== 'publish' && action !== 'heard') return status(403)
    const refused = await admit()
    if (refused) return refused
    browser = await newBrowser(db)
  }
  const { hash: owner, cookie } = browser
  const response = action === 'publish' ? await publish(db, owner, body) : action === 'delete' ? await remove(db, owner, id)
    : action === 'heard' ? await heard(db, owner, id) : action === 'like' ? await like(db, owner, id, body) : await report(db, owner, id)
  if (response.ok) response.headers.set('Set-Cookie', cookie)
  return response
}
