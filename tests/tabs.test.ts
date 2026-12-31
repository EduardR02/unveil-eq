import { expect, test } from 'bun:test'
import { focusDirection } from '../src/inference'
import { decodeSession, fresh, key, type Session } from '../src/session'
import { deleteSession, duplicate, editSession, entriesOf, finishOpening, initialLibrary, newSession, rebase, renameSession, switchSession, versionedEntry, type Entry, type Library } from '../src/sessions'
import { coalesceSave, openSessions, stale, writeFailed, type SessionStore } from '../src/sessionStore'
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

async function withStorage<T>(disk: Disk, storage: { open?: number; old?: string }, run: () => Promise<T>) {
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

// What the app does around the store.
class Tab {
  conflict = false
  private saving = 0
  private enqueue: (next: Library, mode?: 'edit' | 'transaction') => Promise<Library>
  constructor(public store: SessionStore, public library = store.library) { this.enqueue = coalesceSave(store.save!) }
  static async open(disk: Disk, open?: number) { return new Tab(await withStorage(disk, { open }, () => openSessions())) }
  get active() { return this.library.active }
  get titles() { return entriesOf(this.library).map(entry => entry.title) }
  named(title: string) { return entriesOf(this.library).find(entry => entry.title === title)! }

  adopt() {
    const adopted = this.saving ? undefined : this.store.adopt!(this.library)
    if (adopted) ({ library: this.library, conflict: this.conflict } = adopted)
  }
  async save(next: Library, mode?: 'transaction') {
    this.library = next
    this.saving++
    await this.enqueue(next, mode).finally(() => { this.saving-- })
    this.adopt()
  }
  edit(changes: Partial<Session>) { return this.save(editSession(this.library, changes)) }
  mark(hz: number) {
    const { session } = this.active, { marks } = session
    return this.edit(remember(session, marks.length, [...marks, { lo: hz, hi: hz * 1.1, db: -3, pass: 1, excluded: false }]))
  }
  async visit() { await this.store.refresh!(); this.adopt() }
}

const spots = ({ session }: Entry) => session.marks.map(mark => mark.lo)

// Two sessions, one tab on each.
async function twoTabs() {
  const disk = new Disk()
  const first = await Tab.open(disk)
  await first.save(renameSession(first.library, first.active.id, 'One'))
  await first.mark(1000)
  const second = await Tab.open(disk)
  await second.save(newSession(second.library, 'Two'), 'transaction')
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
  await first.visit()
  expect(spots(first.named('Two'))).toEqual([2000, 2001, 2002, 2003])
  expect(first.conflict || second.conflict).toBe(false)
})

test('only edited sessions are written, and looking for changes keeps everything else as it was', async () => {
  const { disk, first, second } = await twoTabs()
  await first.visit()
  const { library } = first, [two] = library.others
  disk.writes = []
  await second.mark(2001)
  await first.mark(1001)
  expect(disk.writes).toEqual([second.active.id, 0, first.active.id, 0])
  await second.visit()
  const before = first.library
  await first.visit()
  expect(first.library).toBe(before)
  expect(first.library.others[0]).not.toBe(two)
  await second.save(renameSession(second.library, second.active.id, 'Zwei'))
  const { session } = first.active
  await first.visit()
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
  await first.edit({
    originalEQ: { name: 'old.txt', base: focusDirection('low', 1) }, upperHz: 14000, balanceEnd: 2, finishedEarly: true, sharedManual: undefined, resume: undefined,
    choices: [{ direction: focusDirection('low', 1), value: -0.5 }, { direction: focusDirection('mid', 2), value: 0.25, balance: { version: 3, tracks: [1, 'tab'] } }],
    manual: [{ type: 'PK', freq: 1234.56789, gain: -0, q: 0.70710678, enabled: true }],
    reviews: [{ indices: [0], strength: 0.5, after: 1, guided: false }],
  })
  await second.visit()
  // Another tab that opened it has the decoded copy, and so has this one after a reload.
  const reloaded = await Tab.open(disk, first.active.id)
  await second.mark(2001)
  const row = disk.titled('One')
  await reloaded.visit()
  await second.mark(2002)
  expect(disk.titled('One')).toBe(row!)
  for (const tab of [reloaded, first]) {
    await tab.visit()
    expect(tab.conflict).toBe(false)
  }
  await first.edit({ upperHz: 15000 })
  expect(disk.titled('One')!.session).toMatchObject({ upperHz: 15000, manual: [{ freq: 1234.56789 }] })
})

