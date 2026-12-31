import { expect, test } from 'bun:test'
import { focusDirection } from '../src/inference'
import { decodeSession, fresh, key, type Session } from '../src/session'
import { deleteSession, duplicate, editSession, entriesOf, initialLibrary, newSession, rebase, renameSession, switchSession, versionedEntry, type Entry, type Library } from '../src/sessions'
import { LibraryTab } from '../src/libraryTab'
import { stillAsked } from '../src/SessionManager'
import { openSessions, stale, writeFailed, type SessionStore } from '../src/sessionStore'
import { remember, undo } from '../src/sweep-history'

type Request = { result?: unknown; onsuccess?: () => void; run: () => unknown }

// IndexedDB as several tabs share it: transactions run in the order they were
// opened, see a snapshot, and store everything or nothing.
class Disk {
  rows = new Map<number, unknown>()
  full = false // Every write fails.
  writes: number[] = [] // Keys written so far.
  private last: Promise<void> = Promise.resolve()

  connect = () => ({ close() {}, transaction: (_: string, mode = 'readonly') => this.transaction(mode === 'readwrite') }) as unknown as IDBDatabase

  private transaction(writable: boolean) {
    let rows = this.rows, aborted = false
    const requests: Request[] = [], written: number[] = [], { full } = this
    function request(run: () => unknown) {
      if (aborted) throw new Error('Inactive transaction')
      const added: Request = { run }
      requests.push(added)
      return added
    }
    function change(k: number, run: () => void) {
      if (!writable) throw new Error('Read-only transaction')
      written.push(k)
      return request(run)
    }
    const store = {
      count: () => request(() => rows.size),
      get: (k: number) => request(() => structuredClone(rows.get(k))),
      put: (value: unknown, k: number) => { const copy = structuredClone(value); return change(k, () => rows.set(k, copy)) },
      delete: (k: number) => change(k, () => rows.delete(k)),
    }
    const tx = { objectStore: () => store, abort() { aborted = true }, error: new Error('Aborted'), oncomplete: () => {}, onabort: () => {} }
    this.last = this.last.then(async () => {
      rows = new Map(this.rows)
      for (let next; !aborted && (next = requests.shift());) {
        await Promise.resolve()
        next.result = next.run()
        next.onsuccess?.()
      }
      if (writable && full) aborted = true
      if (!aborted && writable) {
        this.rows = rows
        this.writes.push(...written)
      }
      if (aborted) tx.onabort(); else tx.oncomplete()
    })
    return tx
  }

  get ids() { return (this.rows.get(0) as { ids: number[] }).ids }
  get sessions() { return this.ids.map(id => this.rows.get(id) as Entry) }
  titled(title: string) { return this.sessions.find(entry => entry.title === title) }
}

// One at a time, or a tab opened meanwhile would put back the wrong globals.
let opening: Promise<unknown> = Promise.resolve()
function withStorage<T>(disk: Disk, storage: { open?: number; old?: string }, run: () => Promise<T>) {
  const result = opening.then(() => replaceStorage(disk, storage, run))
  opening = result.catch(() => {})
  return result
}
async function replaceStorage<T>(disk: Disk, storage: { open?: number; old?: string }, run: () => Promise<T>) {
  const globals = {
    indexedDB: { open() {
      const request = { result: disk.connect(), onsuccess: () => {} }
      queueMicrotask(() => request.onsuccess())
      return request
    } },
    localStorage: { getItem: (name: string) => name === key ? storage.old ?? null : null },
    sessionStorage: { getItem: () => storage.open ?? null },
  }
  const previous = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true })
  try { return await run() } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
}

class Tab extends LibraryTab {
  constructor(public disk: Disk, store: SessionStore) {
    super(store.library)
    this.inUse = true
    this.open(store)
  }
  static async start(disk: Disk, open?: number) { return new Tab(disk, await withStorage(disk, { open }, () => openSessions())) }
  get active() { return this.library.active }
  get titles() { return entriesOf(this.library).map(entry => entry.title) }
  named(title: string) { return entriesOf(this.library).find(entry => entry.title === title)! }

