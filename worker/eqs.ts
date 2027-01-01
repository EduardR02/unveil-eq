import { byLimit, cleanName, decodeSharedEQ, keepFor, leastSearch, leastSwing, nameKey, nameLimit, nameStarts, safeCurve, sharedCurve, swing, graphOf,
  type PublishError, type SharedDetail, type SharedEQ, type SharedList, type SharedPage, type SharedSummary } from '../src/sharedEQ'
import { diamondTarget } from '../src/diamond'
import { idLetters, newID } from '../src/eqLink'
import { fixtureAt } from '../src/measurement'
import { knownBrowser, newBrowser } from './browser'
import { allowedName } from './names'
// @ts-expect-error Bun and Wrangler both import .txt files as strings.
import catalog from '../public/autoeq.txt'
// @ts-expect-error The same. Made by scripts/listDiamond.ts, in the order of autoeq.txt.
import diamonds from './diamond.txt'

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
  id: string; name: string; author: string; model: string; graph: string
  published: number; heard: number; likes: number; score: number
}

// The model is shown to others too, so it can't be free text.
const models = (catalog as string).trim().split(/\r?\n/), known = new Map(models.map((model, row) => [model, row]))
const diamondLines = (diamonds as string).split(/\r?\n/)
const diamondOf = (model: string) => diamondLines[known.get(model) ?? -1] || undefined
// Whether we can adjust an EQ for this model to other headphones.
export const measured = (model: string) => !!diamondTarget(fixtureAt(known.get(model) ?? -1)?.[1] ?? null)

// Pages, details and searches are the same for everyone, so browsers can keep them for a while.
// What someone liked or published is only in answers to them. src/sharedLocal.ts uses the same time.
const shareable = { headers: { 'Cache-Control': `public, max-age=${keepFor}` } }
const pageSize = 20, sortLimit = 200, fewMatches = 300
const leastReports = 3, reportShare = 0.05
const route = /^\/api\/eqs(?:\/([a-z0-9]{8})(?:\/(heard|like|report))?|\/(mine))?$/

const status = (code: number) => new Response(null, { status: code })
const failed = (code: number, error: PublishError) => Response.json({ error }, { status: code })

const columns = 'e.id, e.name, e.author, e.model, e.published, e.heard, e.likes, e.score, e.graph'
const summary = (row: Row): SharedSummary => ({
  id: row.id, name: row.name, by: row.author, model: row.model, published: row.published,
  tries: row.heard, likes: row.likes, graph: JSON.parse(row.graph), diamond: diamondOf(row.model),
})
const page = (eqs: Row[], next: string | null): SharedPage => ({ eqs: eqs.map(summary), next })

// Short, and stable for a day because it's made from the date.
function hash(text: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  h = Math.imul(h ^ h >>> 16, 0x85ebca6b)
  return (h ^ h >>> 13) >>> 0
}
// Ids are random, so a daily place to start among them gives every new EQ its turn.
export function firstFresh(day: string) {
  const seed = hash(day)
  return [1, 28, 784].map(place => idLetters[Math.floor(seed / place) % 28]).join('')
}

// Where a page ended, as the `after` of the next one: the last EQ of the ranking and,
// for the popular list, the place in the fresh ones. It holds everything the next page
// needs, so pages stay in step without the server remembering anyone.
const cursor = /^(?:([\d.]+)_)?(\d+)_([a-z0-9]+)(?:_([a-z0-9]{3})_([a-z0-9]*))?$/
type Place = { score: number; published: number; id: string }
type Cursor = Place & { from: string; fresh: string }
const placeOf = ({ score, published, id }: Place) => `${score}_${published}_${id}`
const top: Place = { score: 2, published: 0, id: '' } // Scores are below 1.
function readCursor(after: string | null): Cursor | null {
  if (after === null) return { ...top, from: firstFresh(new Date().toISOString().slice(0, 10)), fresh: '' }
  const [found, score = 2, published, id, from = '', fresh = ''] = cursor.exec(after) ?? []
  return found ? { score: Number(score), published: Number(published), id: id!, from, fresh } : null
}
const best = 'ORDER BY e.score DESC, e.published DESC, e.id DESC'

