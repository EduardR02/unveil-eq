import { decodeSession, fresh, key, load } from './session'
import { initialLibrary, versionedEntry, type Entry, type Library } from './sessions'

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

// A previous build packed curves without changing the v1 database version.
// Unpack the private IndexedDB clone before validation: older readers reject
// packed tunings, or silently discard a packed originalEQ on their next save.
function unpackCurves(session: { base: unknown; originalEQ?: { base: unknown }; choices: { direction: unknown }[] }) {
  let packed = false
  if (session.base instanceof Float64Array) {
    session.base = Array.from(session.base)
    packed = true
  }
  if (session.originalEQ?.base instanceof Float64Array) {
    session.originalEQ.base = Array.from(session.originalEQ.base)
    packed = true
  }
  for (const choice of session.choices) {
    if (choice.direction instanceof Float64Array) {
      choice.direction = Array.from(choice.direction)
      packed = true
    }
  }
  return packed
}

export type SaveMode = 'edit' | 'transaction'

// Only adjacent, not-yet-started edits can share a save. A library transaction
// must neither absorb an earlier edit nor be replaced by a later one.
export function coalesceSave<T>(save: (value: T) => Promise<void>) {
  let pending: Promise<unknown> = Promise.resolve()
  let queued: { value: T; result: Promise<T> } | undefined
  return (value: T, mode: SaveMode = 'edit') => {
    if (mode === 'edit' && queued) {
      queued.value = value
      return queued.result
    }
    async function flush(): Promise<T> {
      if (queued === batch) queued = undefined
      await save(batch.value)
      return batch.value
    }
    // A failed batch rejects its own callers, not the next batch.
    const batch = { value, result: pending.then(flush, flush) }
    queued = mode === 'edit' ? batch : undefined
    pending = batch.result
    return batch.result
  }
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

export function writer(db: IDBDatabase, revision: number, saved: Entry[], packed?: Set<number>) {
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
        packed = undefined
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
          if (existing.get(entry.id) !== entry || packed?.has(entry.id)) store.put(versionedEntry(entry), entry.id)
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

function restore(db: IDBDatabase, [index, ...rows]: [Index, ...Entry[]]) {
  const { ids, revision } = index
  if (!Number.isSafeInteger(revision) || revision <= 0 || !Array.isArray(ids) || !ids.length
    || ids.length !== rows.length || new Set(ids).size !== ids.length) throw new Error('Invalid session index')
  const byID = new Map(rows.map(row => [row.id, row]))
  const packed = new Set<number>()
  const entries = ids.map(id => {
    const entry = byID.get(id)
    if (!Number.isSafeInteger(id) || id <= 0 || !entry || typeof entry.title !== 'string' || !entry.title.trim()) {
      throw new Error('Invalid session record')
    }
    if (unpackCurves(entry.session)) packed.add(id)
    entry.session = decodeSession(entry.session)
    return entry
  })
  return { library: { active: entries[0], others: entries.slice(1) }, save: writer(db, revision, entries, packed), repair: packed.size > 0 }
}

async function readStore(db: IDBDatabase) {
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
  let repair: SessionStore | null = null
  let warning: string | undefined
  try {
    db = await connect()
    const existing = await readStore(db)
    if (existing && !existing.repair) return existing
    repair = existing
  } catch {
    warning = db ? 'Couldn’t read saved sessions. They haven’t been changed. This tab can’t save.' : unavailable
    db?.close()
    db = undefined
  }

  // Never write to the legacy key, even if migration fails or the user later
  // deletes every session. A nonempty database is authoritative on next load.
  let library: Library
  try {
    library = repair?.library ?? initialLibrary(load())
  } catch {
    db?.close()
    let damaged: string | undefined
    try { damaged = localStorage.getItem(key) ?? undefined } catch { /* Storage is disabled. */ }
    return { library: initialLibrary(fresh()), damaged, warning: damaged === undefined ? unavailable
      : 'Couldn’t read your old session. The original is unchanged. This tab can’t save.' }
  }
  if (!db) return { library, warning }
  // Repair only packed rows in one revision-checked transaction. On quota
  // failure keep the decoded library available and retry on the next save.
  const save = repair?.save ?? writer(db, 0, [])
  try {
    await save(library)
  } catch (error) {
    if (error instanceof Error && error.message === stale) {
      // Another tab may already have initialized or repaired this database.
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