  // Fails like the app does, with the warning it shows.
  async done(saved: Promise<boolean>) { if (!await saved) throw new Error(this.warning) }
  save(next: Library) { return this.done(this.apply(this.library, next)) }
  change(changes: Partial<Session>) { return this.done(this.edit(editSession(this.library, changes))) }
  mark(hz: number) {
    const { session } = this.active, { marks } = session
    return this.change(remember(session, marks.length, [...marks, { lo: hz, hi: hz * 1.1, db: -3, pass: 1, excluded: false }]))
  }
}

const spots = ({ session }: Entry) => session.marks.map(mark => mark.lo)

// Two sessions, one tab on each.
async function twoTabs() {
  const disk = new Disk()
  const first = await Tab.start(disk)
  await first.save(renameSession(first.library, first.active.id, 'One'))
  await first.mark(1000)
  const second = await Tab.start(disk)
  await second.save(newSession(second.library, 'Two'))
  await second.mark(2000)
  return { disk, first, second }
}

// The save of the version before tabs could share a library.
function previousVersion(disk: Disk) {
  const db = disk.connect()
  let { revision } = disk.rows.get(0) as { revision: number }
  let saved = disk.sessions.map(entry => ({ ...entry, session: decodeSession(structuredClone(entry.session)) }))
  return {
    library: { active: saved[0], others: saved.slice(1) } as Library,
    save: (next: Library) => new Promise<void>((resolve, reject) => {
      const tx = db.transaction('sessions', 'readwrite'), store = tx.objectStore('sessions'), read = store.get(0)
      const entries = entriesOf(next)
      tx.onabort = () => reject(new Error(stale))
      tx.oncomplete = () => { saved = entries; revision++; resolve() }
      read.onsuccess = () => {
        if (read.result?.revision !== revision) return tx.abort()
        const existing = new Map(saved.map(entry => [entry.id, entry]))
        for (const entry of entries) {
          if (existing.get(entry.id) !== entry) store.put(versionedEntry(entry), entry.id)
          existing.delete(entry.id)
        }
        for (const id of existing.keys()) store.delete(id)
        store.put({ revision: revision + 1, ids: entries.map(entry => entry.id) }, 0)
      }
    }),
  }
}

test('tabs with different sessions open both keep saving and see each other’s work', async () => {
  const { disk, first, second } = await twoTabs()
  for (let i = 1; i < 4; i++) {
    await first.mark(1000 + i)
    await second.mark(2000 + i)
  }
  expect(spots(disk.titled('One')!)).toEqual([1000, 1001, 1002, 1003])
  expect(spots(disk.titled('Two')!)).toEqual([2000, 2001, 2002, 2003])
  expect(second.titles).toEqual(['Two', 'One'])
  expect(spots(second.named('One'))).toEqual([1000, 1001, 1002, 1003])
  expect(spots(first.named('Two'))).toEqual([2000, 2001, 2002])
  await first.sync()
  expect(spots(first.named('Two'))).toEqual([2000, 2001, 2002, 2003])
  expect(first.warning ?? second.warning).toBeUndefined()
})

test('only edited sessions are written, and looking for changes keeps everything else as it was', async () => {
  const { disk, first, second } = await twoTabs()
  await first.sync()
  const { library } = first, [two] = library.others
  disk.writes = []
  await second.mark(2001)
  await first.mark(1001)
  expect(disk.writes).toEqual([second.active.id, 0, first.active.id, 0])
  await second.sync()
  const before = first.library
  await first.sync()
  expect(first.library).toBe(before)
  expect(first.library.others[0]).not.toBe(two)
  await second.save(renameSession(second.library, second.active.id, 'Zwei'))
  const { session } = first.active
  await first.sync()
  expect(first.active.session).toBe(session)
  expect(first.titles).toEqual(['One', 'Zwei'])
})