test('the same session edited in both tabs is a conflict that keeps both versions until the user decides', async () => {
  const { disk, first } = await twoTabs()
  const second = await Tab.open(disk, first.active.id)
  expect(second.active.title).toBe('One')
  await second.mark(1111)
  const rows = new Map(disk.rows)
  await expect(first.mark(1222)).rejects.toThrow(stale)
  await expect(first.mark(1333)).rejects.toThrow(stale)
  expect(disk.rows).toEqual(rows)
  expect(spots(first.active)).toEqual([1000, 1222, 1333])
  // Nothing else is hidden behind the conflict: a visit doesn't replace unsaved work.
  await first.visit()
  expect(spots(first.active)).toEqual([1000, 1222, 1333])
  // Undoing it all leaves nothing to lose, so saving works again.
  await expect(first.edit(undo(first.active.session))).rejects.toThrow(stale)
  await first.edit(undo(first.active.session))
  expect(first.conflict).toBe(true)
  expect(spots(disk.titled('One')!)).toEqual([1000, 1111])
})

test('an unedited tab is told before its work is lost, and gets the new version by switching or reloading', async () => {
  const { disk, first } = await twoTabs()
  const second = await Tab.open(disk, first.active.id)
  await second.mark(1111)
  await first.visit()
  expect(first.conflict).toBe(true)
  expect(spots(first.active)).toEqual([1000]) // What's on screen doesn't change underneath the user.
  const one = first.active.id
  await first.save(switchSession(first.library, first.named('Two')), 'transaction')
  expect(first.conflict).toBe(false)
  expect(spots(first.named('One'))).toEqual([1000, 1111])
  await first.save(switchSession(first.library, first.named('One')), 'transaction')
  await first.mark(1222)
  expect(spots(disk.titled('One')!)).toEqual([1000, 1111, 1222])
  expect(spots((await Tab.open(disk, one)).active)).toEqual([1000, 1111, 1222])
})

test('changing the step is never a conflict and never overwrites work', async () => {
  const { disk, first } = await twoTabs()
  const second = await Tab.open(disk, first.active.id)
  await second.edit({ resume: 'Balance' })
  await first.mark(1001)
  expect(disk.titled('One')!.session).toMatchObject({ marks: [{ lo: 1000 }, { lo: 1001 }] })
  await second.edit({ resume: 'Compare' })
  await second.edit({ resume: 'Export' })
  expect(spots(disk.titled('One')!)).toEqual([1000, 1001])
  expect(spots(second.active)).toEqual([1000])
  await expect(second.mark(1002)).rejects.toThrow(stale)

  // With the same tuning in both, the last step wins.
  const third = await Tab.open(disk, first.active.id)
  await third.edit({ resume: 'Balance' })
  await first.edit({ resume: 'Fine tune' })
  expect(disk.titled('One')!.session.resume).toBe('Fine tune')
  expect(first.conflict || third.conflict).toBe(false)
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
  await Promise.all([first.save(newSession(first.library, 'New'), 'transaction'), second.save(newSession(second.library, 'New'), 'transaction')])
  expect(disk.sessions.map(entry => entry.title).sort()).toEqual(['New', 'New (2)', 'One', 'Two'])
  await Promise.all([first.mark(3000), second.mark(4000)])
  await Promise.all([first.visit(), second.visit()])
  expect(first.active.title).toBe('New')
  expect(second.active.title).toBe('New (2)')
  expect(spots(second.named('New'))).toEqual([3000])
  expect(spots(first.named('New (2)'))).toEqual([4000])
  // Copies share a suggested name too.
  await Promise.all([first.save(duplicate(switchSession(first.library, first.named('One')))), second.save(duplicate(switchSession(second.library, second.named('One'))))])
  await first.visit()
  expect(first.titles.toSorted()).toEqual(['New', 'New (2)', 'One', 'One · Copy', 'One · Copy (2)', 'Two'])
})