// Best liked for how many have heard it, then newest. Every 4th place goes to an EQ
// with few listeners, in an order that changes daily, so new ones get heard too.
// Reads little more than it sends: both kinds come from an index, from where the last
// page ended, and leave out what the other kind already had on earlier pages.
async function popular(db: Database, where: string, model: string, { score, published, id, from, fresh }: Cursor) {
  const wrapped = !!fresh && fresh < from, few = pageSize / 4, spare = few + 2
  const pick = (rest: string, ...values: (string | number)[]) =>
    db.prepare(`SELECT ${columns} FROM shared_eqs e WHERE ${where} AND e.hidden <> 1 ${rest}`).bind(model, ...values)
  const next = 'AND e.fresh AND (e.score, e.published, e.id) < (?2, ?3, ?4) AND e.id'
  const [ranked, after, before] = (await db.batch<Row>([
    // Room for every fresh one on this page to be among these as well.
    pick(`AND (e.score, e.published, e.id) < (?2, ?3, ?4) AND NOT (e.fresh AND (e.id > ?5 AND e.id <= ?6 OR e.id <= ?7)) ${best} LIMIT ?8`,
      score, published, id, from, wrapped ? '~' : fresh, wrapped ? fresh : '', pageSize + few + 1),
    pick(`${next} > ?5 ORDER BY e.id LIMIT ?6`, score, published, id, wrapped ? '~' : fresh || from, spare),
    pick(`${next} > ?5 AND e.id < ?6 ORDER BY e.id LIMIT ?7`, score, published, id, wrapped ? fresh : '', from, spare),
  ])).map(({ results }) => results)
  // Only go round to the start once there's nothing left before the end.
  const unheard = after.length < spare ? [...after, ...before] : after, placed = new Map<string, Row>()
  const following = (eqs: Row[], i: number) => {
    while (i < eqs.length && placed.has(eqs[i].id)) i++
    return i
  }
  let r = 0, u = 0
  while (placed.size < pageSize) {
    if (placed.size % 4 === 3 && (u = following(unheard, u)) < unheard.length) {
      const eq = unheard[u++]
      placed.set(eq.id, eq)
    } else if ((r = following(ranked, r)) < ranked.length) {
      const eq = ranked[r++]
      placed.set(eq.id, eq)
    } else break
  }
  const last = r ? ranked[r - 1] : { score, published, id }
  return page([...placed.values()], following(ranked, r) < ranked.length ? `${placeOf(last)}_${from}_${u ? unheard[u - 1].id : fresh}` : null)
}

// One more than fits tells whether there's another page.
function cutPage(eqs: Row[], place: (eq: Row) => string) {
  const shown = eqs.slice(0, pageSize)
  return page(shown, eqs.length > pageSize ? place(shown.at(-1)!) : null)
}

async function list(db: Database, model: string, sort: string | null, after: string | null) {
  const place = readCursor(after)
  if (!place || sort !== null && sort !== 'new' && sort !== 'all') return status(400)
  if (sort === 'all') { // for sorting by curve
    const { results } = await db.prepare(`SELECT ${columns} FROM shared_eqs e WHERE e.model = ? AND e.hidden <> 1 ${best} LIMIT ?`)
      .bind(model, sortLimit).all<Row>()
    return Response.json(page(results, null), shareable)
  }
  if (sort === 'new') {
    const { results } = await db.prepare(`SELECT ${columns} FROM shared_eqs e WHERE e.model = ? AND e.hidden <> 1
      AND (e.published, e.id) < (?, ?) ORDER BY e.published DESC, e.id DESC LIMIT ?`)
      .bind(model, after === null ? Number.MAX_SAFE_INTEGER : place.published, place.id, pageSize + 1).all<Row>()
    return Response.json(cutPage(results, eq => `${eq.published}_${eq.id}`), shareable)
  }
  const ranked = popular(db, 'e.model = ?1', model, place)
  if (after !== null) return Response.json(await ranked, shareable)
  const [first, counts] = await Promise.all([ranked,
    db.prepare("SELECT model, eqs FROM shared_counts WHERE model IN ('', ?)").bind(model).all<{ model: string; eqs: number }>()])
  const count = (name: string) => counts.results.find(row => row.model === name)?.eqs ?? 0
  const body: SharedList = { ...first, total: count(''), others: count('') - count(model), diamond: diamondOf(model) }
  return Response.json(body, shareable)
}

// Without case, spaces or punctuation, HD600 finds HD 600 too.
let modelKeys: string[] | undefined
function modelsWith(key: string) {
  modelKeys ??= (catalog as string).trim().normalize('NFKD').replace(/[^\p{L}\p{N}\n]/gu, '').toLowerCase().split('\n')
  return models.filter((_, i) => modelKeys![i].includes(key))
}

