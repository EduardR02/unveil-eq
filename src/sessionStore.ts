import { decodeSession, fresh, key, load } from './session'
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
          if (existing.get(entry.id) !== entry) store.put(entry, entry.id)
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
    entry.session = decodeSession(entry.session)
    return entry
  })
  return { library: { active: entries[0], others: entries.slice(1) }, save: writer(db, revision, entries) }
}

export async function openSessions(): Promise<SessionStore> {
  let db: IDBDatabase | undefined
  let warning: string | undefined
  try {
    db = await connect()
    const records = await new Promise<unknown[]>((resolve, reject) => {
      const tx = db!.transaction('sessions')
      const request = tx.objectStore('sessions').getAll()
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
    })
    if (records.length) return restore(db, records as [Index, ...Entry[]])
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
  try { await save(library) }
  catch (error) { warning = error instanceof Error && error.message === stale ? stale : writeFailed }
  return { library, save, warning }
}