test('edits made in both tabs at the same moment are all saved', async () => {
  const { disk, first, second } = await twoTabs()
  await Promise.all([first.mark(1001), second.mark(2001), first.mark(1002), second.mark(2002)])
  await Promise.all([second.mark(2003), first.mark(1003)])
  expect(spots(disk.titled('One')!)).toEqual([1000, 1001, 1002, 1003])
  expect(spots(disk.titled('Two')!)).toEqual([2000, 2001, 2002, 2003])
})

test('a full tuning isn’t mistaken for a change when it’s read back', async () => {
  const { disk, first, second } = await twoTabs()
  await first.change({
    originalEQ: { name: 'old.txt', base: focusDirection('low', 1) }, upperHz: 14000, balanceEnd: 2, finishedEarly: true, sharedManual: undefined, resume: undefined,
    choices: [{ direction: focusDirection('low', 1), value: -0.5 }, { direction: focusDirection('mid', 2), value: 0.25, balance: { version: 3, tracks: [1, 'tab'] } }],
    manual: [{ type: 'PK', freq: 1234.56789, gain: -0, q: 0.70710678, enabled: true }],
    reviews: [{ indices: [0], strength: 0.5, after: 1, guided: false }],
  })
  await second.sync()
  // Another tab that opened it has the decoded copy, and so has this one after a reload.
  const reloaded = await Tab.start(disk, first.active.id)
  const kept = new Map([reloaded, first].map(tab => [tab, tab.active]))
  await second.mark(2001)
  const row = disk.titled('One')
  await reloaded.sync()
  await second.mark(2002)
  expect(disk.titled('One')).toBe(row!)
  for (const tab of [reloaded, first]) {
    await tab.sync()
    expect(entriesOf(tab.library).find(entry => entry.title === 'One')).toBe(kept.get(tab)!)
  }
  await first.change({ upperHz: 15000 })
  expect(disk.titled('One')!.session).toMatchObject({ upperHz: 15000, manual: [{ freq: 1234.56789 }] })
})

test('the same session edited in both tabs is a conflict that keeps both versions until the user decides', async () => {
  const { disk, first } = await twoTabs()
  const second = await Tab.start(disk, first.active.id)
  expect(second.active.title).toBe('One')
  await second.mark(1111)
  const rows = new Map(disk.rows)
  await expect(first.mark(1222)).rejects.toThrow(stale)
  await expect(first.mark(1333)).rejects.toThrow(stale)
  expect(disk.rows).toEqual(rows)
  expect(spots(first.active)).toEqual([1000, 1222, 1333])
  // Nothing else is hidden behind the conflict: a visit doesn't replace unsaved work.
  await first.sync()
  expect(spots(first.active)).toEqual([1000, 1222, 1333])
  // Undoing it all leaves nothing to lose, so saving works again.
  await expect(first.change(undo(first.active.session))).rejects.toThrow(stale)
  await first.change(undo(first.active.session))
  expect(first.warning).toBeUndefined()
  expect(spots(disk.titled('One')!)).toEqual([1000, 1111])
})

test('an unedited tab keeps what’s on screen, and gets the new version by switching or reloading', async () => {
  const { disk, first } = await twoTabs()
  const second = await Tab.start(disk, first.active.id)
  await second.mark(1111)
  await first.sync()
  expect(spots(first.active)).toEqual([1000])
  const one = first.active.id
  await first.save(switchSession(first.library, first.named('Two')))
  expect(spots(first.named('One'))).toEqual([1000, 1111])
  await first.save(switchSession(first.library, first.named('One')))
  await first.mark(1222)
  expect(spots(disk.titled('One')!)).toEqual([1000, 1111, 1222])
  expect(spots((await Tab.start(disk, one)).active)).toEqual([1000, 1111, 1222])

  // Until the studio opens, there's nothing on screen to keep.
  second.inUse = false
  await second.sync()
  expect(spots(second.active)).toEqual([1000, 1111, 1222])
})

