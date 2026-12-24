import { isUuidV4 } from './session'
import type { OtherEQs, PublishError, PublishRequest, SharedDetail, SharedList } from './sharedEQ'

export class SharedError extends Error {
  constructor(readonly status: number, readonly field?: PublishError) { super(`HTTP ${status}`) }
}

async function request(path: string, method = 'GET', body?: unknown, signal?: AbortSignal) {
  const response = await fetch(`/api/eqs${path}`, {
    method, signal, credentials: 'same-origin',
    ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    const field = response.status === 409 || response.status === 422
      ? await response.json().then(({ error }) => error, () => undefined) : undefined
    throw new SharedError(response.status, field)
  }
  return response.status === 204 ? undefined : response.json()
}

// The first write sets the cookie. Two at once would count as two browsers.
let last: Promise<unknown> = Promise.resolve()
function write(path: string, method: 'POST' | 'DELETE', body?: unknown) {
  const next = last.then(() => request(path, method, body))
  last = next.catch(() => { /* The caller handles it. Later writes still run. */ })
  return next
}

export const listEQs = (model: string, signal?: AbortSignal): Promise<SharedList> =>
  request(`?model=${encodeURIComponent(model)}`, 'GET', undefined, signal)
export const listOtherEQs = (model: string, text: string, signal?: AbortSignal): Promise<OtherEQs> =>
  request(`?${new URLSearchParams({ not: model, q: text })}`, 'GET', undefined, signal)
export const getEQ = (id: string, signal?: AbortSignal): Promise<SharedDetail> => request(`/${id}`, 'GET', undefined, signal)
export const publishEQ = (body: PublishRequest): Promise<SharedDetail> => write('', 'POST', body)
export const deleteEQ = (id: string): Promise<void> => write(`/${id}`, 'DELETE')
export const heardEQ = (id: string): Promise<{ tries: number }> => write(`/${id}/heard`, 'POST')
export const reportEQ = (id: string): Promise<void> => write(`/${id}/report`, 'POST')
export async function likeEQ(id: string, liked: boolean): Promise<{ likes: number }> {
  const send = () => write(`/${id}/like`, 'POST', { liked })
  try {
    return await send()
  } catch (error) {
    // The author changed the EQ since it was heard, which cleared its listeners.
    if (!(error instanceof SharedError) || error.status !== 403) throw error
    await heardEQ(id)
    return send()
  }
}

export function linkedEQ(hash: string) {
  const id = hash.startsWith('#eq=') ? hash.slice(4) : ''
  return isUuidV4(id) ? id : undefined
}
export const eqLink = (id: string) => `${location.origin}${location.pathname}#eq=${id}`