test('a deleted session comes back only if the tab that has it open changes it', async () => {
  const { disk, first, second } = await twoTabs()
  const one = first.active.id
  await second.visit()
  await second.save(deleteSession(second.library, one), 'transaction')
  await first.edit({ resume: 'Balance' })
  expect(disk.ids).toEqual([second.active.id])
  expect(first.active.title).toBe('One')
  expect(first.conflict).toBe(false)
  await second.visit()
  expect(second.titles).toEqual(['Two'])
  // Meanwhile another session takes the name.
  await second.save(newSession(second.library, 'One'), 'transaction')
  await first.mark(1001)
  expect(first.active.title).toBe('One (2)')
  expect(disk.ids[0]).toBe(one)
  expect(spots(disk.titled('One (2)')!)).toEqual([1000, 1001])
  expect(disk.sessions).toHaveLength(3)
})

test('deleting a session another tab has just changed keeps it, and deleting everything never empties the library', async () => {
  const { disk, first, second } = await twoTabs()
  await first.visit()
  await second.mark(2001)
  await first.save(deleteSession(first.library, second.active.id), 'transaction')
  expect(spots(first.named('Two'))).toEqual([2000, 2001])
  await first.save(deleteSession(first.library, second.active.id), 'transaction')
  expect(disk.sessions.map(entry => entry.title)).toEqual(['One'])

  // Each deletes the one the other has open.
  const both = await twoTabs()
  await both.first.visit()
  await Promise.all([
    both.first.save(deleteSession(both.first.library, both.second.active.id), 'transaction'),
    both.second.save(deleteSession(both.second.library, both.first.active.id), 'transaction'),
  ])
  expect(both.disk.sessions.map(entry => entry.title)).toEqual(['Two'])
  expect((await Tab.open(both.disk)).store.warning).toBeUndefined()
  await both.first.mark(1001)
  expect(both.disk.sessions.map(entry => entry.title).sort()).toEqual(['One', 'Two'])

  // Deleting the last one makes an empty one that isn't mistaken for it.
  const last = await Tab.open(disk), other = await Tab.open(disk)
  await last.save(deleteSession(last.library, last.active.id), 'transaction')
  await other.mark(1002)
  expect(disk.sessions.map(entry => [entry.title, spots(entry)])).toEqual([['One', [1000, 1002]], ['Aria', []]])
})

test('a reload keeps the tab’s own session, and a new tab opens the one saved last', async () => {
  const { disk, first, second } = await twoTabs()
  await first.visit()
  const rows = new Map(disk.rows)
  expect((await Tab.open(disk, first.active.id)).titles).toEqual(['One', 'Two'])
  expect((await Tab.open(disk)).titles).toEqual(['Two', 'One'])
  expect(disk.rows).toEqual(rows)
  await first.edit({ resume: 'Balance' })
  expect((await Tab.open(disk)).active.title).toBe('One')
  const reloaded = await Tab.open(disk, second.active.id)
  await reloaded.mark(2001)
  await first.mark(1001)
  expect((await Tab.open(disk, 12345)).titles).toEqual(['One', 'Two'])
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
  await second.save(newSession(second.library, 'Three'), 'transaction')
  draft = newSession(editSession(draft, { upperHz: 14000 }), 'Three')
  const tab = new Tab(store)
  await tab.save(finishOpening(store.library, draft), 'transaction')
  expect(tab.titles).toEqual(['Three (2)', 'Three', 'One', 'Two'])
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
  await first.visit() // Its unsaved mark stays.
  expect(spots(first.active)).toEqual([1000, 1001])
  await first.mark(1002)
  expect(disk.sessions.map(spots)).toEqual([[1000, 1001, 1002], [2000, 2001]])
  expect(spots(first.named('Two'))).toEqual([2000, 2001])
})