test('changing the step is never a conflict and never overwrites work', async () => {
  const { disk, first } = await twoTabs()
  const second = await Tab.start(disk, first.active.id)
  await second.change({ resume: 'Balance' })
  await first.mark(1001)
  expect(disk.titled('One')!.session).toMatchObject({ marks: [{ lo: 1000 }, { lo: 1001 }] })
  await second.change({ resume: 'Compare' })
  await second.change({ resume: 'Export' })
  expect(spots(disk.titled('One')!)).toEqual([1000, 1001])
  expect(spots(second.active)).toEqual([1000])
  await second.sync()
  await second.change({ resume: 'Balance' })
  expect([second.warning, second.unsaved]).toEqual([undefined, false])
  await expect(second.mark(1002)).rejects.toThrow(stale)

  // With the same tuning in both, the last step wins.
  const third = await Tab.start(disk, first.active.id)
  await third.change({ resume: 'Balance' })
  await first.change({ resume: 'Fine tune' })
  expect(disk.titled('One')!.session.resume).toBe('Fine tune')
  expect(first.warning ?? third.warning).toBeUndefined()
})

test('a rename in one tab and an edit in the other are both kept', async () => {
  const { disk, first, second } = await twoTabs()
  await second.save(renameSession(second.library, first.active.id, 'Uno'))
  await first.mark(1001)
  expect(first.active.title).toBe('Uno')
  await first.save(renameSession(first.library, second.active.id, 'Dos'))
  await second.mark(2001)
  expect(second.active.title).toBe('Dos')
  expect(disk.sessions.map(entry => [entry.title, spots(entry)])).toEqual([['Dos', [2000, 2001]], ['Uno', [1000, 1001]]])
})

test('sessions created in both tabs at once get their own ids and names', async () => {
  const { disk, first, second } = await twoTabs()
  await Promise.all([first.save(newSession(first.library, 'New')), second.save(newSession(second.library, 'New'))])
  expect(disk.sessions.map(entry => entry.title).sort()).toEqual(['New', 'New (2)', 'One', 'Two'])
  await Promise.all([first.mark(3000), second.mark(4000)])
  await Promise.all([first.sync(), second.sync()])
  expect(first.active.title).toBe('New')
  expect(second.active.title).toBe('New (2)')
  expect(spots(second.named('New'))).toEqual([3000])
  expect(spots(first.named('New (2)'))).toEqual([4000])
  // Copies share a suggested name too.
  await Promise.all([first.save(duplicate(switchSession(first.library, first.named('One')))), second.save(duplicate(switchSession(second.library, second.named('One'))))])
  await first.sync()
  expect(first.titles.toSorted()).toEqual(['New', 'New (2)', 'One', 'One · Copy', 'One · Copy (2)', 'Two'])
})

test('a deleted session comes back only if the tab that has it open changes it', async () => {
  const { disk, first, second } = await twoTabs()
  const one = first.active.id
  await second.sync()
  await second.save(deleteSession(second.library, one))
  await first.change({ resume: 'Balance' })
  expect(disk.ids).toEqual([second.active.id])
  expect(first.active.title).toBe('One')
  expect(first.warning).toBeUndefined()
  await second.sync()
  expect(second.titles).toEqual(['Two'])
  // Meanwhile another session takes the name.
  await second.save(newSession(second.library, 'One'))
  await first.sync()
  expect(first.titles).toEqual(['One (2)', 'One', 'Two'])
  await first.mark(1001)
  expect(first.active.title).toBe('One (2)')
  expect(disk.ids[0]).toBe(one)
  expect(spots(disk.titled('One (2)')!)).toEqual([1000, 1001])
  expect(disk.sessions).toHaveLength(3)
})

