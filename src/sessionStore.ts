import { decodeSession, fresh, key, load } from './session'
import { adoptEntries, entriesOf, initialLibrary, mergeEntries, sameEntry, versionedEntry, type Entry, type Library } from './sessions'

export type SessionStore = {
  library: Library
  warning?: string
  damaged?: string
} & Partial<ReturnType<typeof writer>>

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

type Saved = { revision: number; entries: Entry[]; packed: Set<number> }
const nothing: Saved = { revision: 0, entries: [], packed: new Set() }

// A reload opens the same session again. A new tab opens the one saved last.
const openKey = 'overtone.open'
export function rememberOpen(id: number) {
  try { sessionStorage.setItem(openKey, String(id)) } catch { /* A reload opens the one saved last. */ }
}
function lastOpen() {
  try { return Number(sessionStorage.getItem(openKey)) } catch { return 0 }
}

// Reads the whole library in one transaction, or nothing before the first save.
// Issue just one row request per success event so large histories aren't cloned
// in one batch. Only a fully validated library is safe to write to. Rows that
// are still the same keep their known entry, so changes are found by identity.
function readLibrary(tx: IDBTransaction, known: Saved, done: (found?: Saved) => void, fail: () => void, showActive?: (library: Library) => void) {
  const store = tx.objectStore('sessions')
  const count = store.count()
  const index = store.get(0)
  index.onsuccess = () => {
    if (!count.result) return done()
    const record: Index | undefined = index.result
    if (known.revision && record?.revision === known.revision) return done(known)
    if (!record || !Number.isSafeInteger(record.revision) || record.revision <= 0
      || !Array.isArray(record.ids) || !record.ids.length || record.ids.length + 1 !== count.result
      || new Set(record.ids).size !== record.ids.length
      || record.ids.some(id => !Number.isSafeInteger(id) || id <= 0)) return fail()
    const { revision, ids } = record, entries: Entry[] = [], packed = new Set<number>()
    const before = new Map(known.entries.map(entry => [entry.id, entry]))
    const open = known === nothing ? lastOpen() : 0
    if (ids.includes(open)) ids.unshift(...ids.splice(ids.indexOf(open), 1))
    function readNext() {
      const id = ids[entries.length]
      const row = store.get(id)
      row.onsuccess = () => {
        const entry: Entry | undefined = row.result
        if (!entry || entry.id !== id || typeof entry.title !== 'string' || !entry.title.trim()) return fail()
        try {
          if (unpackCurves(entry.session)) packed.add(id)
          entry.session = decodeSession(entry.session)
          const same = before.get(id)
          entries.push(same && sameEntry(same, entry) ? same : entry)
        } catch { return fail() }
        if (entries.length === ids.length) return done({ revision, entries, packed })
        if (entries.length === 1) showActive?.({ active: entry, others: [] })
        readNext()
      }
    }
    readNext()
  }
}

// Read and compare *inside* the same readwrite transaction. IndexedDB
// serializes these across tabs, and chaining serializes them within one tab
// so rapid edits never race ahead of the previous transaction's oncomplete.
export function writer(db: IDBDatabase, saved = nothing) {
  // `saved` is what's stored. `seen` is what this tab's sessions are based on,
  // which stays behind when another tab saves, until this one shows the change.
  let seen = saved.entries
  let pending: Promise<void> = Promise.resolve()
  function queue(run: (resolve: () => void, reject: (error: unknown) => void) => void) {
    pending = pending.catch(() => {}).then(() => new Promise<void>(run))
    return pending
  }
  return {
    // Saves this tab's changes on top of whatever other tabs have saved.
    save: (next: Library) => queue((resolve, reject) => {
      const tx = db.transaction('sessions', 'readwrite')
      const mine = entriesOf(next)
      let conflict = false, written = saved
      function fail() { conflict = true; tx.abort() }
      tx.onabort = () => reject(new Error(conflict ? stale : writeFailed))
      tx.oncomplete = () => {
        saved = written
        seen = mine
        resolve()
      }
      readLibrary(tx, saved, found => {
        // Someone else's first save, or a library that has disappeared.
        if (!found !== !saved.revision) return fail()
        const { revision, entries: stored, packed } = found ?? nothing
        let entries: Entry[]
        try { entries = mergeEntries(seen, mine, stored) } catch { return fail() }
        const store = tx.objectStore('sessions'), unchanged = new Set(stored), ids = entries.map(entry => entry.id)
        for (const entry of entries) {
          if (!unchanged.has(entry) || packed.has(entry.id)) store.put(versionedEntry(entry), entry.id)
        }
        for (const { id } of stored) if (!ids.includes(id)) store.delete(id)
        store.put({ revision: revision + 1, ids }, 0)
        written = { revision: revision + 1, entries, packed: nothing.packed }
      }, fail)
    }),
    // Looks for changes from other tabs. `adopt` brings them into this one.
    refresh: () => queue((resolve, reject) => {
      const tx = db.transaction('sessions')
      let current = saved
      tx.onabort = () => reject(tx.error)
      tx.oncomplete = () => { saved = current; resolve() }
      readLibrary(tx, saved, found => { if (found) current = found }, () => tx.abort())
    }),
    // Only for a library without unsaved changes, because they're based on what it had before.
    adopt(library: Library) {
      const shown = entriesOf(library)
      if (shown.length !== seen.length || shown.some((entry, i) => entry !== seen[i])) return
      const adopted = adoptEntries(library, saved.entries)
      seen = entriesOf(adopted.library)
      return adopted
    },
  }
}

// Keep one snapshot across the first render and all subsequent reads.
function readStore(db: IDBDatabase, showActive?: (library: Library) => void) {
  return new Promise<(SessionStore & { repair: boolean }) | null>((resolve, reject) => {
    const tx = db.transaction('sessions')
    let found: Saved | undefined
    tx.onabort = () => reject(tx.error)
    tx.oncomplete = () => {
      if (!found) return resolve(null)
      const [active, ...others] = found.entries
      resolve({ library: { active, others }, ...writer(db, found), repair: found.packed.size > 0 })
    }
    readLibrary(tx, nothing, library => { found = library }, () => tx.abort(), showActive)
  })
}

export async function openSessions(showActive?: (library: Library) => void): Promise<SessionStore> {
  let db: IDBDatabase | undefined
  let repair: SessionStore | null = null
  let preview: Library | undefined
  let warning: string | undefined
  try {
    db = await connect()
    const existing = await readStore(db, library => {
      preview = library
      showActive?.(library)
    })
    if (existing && !existing.repair) return existing
    repair = existing
  } catch {
    warning = db ? 'Couldn’t read saved sessions. They haven’t been changed. This tab can’t save.' : unavailable
    db?.close()
    if (preview) return { library: preview, warning }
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
  const storage = repair ?? writer(db)
  try {
    await storage.save!(library)
  } catch (error) {
    if (error instanceof Error && error.message === stale) {
      // Another tab may already have initialized or repaired this database.
      // Never rebase edits made during startup onto a different snapshot.
      if (!preview || !showActive) {
        try {
          const adopted = await readStore(db)
          if (adopted) return adopted
        } catch { /* Fall through to stale warning. */ }
      }
      warning = stale
    } else {
      warning = writeFailed
    }
  }
  return { ...storage, library, warning }
}