// Finds part of a headphone name, or a name from any of its words on.
async function search(db: Database, model: string, text: string, { score, published, id }: Cursor) {
  const key = nameKey(text), words = [key, `${key}\u{10ffff}`]
  if (key.length < leastSearch) return page([], null)
  // Two letters can be in thousands of names. Then it's cheaper to look at every model that has EQs.
  const names = modelsWith(key), broad = names.length > 400
  const [counts, named] = await db.batch<{ model: string; eqs: number }>([
    db.prepare(`SELECT model, eqs FROM shared_counts WHERE eqs > 0 ${broad ? '' : 'AND model IN (SELECT value FROM json_each(?))'}`)
      .bind(...broad ? [] : [JSON.stringify(names)]),
    db.prepare("SELECT '' AS model, count(*) AS eqs FROM (SELECT 1 FROM shared_words WHERE start >= ? AND start < ? LIMIT ?)").bind(...words, fewMatches),
  ])
  const wanted = new Set(names), found = counts.results.filter(row => row.model !== model && wanted.has(row.model))
  const matches = [...found, ...named.results].reduce((sum, { eqs }) => sum + eqs, 0)
  if (!matches) return page([], null)
  const pick = (from: string, where: string) => db.prepare(`SELECT ${columns} FROM ${from} WHERE e.measured AND e.hidden <> 1 AND e.model <> ?1
    AND (e.score, e.published, e.id) < (?2, ?3, ?4) AND ${where} ${best} LIMIT ?5`)
  const place = [model, score, published, id, pageSize + 1], of = JSON.stringify(found.map(row => row.model))
  // Sort all of a few matches, or go down the ranking until enough of many are found.
  const results = (await db.batch<Row>(matches < fewMatches ? [
    pick('shared_eqs e', 'e.model IN (SELECT value FROM json_each(?6))').bind(...place, of),
    pick('shared_words w CROSS JOIN shared_eqs e ON e.id = w.eq_id', 'w.start >= ?6 AND w.start < ?7').bind(...place, ...words),
  ] : [
    pick('shared_eqs e INDEXED BY shared_eqs_best', `(e.model IN (SELECT value FROM json_each(?6))
      OR EXISTS (SELECT 1 FROM shared_words WHERE eq_id = e.id AND start >= ?7 AND start < ?8))`).bind(...place, of, ...words),
  ])).flatMap(({ results }) => results)
  const eqs = [...new Map(results.map(eq => [eq.id, eq])).values()]
  return cutPage(eqs.sort((a, b) => b.score - a.score || b.published - a.published || (a.id < b.id ? 1 : -1)), placeOf)
}

// Only the ones that can be adjusted to other headphones.
async function listOthers(db: Database, model: string, text: string | null, after: string | null) {
  const place = readCursor(after)
  if (!place) return status(400)
  return Response.json(await (text === null ? popular(db, 'e.measured AND e.model <> ?1', model, place) : search(db, model, text, place)), shareable)
}

// Your own, even the ones that reports have hidden.
async function mine(db: Database, browser: string) {
  const eqs = browser ? (await db.prepare(`SELECT ${columns} FROM shared_eqs e WHERE e.owner = ? LIMIT ?`).bind(browser, sortLimit).all<Row>()).results : []
  return Response.json(page(eqs, null))
}