test('deleting a session another tab has just changed keeps it, and deleting everything never empties the library', async () => {
  const { disk, first, second } = await twoTabs()
  await first.sync()
  await second.mark(2001)
  await first.save(deleteSession(first.library, second.active.id))
  expect(spots(first.named('Two'))).toEqual([2000, 2001])
  await first.save(deleteSession(first.library, second.active.id))
  expect(disk.sessions.map(entry => entry.title)).toEqual(['One'])

  // Each deletes the one the other has open.
  const both = await twoTabs()
  await both.first.sync()
  await Promise.all([
    both.first.save(deleteSession(both.first.library, both.second.active.id)),
    both.second.save(deleteSession(both.second.library, both.first.active.id)),
  ])
  expect(both.disk.sessions.map(entry => entry.title)).toEqual(['Two'])
  expect((await Tab.start(both.disk)).store.warning).toBeUndefined()
  await both.first.mark(1001)
  expect(both.disk.sessions.map(entry => entry.title).sort()).toEqual(['One', 'Two'])

  // Deleting the last one makes an empty one that isn't mistaken for it.
  const last = await Tab.start(disk), other = await Tab.start(disk)
  await last.save(deleteSession(last.library, last.active.id))
  await other.mark(1002)
  expect(disk.sessions.map(entry => [entry.title, spots(entry)])).toEqual([['One', [1000, 1002]], ['Aria', []]])
})

test('a reload keeps the tab’s own session, and a new tab opens the one saved last', async () => {
  const { disk, first, second } = await twoTabs()
  await first.sync()
  const rows = new Map(disk.rows)
  expect((await Tab.start(disk, first.active.id)).titles).toEqual(['One', 'Two'])
  expect((await Tab.start(disk)).titles).toEqual(['Two', 'One'])
  expect(disk.rows).toEqual(rows)
  await first.change({ resume: 'Balance' })
  expect((await Tab.start(disk)).active.title).toBe('One')
  const reloaded = await Tab.start(disk, second.active.id)
  await reloaded.mark(2001)
  await first.mark(1001)
  expect((await Tab.start(disk, 12345)).titles).toEqual(['One', 'Two'])
  expect(disk.sessions.map(spots)).toEqual([[1000, 1001], [2000, 2001]])
})

test('a tab still running the previous version is protected and protects the others', async () => {
  // It saves first. The new version reads that like any other change.
  const { disk, first, second } = await twoTabs()
  const old = previousVersion(disk)
  expect(old.library.active.title).toBe('Two')
  await old.save(editSession(old.library, { upperHz: 15000 }))
  await first.mark(1001)
  expect(disk.titled('Two')!.session.upperHz).toBe(15000)
  expect(first.named('Two').session.upperHz).toBe(15000)
  await expect(second.mark(2001)).rejects.toThrow(stale)
  // Then it's behind, and stops as it always has.
  const rows = new Map(disk.rows)
  await expect(old.save(editSession(old.library, { upperHz: 16000 }))).rejects.toThrow(stale)
  expect(disk.rows).toEqual(rows)
  expect(Object.keys(disk.rows.get(0) as object)).toEqual(['revision', 'ids'])
  // Reloaded, the previous version reads and adds to what the new one wrote.
  const again = previousVersion(disk)
  const id = Math.max(...disk.ids) + 1
  await again.save({ active: { id, title: 'Old', session: fresh() }, others: entriesOf(again.library) })
  await first.mark(1002)
  expect(first.titles).toEqual(['One', 'Old', 'Two'])
})

test('edits and new sessions made while opening join sessions another tab saved meanwhile', async () => {
  const { disk, first, second } = await twoTabs()
  let draft!: Library
  const store = await withStorage(disk, { open: first.active.id }, () => openSessions(library => { draft = library }))
  await second.mark(2001)
  await second.save(newSession(second.library, 'Three'))
  const tab = new LibraryTab(draft)
  void tab.edit(editSession(tab.library, { upperHz: 14000 }))
  void tab.edit(newSession(tab.library, 'Three'))
  tab.open(store)
  await tab.edit(editSession(tab.library, { upperHz: 9000 }))
  expect(entriesOf(tab.library).map(entry => entry.title)).toEqual(['Three (2)', 'Three', 'One', 'Two'])
  expect(disk.titled('One')!.session.upperHz).toBe(14000)
  expect(spots(disk.titled('Two')!)).toEqual([2000, 2001])
})

test('two tabs opened on a first visit share the first session', async () => {
  const disk = new Disk()
  const [first, second] = await withStorage(disk, {}, () => Promise.all([openSessions(), openSessions()]))
  expect(first.warning ?? second.warning).toBeUndefined()
  expect(second.library).toEqual(first.library)
  expect(disk.ids).toEqual([1])
})

