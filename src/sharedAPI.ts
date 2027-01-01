import { eqPath, mainOrigin } from './eqLink'
import { heardOf, isOwn, ownUnknown, setChanged, setDeleted, setHeard, setOwn, sinceChange } from './sharedLocal'
import type { PublishError, PublishRequest, SharedDetail, SharedList, SharedPage } from './sharedEQ'

export class SharedError extends Error {
  constructor(readonly status: number, readonly field?: PublishError) { super(`HTTP ${status}`) }
}

export { linkedEQ } from './eqLink'

async function request(path: string, method = 'GET', body?: unknown) {
  const response = await fetch(`/api/eqs${path}`, {
    method, signal: AbortSignal.timeout(15000), credentials: 'same-origin',
    ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    const field = response.status === 409 || response.status === 422
      ? await response.json().then(({ error }) => error, () => undefined) : undefined
    throw new SharedError(response.status, field)
  }
  return response.status === 204 ? undefined : response.json()
}

// Kept until the page closes, so nothing is asked for twice.
const answers = new Map<string, Promise<unknown>>()
function get<T>(path: string, ask = () => request(sinceChange(path))): Promise<T> {
  let answer = answers.get(path)
  if (!answer) {
    answers.set(path, answer = ask())
    answer.catch(() => { if (answers.get(path) === answer) answers.delete(path) })
  }
  return answer as Promise<T>
}

// The first write sets the cookie. Two at once would count as two browsers,
// so wait for other tabs as well, but not forever if one of them is stuck.
async function alone<T>(run: () => Promise<T>): Promise<T> {
  let started = false
  try {
    return await navigator.locks.request('eq.write', { signal: AbortSignal.timeout(5000) }, () => {
      started = true
      return run()
    })
  } catch (error) {
    if (started) throw error
    return run()
  }
}
let last: Promise<unknown> = Promise.resolve()
function write(path: string, method: 'POST' | 'DELETE', body?: unknown) {
  const next = last.then(() => alone(() => request(path, method, body)))
  last = next.catch(() => { /* The caller handles it. Later writes still run. */ })
  return next
}

export type ListQuery = { model: string; sort?: 'new' | 'all' } | { not: string; q?: string }
export const listEQs = (query: ListQuery, after?: string): Promise<SharedPage & Partial<SharedList>> =>
  get(`?${new URLSearchParams({ ...query, ...after !== undefined && { after } })}`)
// Yours may be hidden from everyone else.
export const getEQ = (id: string): Promise<SharedDetail> => get(`/${id}${isOwn(id) ? '?mine' : ''}`)
const askOwn = () => get<void>('/mine', () => request('/mine').then(({ eqs }) => { setOwn(eqs) }))
export const loadOwn = () => ownUnknown() ? askOwn() : Promise.resolve()
// Another tab may have published since the last answer.
export function reloadOwn() {
  answers.delete('/mine')
  return loadOwn()
}

// Your lists have changed, and the counts of everything else in them hardly have.
function changed() {
  answers.clear()
  setChanged()
}
export async function deleteEQ(id: string): Promise<void> {
  await write(`/${id}`, 'DELETE')
  setDeleted(id)
  changed()
}
const heardEQ = (id: string): Promise<{ tries: number; liked: boolean }> => write(`/${id}/heard`, 'POST')
// Counts you as a listener, once.
const counting = new Set<string>()
export async function hear(eq: { id: string; published: number }): Promise<void> {
  const { id } = eq
  if (isOwn(id) || heardOf(eq)?.counted || counting.has(id)) return
  counting.add(id)
  setHeard(eq, {}) // You can like it now, even if the server is slow to count you.
  try {
    const { tries, liked } = await heardEQ(id)
    setHeard(eq, { counted: true, tries, liked: liked || !!heardOf(eq)?.liked })
  } catch { /* Tries again the next time it plays. */ }
  counting.delete(id)
}
// Only the next request shows whether the browser kept the cookie that makes the EQ yours.
export async function publishEQ(body: PublishRequest): Promise<SharedDetail & { mine: boolean }> {
  const published: SharedDetail = await write('', 'POST', body)
  changed()
  const mine = await askOwn().then(() => isOwn(published.id), () => true)
  if (mine) answers.set(`/${published.id}?mine`, Promise.resolve(published))
  return { ...published, mine }
}

export class CookieError extends Error {}
// For an EQ that this browser has heard.
async function asListener<T>(id: string, what: string, send: () => Promise<T>): Promise<T> {
  const refused = (error: unknown) => error instanceof SharedError && error.status === 403
  try {
    return await send()
  } catch (error) {
    if (!refused(error)) throw error
  }
  // The author changed the EQ since then, which cleared its listeners, or the browser blocks cookies.
  await heardEQ(id)
  try {
    return await send()
  } catch (error) {
    throw refused(error) ? new CookieError(`Your browser blocks cookies, so ${what} don’t work.`) : error
  }
}
export async function likeEQ(eq: { id: string; published: number }, liked: boolean): Promise<void> {
  const { likes }: { likes: number } = await asListener(eq.id, 'likes', () => write(`/${eq.id}/like`, 'POST', { liked }))
  setHeard(eq, { counted: true, liked, likes })
  setChanged()
}
export function reportEQ(id: string, heard: boolean): Promise<void> {
  const send = () => write(`/${id}/report`, 'POST')
  return heard ? asListener(id, 'reports', send) : send()
}

export const eqLink = (id: string, name: string) => mainOrigin(location.origin) + eqPath(id, name)
