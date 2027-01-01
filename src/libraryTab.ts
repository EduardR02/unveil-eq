import { stale, writeFailed, type SessionStore } from './sessionStore'
import { finishOpening, rebase, type Library } from './sessions'

type Save = {
  library: Library
  // A change that only shows once it's saved. It was made to `from`.
  from?: Library
  opened?: () => void
  alone?: boolean
  done: (applied: boolean) => void
}

// This tab's sessions. `library` is always the newest copy. Changes made while
// an earlier one is saved are moved on top of it, so neither replaces the other.
export class LibraryTab {
  warning?: string
  unsaved = false
  inUse = false // Whether the open session is being worked on. Then another tab's version doesn't replace it.
  show = () => {}
  private store?: SessionStore
  private waiting: Save[] = []
  private saving = false
  private saves?: Promise<void>

  constructor(public library: Library) {}

  // The first session can be edited before the others are ready.
  open(store: SessionStore) {
    this.store = store
    this.warning = store.warning
    this.library = finishOpening(store.library, this.library)
    if (this.library !== store.library) void this.queue({ library: this.library, alone: true })
    else this.adopt()
    this.show()
  }

  // Shows a change at once and saves it. Quick edits can share a save, but a
  // change to the list has its own, so its failure doesn't take them with it.
  edit(library: Library, alone = library.others !== this.library.others) {
    this.library = library
    const saved = this.queue({ library, alone })
    this.show()
    return saved
  }

  // Saves a change to the list the user sees, then shows it. `opened` is called if that opens another session.
  // Without room for it, existing sessions can still be opened to download them.
  apply(seen: Library, next: Library, opened?: () => void) {
    const from = this.library
    return this.queue({ library: rebase(seen, next, from), from, opened })
  }

  // A save takes a few milliseconds and says so if it fails, so what depends on this doesn't come and go with each one.
  get stored() { return this.saving && !!this.store?.has && !this.warning || !this.unsaved && !!this.store?.has?.(this.library.active) }

  // Whether everything is stored, after waiting for the saves under way.
  async settled() {
    while (this.saving) await this.saves
    return !this.unsaved
  }

  // Looks for sessions other tabs saved.
  async sync() {
    try { await this.store?.refresh?.() } catch { return } // The next save shows the warning.
    if (this.saving) return
    this.adopt()
    this.show()
  }

  private adopt(open = this.library.active.id) {
    this.library = this.store?.adopt?.(this.library, this.inUse ? open : undefined) ?? this.library
  }

  private queue(save: Omit<Save, 'done'>) {
    this.unsaved = true
    if (!this.store?.save) { // Opening or temporary. Keep changes in this tab.
      this.land(save)
      return Promise.resolve(true)
    }
    const last = this.waiting.at(-1)
    return new Promise<boolean>(resolve => {
      if (last && !last.from && !last.alone && !save.from && !save.alone) {
        const { done } = last
        last.library = save.library
        last.done = saved => { done(saved); resolve(saved) }
      } else this.waiting.push({ ...save, done: resolve })
      if (!this.saving) this.saves = this.run()
    })
  }

  private async run() {
    this.saving = true
    await Promise.resolve() // Edits in the same event share a save.
    for (let next; next = this.waiting.shift();) {
      const { from, library, done } = next
      let saved = true
      try {
        await this.store!.save!(library)
        this.warning = undefined
      } catch (error) {
        saved = false
        this.warning = error instanceof Error && error.message === stale ? stale : writeFailed
      }
      const applied = saved || !!from && from.others.includes(library.active) && library.others.includes(from.active)
      if (applied) this.land(next, saved)
      else this.show()
      done(applied)
    }
    this.saving = false
  }

  private land({ from, library, opened }: Omit<Save, 'done'>, saved = false) {
    const open = this.library.active.id
    if (from) {
      const opens = saved && library.active.id !== from.active.id
      const next = opens && this.store?.adopt?.(library, undefined, true) || library
      const move = (later: Library) => rebase(from, next, later)
      this.library = move(this.library)
      for (const later of this.waiting) {
        later.library = move(later.library)
        if (later.from) later.from = move(later.from)
      }
    }
    if (saved && !this.waiting.length) {
      this.unsaved = false
      this.adopt(open)
    }
    if (this.library.active.id !== open) opened?.()
    this.show()
  }
}