test('packed rows from an earlier build are repaired by whichever tab saves, without a conflict', async () => {
  const { disk, first, second } = await twoTabs()
  const base = focusDirection('mid', 2)
  const one = disk.rows.get(first.active.id) as Entry, index = disk.rows.get(0) as { revision: number }
  disk.rows.set(first.active.id, { ...one, session: { ...one.session, base: Float64Array.from(base) } })
  disk.rows.set(0, { ...index, revision: index.revision + 1 })
  await second.mark(2001)
  expect(second.named('One').session.base).toEqual(base)
  expect(disk.titled('One')!.session.base).toEqual(base)
  const [left, right] = await withStorage(disk, {}, () => Promise.all([openSessions(), openSessions()]))
  expect(left.warning ?? right.warning).toBeUndefined()
})

test('a full disk loses nothing in either tab, and the next save includes what failed', async () => {
  const { disk, first, second } = await twoTabs()
  const rows = new Map(disk.rows)
  disk.full = true
  await expect(first.mark(1001)).rejects.toThrow(writeFailed)
  expect(disk.rows).toEqual(rows)
  disk.full = false
  await second.mark(2001)
  await first.sync() // Its unsaved mark stays.
  expect(spots(first.active)).toEqual([1000, 1001])
  await first.mark(1002)
  expect(disk.sessions.map(spots)).toEqual([[1000, 1001, 1002], [2000, 2001]])
  expect(spots(first.named('Two'))).toEqual([2000, 2001])
})

test('undo works across saves from another tab', async () => {
  const { disk, first, second } = await twoTabs()
  await first.mark(1001)
  await second.mark(2001)
  await first.change(undo(first.active.session))
  await first.change(undo(first.active.session))
  expect(spots(disk.titled('One')!)).toEqual([])
  expect(spots(disk.titled('Two')!)).toEqual([2000, 2001])
})

test('an unreadable session from another tab stops saving instead of being dropped', async () => {
  const { disk, first, second } = await twoTabs()
  const two = disk.rows.get(second.active.id) as Entry, index = disk.rows.get(0) as { revision: number }
  disk.rows.set(second.active.id, { ...two, session: { ...two.session, version: 9 } })
  disk.rows.set(0, { ...index, revision: index.revision + 1 })
  const rows = new Map(disk.rows)
  await first.sync()
  expect(first.titles).toEqual(['One'])
  await expect(first.mark(1001)).rejects.toThrow(stale)
  expect(disk.rows).toEqual(rows)
})

test('a change made from an outdated list keeps what other tabs added since', async () => {
  const { first, second } = await twoTabs()
  await first.sync()
  const before = first.library
  await second.mark(2001)
  await second.save(newSession(second.library, 'Three'))
  await first.sync()
  // An imported file or a slow click still refers to the list from before.
  const next = rebase(before, switchSession(before, before.others[0]), first.library)
  expect(spots(next.active)).toEqual([2000, 2001])
  await first.save(next)
  expect(first.titles).toEqual(['Two', 'Three', 'One'])
})

test('switching while another tab’s work is still being looked up opens the newest tuning', async () => {
  const { first, second } = await twoTabs()
  await first.sync()
  await second.mark(2001)
  let opened: number[] = []
  const looking = first.sync()
  await Promise.all([looking, first.apply(first.library, switchSession(first.library, first.named('Two')), () => { opened = spots(first.active) })])
  expect(opened).toEqual([2000, 2001])
  expect(first.warning).toBeUndefined()
  await first.mark(2002)
})

