import { eqPath } from './eqLink'
import type { OtherEQs, PublishError, PublishRequest, SharedDetail, SharedList } from './sharedEQ'

export class SharedError extends Error {
  constructor(readonly status: number, readonly field?: PublishError) { super(`HTTP ${status}`) }
}

export { linkedEQ } from './eqLink'

async function request(path: string, method = 'GET', body?: unknown, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(15000)
  const response = await fetch(`/api/eqs${path}`, {
    method, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, credentials: 'same-origin',
    ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    const field = response.status === 409 || response.status === 422
      ? await response.json().then(({ error }) => error, () => undefined) : undefined
    throw new SharedError(response.status, field)
  }
  return response.status === 204 ? undefined : response.json()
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

export const listEQs = (model: string, signal?: AbortSignal): Promise<SharedList> =>
  request(`?model=${encodeURIComponent(model)}`, 'GET', undefined, signal)
export const listOtherEQs = (model: string, text: string, signal?: AbortSignal): Promise<OtherEQs> =>
  request(`?${new URLSearchParams({ not: model, q: text })}`, 'GET', undefined, signal)
export const getEQ = (id: string, signal?: AbortSignal): Promise<SharedDetail> => request(`/${id}`, 'GET', undefined, signal)
export const deleteEQ = (id: string): Promise<void> => write(`/${id}`, 'DELETE')
export const heardEQ = (id: string): Promise<{ tries: number }> => write(`/${id}/heard`, 'POST')
// Only the next request shows whether the browser kept the cookie that makes the EQ yours.
export async function publishEQ(body: PublishRequest): Promise<SharedDetail> {
  const published: SharedDetail = await write('', 'POST', body)
  return getEQ(published.id).catch(() => published)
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
export const likeEQ = (id: string, liked: boolean): Promise<{ likes: number }> =>
  asListener(id, 'likes', () => write(`/${id}/like`, 'POST', { liked }))
export function reportEQ(id: string, heard: boolean): Promise<void> {
  const send = () => write(`/${id}/report`, 'POST')
  return heard ? asListener(id, 'reports', send) : send()
}

export const eqLink = (id: string, name: string) => location.origin + eqPath(id, name)
