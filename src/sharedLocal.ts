import { useSyncExternalStore } from 'react'
import { keepFor, type SharedSummary } from './sharedEQ'

// What this browser did with published EQs. The server's lists are the same for everyone,
// so they can't say it. The server still decides every write, and its answers correct this.
const key = 'eq.shared'
type Saved = {
  heard: Record<string, [published: number, liked: 0 | 1]> // The server counts these once, so they aren't sent again.
  own: string[]
  changed: number // ms, when a like or your own EQs last changed
}
// `counted` once the server knows. The counts are its answers, newer than the lists.
export type Heard = { published: number; liked: boolean; counted: boolean; tries?: number; likes?: number }
type Local = {
  heard: ReadonlyMap<string, Heard>
  own: ReadonlySet<string>
  mine: readonly SharedSummary[] // your own EQs, once loaded
  deleted: ReadonlySet<string>
}

function read(): Saved | null {
  try {
    const { heard, own, changed } = JSON.parse(localStorage.getItem(key)!)
    if (typeof heard !== 'object' || !heard || !Array.isArray(own)) return null
    return { heard, own, changed: Number(changed) || 0 }
  } catch { return null }
}

let local: Local | undefined, last = 0
const listeners = new Set<() => void>()
function current() {
  if (!local) {
    const saved = read()
    last = saved?.changed ?? 0
    local = {
      heard: new Map(Object.entries(saved?.heard ?? {}).map(([id, [published, liked]]) => [id, { published, liked: !!liked, counted: true }])),
      own: new Set(saved?.own), mine: [], deleted: new Set(),
    }
  }
  return local
}
function set(change: Partial<Local>) {
  local = { ...current(), ...change }
  for (const listener of listeners) listener()
}
// Starts from what's saved now, because another tab may have added to it.
function save(change: (saved: Saved) => void) {
  const saved = read() ?? { heard: {}, own: [...current().own], changed: last }
  change(saved)
  last = saved.changed
  try { localStorage.setItem(key, JSON.stringify(saved)) } catch { /* It still applies until the page closes. */ }
}

export const useLocal = () => useSyncExternalStore(listener => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}, current)

// A new curve starts over, for listeners too.
export function heardOf({ id, published }: { id: string; published: number }, { heard } = current()) {
  const known = heard.get(id)
  return known?.published === published ? known : undefined
}
export function setHeard({ id, published }: { id: string; published: number }, change: Partial<Heard>) {
  const next = { liked: false, counted: false, ...heardOf({ id, published }), ...change, published }
  set({ heard: new Map(current().heard).set(id, next) })
  if (next.counted) save(({ heard }) => { heard[id] = [published, next.liked ? 1 : 0] })
}

export const ownFor = (model: string) => current().mine.find(eq => eq.model === model)
export const isOwn = (id: string) => current().own.has(id)
// Whether the server has to say which EQs are yours. If this browser knows of none, it has none,
// unless what it knew was cleared: the cookie can outlive it.
export const ownUnknown = () => {
  const saved = read()
  return !saved || saved.own.length > 0
}
export function setOwn(mine: readonly SharedSummary[]) {
  const own = mine.map(eq => eq.id)
  set({ mine, own: new Set(own) })
  save(saved => { saved.own = own })
}
export function setDeleted(id: string) {
  const { mine, own, deleted } = current(), left = [...own].filter(other => other !== id)
  set({ mine: mine.filter(eq => eq.id !== id), own: new Set(left), deleted: new Set(deleted).add(id) })
  save(saved => { saved.own = left })
}

// Answers from before your last change may still be in the browser's cache. Until they
// expire, ask with an address that isn't in there.
export function setChanged() {
  current()
  save(saved => { saved.changed = Date.now() })
}
export function sinceChange(path: string) {
  current()
  const changed = Math.max(last, read()?.changed ?? 0)
  return Date.now() - changed < keepFor * 1000 ? `${path}${path.includes('?') ? '&' : '?'}v=${changed.toString(36)}` : path
}