test('a switch with an edit waiting behind it opens the newest tuning, and the edit is checked on its own', async () => {
  for (const conflict of [false, true]) {
    const { disk, first, second } = await twoTabs()
    await first.sync()
    await second.mark(2001)
    if (conflict) await (await Tab.start(disk, first.active.id)).mark(1111)
    let opened: number[] = []
    const switching = first.apply(first.library, switchSession(first.library, first.named('Two')), () => { opened = spots(first.active) })
    await Promise.resolve()
    await Promise.resolve()
    const edit = first.edit(editSession(first.library, { upperHz: 9000 }))
    expect(await Promise.all([switching, edit])).toEqual([true, !conflict])
    expect(opened).toEqual([2000, 2001])
    expect(first.active.title).toBe('Two')
    expect(first.named('One').session.upperHz).toBe(9000)
    expect(first.warning).toBe(conflict ? stale : undefined)
    expect(spots(disk.titled('One')!)).toEqual(conflict ? [1000, 1111] : [1000])
    if (!conflict) await first.mark(2002)
  }
})

test('settings changed in an open dialog never replace what another tab saved meanwhile', async () => {
  const { disk, first } = await twoTabs()
  const second = await Tab.start(disk, first.active.id)
  const { settings, upperHz } = first.active.session // What the dialog starts with.
  await second.change({ upperHz: 15000 })
  await first.sync()
  await expect(first.change({ settings: { ...settings, delay: 330 }, upperHz })).rejects.toThrow(stale)
  expect(disk.titled('One')!.session).toMatchObject({ upperHz: 15000, settings: { delay: 190 } })
  expect(first.active.session.settings.delay).toBe(330)
})

test('only a tuning that’s in storage counts as stored', async () => {
  const { disk, first, second } = await twoTabs()
  await second.sync()
  expect(first.stored).toBe(true)
  await first.change({ resume: 'Export' })
  expect(first.stored).toBe(true)
  const copy = await Tab.start(disk, first.active.id)
  await copy.change({ resume: 'Balance' })
  await first.sync()
  expect(first.stored).toBe(true) // Only the step differs.
  await second.save(deleteSession(second.library, first.active.id))
  await second.save(newSession(second.library, 'One'))
  await first.sync()
  expect([first.active.title, first.stored]).toEqual(['One (2)', false])
  await first.mark(1001)
  expect(first.stored).toBe(true)
  await (await Tab.start(disk, first.active.id)).mark(1002)
  await first.sync()
  expect(first.stored).toBe(false)
  disk.full = true
  await expect(second.mark(2001)).rejects.toThrow(writeFailed)
  expect(second.stored).toBe(false)
})

test('a Delete question closes when another tab changes that tuning, and stays for any other session', async () => {
  const { first, second } = await twoTabs()
  await first.sync()
  const [one, two] = [first.named('One'), first.named('Two')].map(({ id, session }) => ({ kind: 'delete' as const, id, session }))
  const asked = (form: typeof one) => stillAsked(form, entriesOf(first.library))
  await second.mark(2001)
  await first.sync()
  expect(asked(two)).toBeUndefined()
  expect(asked(one)).toBe(one)
  const rename = { ...two, kind: 'rename' as const }
  expect(stillAsked(rename, entriesOf(first.library))).toBe(rename)
  // Asked again, it's about what the user now sees.
  const again = { ...two, session: first.named('Two').session }
  await second.save(renameSession(second.library, second.active.id, 'Two'))
  await first.sync()
  expect(asked(again)).toBe(again)
  await first.save(deleteSession(first.library, two.id))
  expect(stillAsked(rename, entriesOf(first.library))).toBeUndefined()
})

test('a rename survives a deletion in another tab, whichever comes first', async () => {
  for (const renamedFirst of [true, false]) {
    const { disk, first, second } = await twoTabs()
    await first.sync()
    const { id } = second.active
    const rename = () => second.save(renameSession(second.library, id, 'Kept')), remove = () => first.save(deleteSession(first.library, id))
    for (const run of renamedFirst ? [rename, remove] : [remove, rename]) await run()
    expect(spots(disk.titled('Kept')!)).toEqual([2000])
  }
})