test('undo works across saves from another tab', async () => {
  const { disk, first, second } = await twoTabs()
  await first.mark(1001)
  await second.mark(2001)
  await first.edit(undo(first.active.session))
  await first.edit(undo(first.active.session))
  expect(spots(disk.titled('One')!)).toEqual([])
  expect(spots(disk.titled('Two')!)).toEqual([2000, 2001])
})

test('an unreadable session from another tab stops saving instead of being dropped', async () => {
  const { disk, first, second } = await twoTabs()
  const two = disk.rows.get(second.active.id) as Entry, index = disk.rows.get(0) as { revision: number }
  disk.rows.set(second.active.id, { ...two, session: { ...two.session, version: 9 } })
  disk.rows.set(0, { ...index, revision: index.revision + 1 })
  const rows = new Map(disk.rows)
  await expect(first.visit()).rejects.toThrow()
  await expect(first.mark(1001)).rejects.toThrow(stale)
  expect(disk.rows).toEqual(rows)
})

test('a change made from an outdated list keeps what other tabs added since', async () => {
  const { first, second } = await twoTabs()
  await first.visit()
  const before = first.library
  await second.mark(2001)
  await second.save(newSession(second.library, 'Three'), 'transaction')
  await first.visit()
  // An imported file or a slow click still refers to the list from before.
  const next = rebase(before, switchSession(before, before.others[0]), first.library)
  expect(spots(next.active)).toEqual([2000, 2001])
  await first.save(next, 'transaction')
  expect(first.titles).toEqual(['Two', 'Three', 'One'])
  expect(first.conflict).toBe(false)
})

test('no order of saves, failures and visits in three tabs loses an accepted mark', async () => {
  let state = 7
  const random = (n: number) => { state = state * 48271 % 0x7fffffff; return state % n }
  let conflicts = 0
  for (let round = 0; round < 40; round++) {
    const { disk, first, second } = await twoTabs()
    const tabs = [first, second, await Tab.open(disk, [undefined, first.active.id][round % 2])]
    const accepted = new Map<number, Set<number>>() // Marks that must be in each session.
    let hz = 5000
    async function act(at: number) {
      const tab = tabs[at], { active, library } = tab, entries = entriesOf(library), target = entries[random(entries.length)]
      const action = random(12)
      try {
        if (action < 5) {
          const added = Array.from({ length: 1 + random(3) }, () => hz++)
          await Promise.all(added.map(mark => tab.mark(mark)))
          accepted.set(active.id, new Set([...accepted.get(active.id) ?? [], ...added]))
        } else if (action === 5) await tab.edit({ resume: (['Sweep', 'Balance', 'Export'] as const)[random(3)] })
        else if (action === 6) await tab.save(newSession(library, 'New'), 'transaction')
        else if (action === 7 && target !== active) await tab.save(switchSession(library, target), 'transaction')
        else if (action === 8) await tab.save(renameSession(library, target.id, `Name ${hz++}`))
        else if (action === 9 && target !== active) {
          // The user deleted what they saw. Anything newer has to survive.
          const seen = spots(target)
          for (const mark of seen) accepted.get(target.id)?.delete(mark)
          await tab.save(deleteSession(library, target.id), 'transaction')
        } else if (action === 10) disk.full = !disk.full && !random(3)
        else await tab.visit()
      } catch (error) {
        const { message } = error as Error
        if (message !== writeFailed) expect(message).toBe(stale)
        if (message === stale) { conflicts++; tabs[at] = await Tab.open(disk, active.id) } // The user reloads.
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
    expect((await Tab.open(disk)).store.warning).toBeUndefined()
  }
  expect(conflicts).toBeGreaterThan(0)
})
