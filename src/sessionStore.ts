import { decodeSession, fresh, key, load, type Session } from './session'
import { initialLibrary, type Entry, type Library } from './sessions'

export type SessionStore = {
  library: Library
  save?: (next: Library) => Promise<void>
  warning?: string
  damaged?: string
}

const unavailable = 'Browser storage is unavailable. Changes are only in this tab.'
export const writeFailed = 'Changes weren’t saved. Browser storage may be full.'
export const stale = 'Another tab changed your sessions. Download your changes in Sessions, then reload this tab.'

// One structured clone per calibration, not one large serialized collection.
// Key 0 is the revision and the ordered list of keys, active session first.
type Index = { revision: number; ids: number[] }

// Store large curve arrays as Float64Array in IndexedDB so structured clone
// copies contiguous buffers instead of boxing/unboxing hundreds of thousands of
// JS array elements on every edit. WeakMap reuses the packed view for unchanged
// immutable curves across edits while keeping in-memory Session types plain number[].
const packedCurves = new WeakMap<number[], Float64Array>()

function packCurve(values: number[]): Float64Array | number[] {
  if (!values.length) return values
  let packed = packedCurves.get(values)
  if (!packed) {
    packed = Float64Array.from(values)
    packedCurves.set(values, packed)
  }
  return packed
}

function packSession(session: Session) {
  const base = packCurve(session.base)
  const originalEQ = session.originalEQ
    ? { ...session.originalEQ, base: packCurve(session.originalEQ.base) }
    : undefined
  const choices = session.choices.map(choice => ({ ...choice, direction: packCurve(choice.direction) }))
  return { ...session, base, ...(originalEQ ? { originalEQ } : {}), choices }
}

function packEntry(entry: Entry) {
  return { ...entry, session: packSession(entry.session) }
}

function unpackSession(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw
  const session = raw as Record<string, unknown>
  let changed = false
  let base = session.base
  if (base instanceof Float64Array) {
    base = Array.from(base)
    changed = true
  }
  let originalEQ = session.originalEQ
  if (originalEQ && typeof originalEQ === 'object' && (originalEQ as Record<string, unknown>).base instanceof Float64Array) {
    const eq = originalEQ as Record<string, unknown>
    originalEQ = { ...eq, base: Array.from(eq.base as Float64Array) }
    changed = true
  }
  let choices = session.choices
  if (Array.isArray(choices) && choices.some(c => c && typeof c === 'object' && (c as Record<string, unknown>).direction instanceof Float64Array)) {
    choices = choices.map(c => c && typeof c === 'object' && (c as Record<string, unknown>).direction instanceof Float64Array
      ? { ...c, direction: Array.from((c as Record<string, unknown>).direction as Float64Array) }
      : c)
    changed = true
  }
  return changed ? { ...session, base, originalEQ, choices } : raw
}

const ok = Symbol()

// Coalesce rapid updates (e.g. dual synchronous edits or held arrow keys) into
// one queued slot flushed once after any in-flight save settles.
export function coalesceSave<T>(save: (value: T) => Promise<void>) {
  let active = false
  let queued: { value: T; settle: ((saved: T, error: unknown) => void)[] } | null = null

  async function flush() {
    active = true
    try {
      while (queued) {
        const batch = queued
        queued = null
        let error: unknown = ok
        try {
          await save(batch.value)
        } catch (caught) {
          error = caught
        }
        for (const settle of batch.settle) settle(batch.value, error)
      }
    } finally {
      active = false
    }
  }

  return (value: T) => new Promise<T>((resolve, reject) => {
    const settle = (saved: T, error: unknown) => error === ok ? resolve(saved) : reject(error)
    if (queued) {
      queued.value = value
      queued.settle.push(settle)
    } else {
      queued = { value, settle: [settle] }
      if (!active) queueMicrotask(() => { if (!active && queued) void flush() })
    }
  })
}

function connect() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('overtone.sessions', 1)
    let blocked = false
    request.onupgradeneeded = () => request.result.createObjectStore('sessions')
    request.onblocked = () => { blocked = true; reject(new Error('Database upgrade blocked')) }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      if (blocked) { db.close(); return }
      db.onversionchange = () => db.close()
      resolve(db)
    }
  })
}