test('a session changed by another tab while packed rows are repaired opens with that change', async () => {
  const { disk, first, second } = await twoTabs()
  const two = disk.rows.get(second.active.id) as Entry, index = disk.rows.get(0) as { revision: number }
  disk.rows.set(two.id, { ...two, session: { ...two.session, base: Float64Array.from(focusDirection('mid', 1)) } })
  disk.rows.set(0, { ...index, revision: index.revision + 1 })
  let tab!: LibraryTab, other!: Promise<void>
  const store = await withStorage(disk, { open: first.active.id }, () => openSessions(library => {
    tab = new LibraryTab(library)
    other = first.mark(1001) // After the first read, before the repair.
  }))
  await other
  tab.open(store)
  expect(spots(tab.library.active)).toEqual([1000, 1001])
  expect(await tab.edit(editSession(tab.library, { upperHz: 9000 }))).toBe(true)
  expect(disk.titled('One')!.session).toMatchObject({ upperHz: 9000, marks: [{ lo: 1000 }, { lo: 1001 }] })
})

test('no order of saves, failures and visits in three tabs loses an accepted mark', async () => {
  let state = 7
  const random = (n: number) => { state = state * 48271 % 0x7fffffff; return state % n }
  let conflicts = 0
  for (let round = 0; round < 40; round++) {
    const { disk, first, second } = await twoTabs()
    const tabs = [first, second, await Tab.start(disk, [undefined, first.active.id][round % 2])]
    const accepted = new Map<number, Set<number>>() // Marks that must be in each session.
    let hz = 5000
    async function act(at: number) {
      const tab = tabs[at], { active, library } = tab
      tab.inUse = random(4) > 0
      const entries = entriesOf(library), target = entries[random(entries.length)]
      const action = random(12)
      try {
        if (action < 5) {
          const added = Array.from({ length: 1 + random(3) }, () => hz++)
          await Promise.all(added.map(mark => tab.mark(mark)))
          accepted.set(active.id, new Set([...accepted.get(active.id) ?? [], ...added]))
        } else if (action === 5) await tab.change({ resume: (['Sweep', 'Balance', 'Export'] as const)[random(3)] })
        else if (action === 6) {
          const mark = hz++, [added] = await Promise.all([tab.apply(library, newSession(library, 'New')), tab.mark(mark)])
          accepted.set(active.id, new Set([...accepted.get(active.id) ?? [], mark]))
          if (added) expect(tab.titles.some(title => title.startsWith('New'))).toBe(true)
        }
        else if (action === 7 || action === 8) {
          const change = action === 8 ? renameSession(library, target.id, `Name ${hz++}`) : target === active ? duplicate(library) : switchSession(library, target)
          const saved = tab.save(change)
          for (let i = random(4); i; i--) await Promise.resolve()
          const { id } = tab.active, mark = hz++
          const [listed, marked] = await Promise.allSettled([saved, tab.mark(mark)])
          if (marked.status === 'fulfilled') accepted.set(id, new Set([...accepted.get(id) ?? [], mark]))
          for (const result of [listed, marked]) if (result.status === 'rejected') throw result.reason
        }
        else if (action === 9 && target !== active) {
          // The user deleted what they saw. Anything newer has to survive.
          const seen = spots(target)
          for (const mark of seen) accepted.get(target.id)?.delete(mark)
          await tab.save(deleteSession(library, target.id))
        } else if (action === 10) disk.full = !disk.full && !random(3)
        else await tab.sync()
      } catch (error) {
        const { message } = error as Error
        if (message !== writeFailed) expect(message).toBe(stale)
        if (message === stale) { conflicts++; tabs[at] = await Tab.start(disk, active.id) } // The user reloads.
      }
    }
    for (let step = 0; step < 25; step++) {
      await Promise.all(tabs.map((_, at) => act(at)))
      for (const [id, marks] of accepted) {
        const stored = disk.rows.get(id) as Entry | undefined
        for (const mark of marks) expect(stored && spots(stored)).toContain(mark)
      }
      expect(disk.rows.size).toBe(disk.ids.length + 1)
      expect(new Set(disk.sessions.map(entry => entry.title)).size).toBe(disk.ids.length)
    }
    expect((await Tab.start(disk)).store.warning).toBeUndefined()
  }
  expect(conflicts).toBeGreaterThan(0)
})