// Without a browser, the answer is the same for everyone.
async function detail(db: Database, browser: string, id: string) {
  const row = await db.prepare(`SELECT ${columns}, e.data FROM shared_eqs e WHERE e.id = ? AND (e.hidden <> 1 OR e.owner = ?)`)
    .bind(id, browser).first<Row & { data: string }>()
  if (!row) return status(404)
  const body: SharedDetail = { ...summary(row), eq: JSON.parse(row.data) }
  return Response.json(body, browser ? undefined : shareable)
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
  if (!eq || !known.has(eq.model) || !safe(eq)) return failed(422, 'curve')

  const { model } = eq, data = JSON.stringify(eq), graph = JSON.stringify(graphOf(eq))
  if (await db.prepare('SELECT 1 AS found FROM shared_eqs WHERE model = ? AND graph = ? AND owner <> ?').bind(model, graph, browser).first()) return failed(409, 'copy')
  // A new curve starts over. Any change to an approved EQ needs a new approval.
  const mine = 'eq_id IN (SELECT id FROM shared_eqs WHERE owner = ?1 AND model = ?2 AND'
  const edited = 'hidden = 2 AND (data <> ?3 OR name <> ?4 OR author <> ?5)'
  const adjustable = Number(measured(model))
  try {
    // One transaction. A name that is already taken also undoes the deletes.
    await db.batch([
      db.prepare(`DELETE FROM shared_listeners WHERE ${mine} data <> ?3)`).bind(browser, model, data),
      db.prepare(`DELETE FROM shared_reports WHERE ${mine} (data <> ?3 OR ${edited}))`).bind(browser, model, data, name, by),
      db.prepare(`DELETE FROM shared_words WHERE ${mine} name <> ?3)`).bind(browser, model, name),
      db.prepare(`UPDATE shared_eqs SET name = ?4, author = ?5, data = ?3, graph = ?6, measured = ?9,
        name_key = iif(hidden = 1, NULL, ?7), hidden = iif(${edited}, 0, hidden),
        published = iif(data = ?3, published, ?8), heard = iif(data = ?3, heard, 0), likes = iif(data = ?3, likes, 0)
        WHERE owner = ?1 AND model = ?2`).bind(browser, model, data, name, by, graph, key, Date.now(), adjustable),
      db.prepare(`INSERT INTO shared_eqs (owner, model, data, name, author, graph, name_key, published, measured, id)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
        WHERE NOT EXISTS (SELECT 1 FROM shared_eqs WHERE owner = ?1 AND model = ?2)`)
        .bind(browser, model, data, name, by, graph, key, Date.now(), adjustable, newID()),
      db.prepare(`INSERT OR IGNORE INTO shared_words SELECT e.id, value FROM shared_eqs e, json_each(?3) WHERE e.owner = ?1 AND e.model = ?2`)
        .bind(browser, model, JSON.stringify(nameStarts(name))),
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
    db.prepare(`DELETE FROM shared_words WHERE ${mine}`).bind(id, browser),
    db.prepare('DELETE FROM shared_eqs WHERE id = ? AND owner = ?').bind(id, browser),
  ])
  return status(204)
}

async function heard(db: Database, browser: string, id: string) {
  // Owners are never listeners, so they can't like or report their own EQ either.
  await db.prepare(`INSERT INTO shared_listeners (eq_id, browser)
    SELECT id, ?1 FROM shared_eqs WHERE id = ?2 AND owner <> ?1 AND hidden <> 1 ON CONFLICT DO NOTHING`).bind(browser, id).run()
  // Whether you liked it before, in case this browser has forgotten.
  const { tries, liked } = (await db.prepare(`SELECT heard AS tries, (SELECT liked FROM shared_listeners WHERE eq_id = ?1 AND browser = ?2) AS liked
    FROM shared_eqs WHERE id = ?1`).bind(id, browser).first<{ tries: number; liked: number | null }>())!
  return Response.json({ tries, liked: !!liked })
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

export type EQRoute = { action: 'list' | 'mine' | 'detail' | 'publish' | 'delete' | 'heard' | 'like' | 'report'; id: string }

export function eqRoute(method: string, pathname: string): EQRoute | number {
  const match = route.exec(pathname)
  if (!match) return 404
  const [, id = '', verb, own] = match
  if (own) return method === 'GET' ? { action: 'mine', id } : 405
  if (method === 'GET' && !verb) return { action: id ? 'detail' : 'list', id }
  if (method === 'POST' && (verb || !id)) return { action: (verb ?? 'publish') as EQRoute['action'], id }
  if (method === 'DELETE' && id && !verb) return { action: 'delete', id }
  return 405
}

// `body` is the parsed JSON for publish and like. The other actions take none.
// `admit` limits how many new browsers can come from one place.
export async function handleEQs(request: Request, db: Database, { action, id }: EQRoute, admit: () => Promise<Response | null>, body?: unknown) {
  const query = new URL(request.url).searchParams, not = query.get('not'), after = query.get('after')
  if (action === 'list') return not === null ? list(db, query.get('model') ?? '', query.get('sort'), after) : listOthers(db, not, query.get('q'), after)
  if (action === 'detail' && !query.has('mine')) return detail(db, '', id)

  let browser = await knownBrowser(db, request)
  const reader = browser?.hash ?? ''
  if (action === 'mine') return mine(db, reader)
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