export function writer(db: IDBDatabase, revision: number, saved: Entry[]) {
  let pending: Promise<void> = Promise.resolve()
  // Read and compare *inside* the same readwrite transaction. IndexedDB
  // serializes these across tabs, and chaining serializes them within one tab
  // so rapid edits never race ahead of the previous transaction's oncomplete.
  return (next: Library) => {
    const write = pending.catch(() => {}).then(() => new Promise<void>((resolve, reject) => {
      const tx = db.transaction('sessions', 'readwrite')
      const store = tx.objectStore('sessions')
      const read = store.get(0)
      const entries = [next.active, ...next.others]
      let conflict = false
      tx.onabort = () => reject(new Error(conflict ? stale : writeFailed))
      tx.oncomplete = () => {
        saved = entries
        revision++
        resolve()
      }
      read.onsuccess = () => {
        if (revision ? read.result?.revision !== revision : read.result !== undefined) {
          conflict = true
          tx.abort()
          return
        }
        const existing = new Map(saved.map(entry => [entry.id, entry]))
        for (const entry of entries) {
          if (existing.get(entry.id) !== entry) store.put(packEntry(entry), entry.id)
          existing.delete(entry.id)
        }
        for (const id of existing.keys()) store.delete(id)
        store.put({ revision: revision + 1, ids: entries.map(entry => entry.id) }, 0)
      }
    }))
    pending = write
    return write
  }
}

function restore(db: IDBDatabase, [index, ...rows]: [Index, ...Entry[]]): SessionStore {
  const { ids, revision } = index
  if (!Number.isSafeInteger(revision) || revision <= 0 || !Array.isArray(ids) || !ids.length
    || ids.length !== rows.length || new Set(ids).size !== ids.length) throw new Error('Invalid session index')
  const byID = new Map(rows.map(row => [row.id, row]))
  const entries = ids.map(id => {
    const entry = byID.get(id)
    if (!Number.isSafeInteger(id) || id <= 0 || !entry || typeof entry.title !== 'string' || !entry.title.trim()) {
      throw new Error('Invalid session record')
    }
    return { ...entry, session: decodeSession(unpackSession(entry.session)) }
  })
  return { library: { active: entries[0], others: entries.slice(1) }, save: writer(db, revision, entries) }
}

async function readStore(db: IDBDatabase): Promise<SessionStore | null> {
  const records = await new Promise<unknown[]>((resolve, reject) => {
    const tx = db.transaction('sessions')
    const request = tx.objectStore('sessions').getAll()
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
  })
  return records.length ? restore(db, records as [Index, ...Entry[]]) : null
}

export async function openSessions(): Promise<SessionStore> {
  let db: IDBDatabase | undefined
  let warning: string | undefined
  try {
    db = await connect()
    const existing = await readStore(db)
    if (existing) return existing
  } catch {
    warning = db ? 'Couldn’t read saved sessions. They haven’t been changed. This tab can’t save.' : unavailable
    db?.close()
    db = undefined
  }

  // Never write to the legacy key, even if migration fails or the user later
  // deletes every session. A nonempty database is authoritative on next load.
  let library: Library
  try {
    library = initialLibrary(load())
  } catch {
    db?.close()
    let damaged: string | undefined
    try { damaged = localStorage.getItem(key) ?? undefined } catch { /* Storage is disabled. */ }
    return { library: initialLibrary(fresh()), damaged, warning: damaged === undefined ? unavailable
      : 'Couldn’t read your old session. The original is unchanged. This tab can’t save.' }
  }
  if (!db) return { library, warning }
  const save = writer(db, 0, [])
  try {
    await save(library)
  } catch (error) {
    if (error instanceof Error && error.message === stale) {
      // Two tabs opening an empty database simultaneously race on revision 0.
      // Adopt the winning tab's initialized database once before warning.
      try {
        const adopted = await readStore(db)
        if (adopted) return adopted
      } catch { /* Fall through to stale warning. */ }
      warning = stale
    } else {
      warning = writeFailed
    }
  }
  return { library, save, warning }
}
