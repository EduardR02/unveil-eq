import { expect, test } from 'bun:test'
import { focusDirection, preference } from '../src/inference'
import { fresh, key, load, type Session } from '../src/session'
import { changeModel, changeStartingEQ, deleteActive, duplicate, editSession, hasWork, importSession, initialLibrary, newSession, nextSessionTitle, recover, sessionJSON, switchSession } from '../src/sessions'
import { stale, writer } from '../src/sessionStore'
import { modelPreset, replaceStartingEQ } from '../src/startingEQ'
import { remember, undo } from '../src/sweep-history'
import { reviewedLayers } from '../src/sweepReview'
import { add } from '../src/grid'
import { limitEQ, previewEQ } from '../src/upperEQ'

function tuned(): Session {
  return {
    ...fresh(), name: 'A pair', seed: 127, pass: 2, base: focusDirection('high', 5),
    marks: [{ lo: 7400, hi: 7600, db: -3, pass: 1, excluded: false }],
    sweepUndo: [{ kind: 'add', index: 0 }], settings: { low: 60, high: 18000, pace: 8, delay: 330 },
    fit: { rate: 96000, mode: 'precision' }, resume: 'Compare', balanceEnd: 1,
    choices: [{ direction: focusDirection('low', 1), value: -0.5 },
      { direction: focusDirection('mid', 2), value: 0.25, fineTune: true }],
  }
}

test('the suggested session name avoids collisions with both active and saved names', () => {
  let library = initialLibrary(fresh())
  const existing = new Set([library.active.title])
  for (let i = 0; i < 32; i++) {
    const suggested = nextSessionTitle(library)
    expect(existing.has(suggested)).toBe(false)
    existing.add(suggested)
    library = newSession(library, suggested)
  }
  const copy = newSession(library, library.others[1].title)
  expect(existing.has(copy.active.title)).toBe(false)
  expect(copy.others[0]).toEqual(library.active)
})

test('Retry Balance starts from the same Sweep with independent undo and no guided or manual choices', () => {
  const source = tuned()
  const library = initialLibrary(source)
  const retry = duplicate(library, true)
  const session = retry.active.session
  expect(session).toEqual({ ...source, choices: [], balanceEnd: undefined, resume: 'Balance' })
  const revised = editSession(retry, { ...undo(session), choices: [{ direction: focusDirection('high', 1), value: 1 }] })
  expect(revised.active.session.marks).toEqual([])
  expect(switchSession(revised, revised.others[0]).active.session).toEqual(tuned())
  expect(deleteActive(revised).active.session).toEqual(tuned())
})

test('a v1 untagged starting curve and manual finish migrate once and downloads import as a new named session', () => {
  const old = tuned()
  const raw = JSON.stringify({ ...old, version: 1, resume: 'Balance', choices: old.choices.map(({ direction, value }) => ({ direction, value })) })
  const migrated = initialLibrary(load({ getItem: candidate => candidate === key ? raw : null }))
  expect(migrated.active.session).toEqual({ ...old, resume: 'Fine tune' })
  const copy = importSession(migrated, sessionJSON(migrated.active))
  expect(copy.active.id).not.toBe(migrated.active.id)
  expect(copy.active.title).not.toBe(migrated.active.title)
  expect(copy.active.session.base).toEqual(old.base)
  expect(preference(copy.active.session.choices)).toEqual(preference(old.choices))
  expect(copy.others[0]).toEqual(migrated.active)
})

test('session files and independent duplicates keep manual filters, but Retry Balance keeps only the Sweep', () => {
  const source: Session = { ...tuned(), upperHz: 12000, manual: [
    { type: 'HSC', freq: 15400.125, gain: 2.375, q: 0.7071, enabled: true },
    { type: 'PK', freq: 3800, gain: -1.5, q: 2, enabled: false },
  ] }
  const library = initialLibrary(source)
  const restored = importSession(library, sessionJSON(library.active))
  expect(restored.active.session).toEqual(source)
  const copy = duplicate(restored)
  expect(copy.active.session.manual).toEqual(source.manual)
  copy.active.session.manual![1].enabled = true
  expect(restored.active.session.manual![1].enabled).toBe(false)
  const retry = duplicate(restored, true)
  expect(retry.active.session).toEqual({ ...source, choices: [], balanceEnd: undefined, manual: undefined, resume: 'Balance' })
  expect(retry.others[0].session).toEqual(source)
})

test('reviewed correction and balance survive downloads and duplicates; Retry restores the original Sweep', () => {
  const source: Session = { ...tuned(), upperHz: 9000, reviews: [
    { indices: [0], strength: 0.5, after: 1, guided: true },
    { indices: [0], strength: 0, after: 2, guided: false },
    { indices: [0], strength: null, after: 2, guided: false },
  ] }
  const library = initialLibrary(source)
  const restored = importSession(library, sessionJSON(library.active))
  const session = restored.active.session
  expect(session).toEqual(source)
  const { correction, compensation } = reviewedLayers(session)
  expect(correction).toEqual(new Float64Array(source.base))
  expect(compensation.some(Boolean)).toBe(true)
  const preferred = limitEQ(add(preference(session.choices), compensation), session.upperHz)
  const last = session.choices.at(-1)!
  const preview = previewEQ(limitEQ(correction, session.upperHz), preference(session.choices.slice(0, -1)),
    last.direction, last.value!, session.upperHz, null, compensation)
  expect(preview).toEqual(add(limitEQ(correction, session.upperHz), preferred))

  const copy = duplicate(restored).active.session
  expect(reviewedLayers(copy)).toEqual({ correction, compensation })
  copy.reviews![1].strength = 1
  expect(session.reviews![1].strength).toBe(0)
  const retry = duplicate(restored, true)
  expect(retry.active.session.reviews).toBeUndefined()
  expect(reviewedLayers(retry.active.session)).toEqual(reviewedLayers(tuned()))
  expect(retry.others[0].session).toEqual(source)
})

test('only changing the raw Sweep or starting EQ invalidates music reviews', () => {
  const source: Session = { ...tuned(), reviews: [{ indices: [0], strength: 0, after: 1, guided: true }] }
  const library = initialLibrary(source)
  const unchanged = editSession(library, remember(source, 0, [{ ...source.marks[0] }]))
  expect(editSession(unchanged, { upperHz: 12000, pass: 3 }).active.session.reviews).toEqual(source.reviews)
  const revised = editSession(library, remember(source, 0, [{ ...source.marks[0], db: -2 }]))
  expect(revised.active.session.reviews).toBeUndefined()
  expect(revised.active.session.choices).toEqual(source.choices)
  expect(editSession(library, undo(source)).active.session.reviews).toBeUndefined()
  const preset = modelPreset(source.name)
  for (const changed of [editSession(library, preset), recover(library, preset)]) {
    expect(changed.active.session.reviews).toBeUndefined()
    expect(changed.others[0].session).toEqual(source)
  }
})

test('deleting an identical observation remaps each group and promotes a surviving second axis across reload and undo', () => {
  const mark = tuned().marks[0]
  const source: Session = { ...tuned(), marks: [mark, { ...mark }, { ...mark }], sweepUndo: [], reviews: [
    { indices: [2, 0, 1], strength: 0.7, after: 0, guided: true },
    { indices: [0], strength: null, after: 1, guided: false },
    { indices: [0], strength: 0, second: { indices: [2, 1], strength: 0.4 }, after: 2, guided: false, local: 'set' },
    { indices: [1], strength: 0.9, second: { indices: [0, 2], strength: 0.1 }, after: 2, guided: false, local: 'set' },
  ] }
  const library = initialLibrary(source)
  const removed = editSession(library, remember(source, 0, source.marks.slice(1)))
  const expected = [
    { indices: [1, 0], strength: 0.7, after: 0, guided: true },
    { indices: [1, 0], strength: 0.4, after: 2, guided: false, local: 'set' },
    { indices: [0], strength: 0.9, second: { indices: [1], strength: 0.1 }, after: 2, guided: false, local: 'set' },
  ]
  expect(removed.active.session.reviews).toStrictEqual(expected)
  const file = sessionJSON(removed.active)
  for (const copy of [duplicate(removed), importSession(removed, file), initialLibrary(load({ getItem: () => file }))]) {
    const session = copy.active.session
    expect(session.reviews).toStrictEqual(expected)
    const restored = editSession(copy, undo(session)).active.session
    expect(restored.reviews).toStrictEqual(source.reviews)
    expect(restored.marks).toEqual(source.marks)
    expect(restored.choices).toEqual(source.choices)
    expect(restored.balanceEnd).toBe(source.balanceEnd)
  }
  expect(removed.active.session.reviews).toStrictEqual(expected)
})

test('inserting, protecting and unprotecting equal marks do not transfer decisions between slots', () => {
  const mark = tuned().marks[0]
  const source: Session = { ...tuned(), marks: [mark, mark], sweepUndo: [], reviews: [
    { indices: [0], strength: 0.3, second: { indices: [1], strength: 0 }, after: 1, guided: false, local: 'set' },
    { indices: [0, 1], strength: 0.5, after: 2, guided: false, local: 'scale' },
  ] }
  const inserted = remember(source, 0, [mark, ...source.marks])
  const protectedState = remember(inserted, 2, [mark, mark, { ...mark, excluded: true }])
  const unprotected = remember(protectedState, 2, inserted.marks)
  const expected = [
    { indices: [1], strength: 0.3, after: 1, guided: false, local: 'set' },
    { indices: [1], strength: 0.5, after: 2, guided: false, local: 'scale' },
  ]
  expect(protectedState.reviews).toStrictEqual(expected)
  expect(unprotected.reviews).toStrictEqual(expected)
  const saved = load({ getItem: () => JSON.stringify({ ...source, ...unprotected }) })
  expect(undo(saved).reviews).toStrictEqual(expected)
  expect(undo(undo(undo(saved))).reviews).toStrictEqual(source.reviews)
})

test('undo restores the old mark checks without replacing later music decisions or keeping checks on its replacement', () => {
  const mark = tuned().marks[0]
  const source: Session = { ...tuned(), marks: [mark, { ...mark }], sweepUndo: [], reviews: [
    { indices: [1], strength: 0.2, after: 1, guided: true },
    { indices: [0, 1], strength: 0.6, after: 2, guided: false, local: 'scale' },
  ] }
  const revised = editSession(initialLibrary(source), remember(source, 1, [mark, { ...mark, db: -2 }]))
  const surviving = { indices: [0], strength: 0.6, after: 2, guided: false, local: 'scale' as const }
  expect(revised.active.session.reviews).toStrictEqual([surviving])
  const recent = { indices: [0], strength: 0.8, after: 2, guided: false, local: 'set' as const }
  const checked = editSession(revised, { reviews: [...revised.active.session.reviews!,
    { ...recent, second: { indices: [1], strength: 0.9 } }] })
  const restored = editSession(checked, undo(checked.active.session)).active.session
  expect(restored.reviews).toStrictEqual([...source.reviews!, recent])
  expect(restored.marks).toEqual(source.marks)
  expect(restored.choices).toEqual(source.choices)
})

test('music undo keeps earlier recoverable groups but cannot rejoin a replacement check at the same slot', () => {
  const mark = tuned().marks[0]
  const source: Session = { ...tuned(), marks: [mark, { ...mark }], sweepUndo: [], reviews: [
    { indices: [1, 0], strength: 0.3, after: 1, guided: false },
    { indices: [0], strength: 0.5, after: 2, guided: false },
  ] }
  const edited = editSession(initialLibrary(source), remember(source, 0, [{ ...mark, db: -2 }, source.marks[1]]))
  const earlier = editSession(edited, { choices: source.choices.slice(0, 1) })
  expect(undo(earlier.active.session).reviews).toStrictEqual(source.reviews!.slice(0, 1))

  const removed = editSession(edited, { reviews: undefined })
  const replacement = { indices: [1], strength: 0.3, after: 1, guided: false }
  const checked = editSession(removed, { reviews: [replacement] })
  expect(undo(checked.active.session).reviews).toStrictEqual([replacement])
})

test('undoing nested edits preserves a later guided check without duplicating guided status', () => {
  const mark = tuned().marks[0]
  const source: Session = { ...tuned(), marks: [mark, { ...mark }, { ...mark }], sweepUndo: [],
    reviews: [{ indices: [0, 1], strength: 0, after: 1, guided: true }] }
  const first = remember(source, 0, source.marks.slice(1))
  const second = remember(first, 0, first.marks.slice(1))
  const checked = { ...source, ...second, reviews: [{ indices: [0], strength: 0.4, after: 2, guided: true }] }
  const restored = undo(undo(checked))
  expect(restored.reviews).toStrictEqual([
    { indices: [0, 1], strength: 0, after: 1, guided: false },
    { indices: [2], strength: 0.4, after: 2, guided: true },
  ])
})

test('a new EQ, Retry or undoing music cannot resurrect stale checks from Sweep undo', () => {
  const source: Session = { ...tuned(), reviews: [{ indices: [0], strength: 0, after: 2, guided: false }] }
  const removed = editSession(initialLibrary(source), remember(source, 0, []))
  const preset = modelPreset(source.name)
  for (const changed of [duplicate(removed, true), recover(removed, preset), editSession(removed, preset),
    editSession(removed, { choices: source.choices.slice(0, -1) })]) {
    const saved = importSession(changed, sessionJSON(changed.active)).active.session
    const restored = undo(saved)
    expect(restored.marks).toEqual(source.marks)
    expect(restored.reviews).toBeUndefined()
  }
  expect(undo(removed.active.session).reviews).toEqual(source.reviews)
})

test('a raw list replacement retains only unique, unchanged observations, even at identical frequencies', () => {
  const mark = tuned().marks[0]
  const source: Session = { ...tuned(), marks: [mark, { ...mark }, { ...mark }], sweepUndo: [], reviews: [
    { indices: [0, 2], strength: 0, after: 1, guided: false },
    { indices: [1], strength: 0.4, after: 2, guided: false },
  ] }
  const changed = editSession(initialLibrary(source), { marks: [source.marks[1], { ...mark }, source.marks[0]] })
  expect(changed.active.session.reviews).toEqual([
    { indices: [2], strength: 0, after: 1, guided: false },
    { indices: [0], strength: 0.4, after: 2, guided: false },
  ])
})

test('even bypassed manual-only work is backed up when changing starting sound and cleared on reset', () => {
  const source: Session = { ...fresh(), name: 'Studio pair', manual: [
    { type: 'LSC', freq: 82, gain: 3, q: 0.75, enabled: false },
  ] }
  expect(hasWork(source)).toBe(true)
  expect(hasWork({ ...source, manual: [] })).toBe(false)
  const library = initialLibrary(source)
  expect(library.active.legacyModel).toBeUndefined()
  const preset = { name: source.name, base: focusDirection('low', 1) }
  const changed = editSession(library, preset)
  const reset = editSession(changed, { manual: undefined })
  expect(reset.others[0].session).toEqual(source)
  expect(recover(changed, modelPreset(source.name)).active.session.manual).toEqual(source.manual)
  for (const next of [newSession(library, 'Clean'), changeModel(library, 'New pair', false), changeStartingEQ(library, preset, true), deleteActive(library)]) {
    expect(next.active.session.manual).toBeUndefined()
  }
})

test('the upper EQ limit survives copies, retry and downloads without changing the saved tuning', () => {
  const source = initialLibrary(tuned())
  for (const upperHz of [8000, 17001, 20000]) {
    const limited = editSession(source, { upperHz })
    const restored = importSession(source, sessionJSON(limited.active))
    expect(restored.active.session).toEqual({ ...tuned(), upperHz })
    expect(duplicate(restored).active.session.upperHz).toBe(upperHz)
    expect(duplicate(restored, true).active.session.upperHz).toBe(upperHz)
    expect(editSession(restored, { upperHz: undefined }).active.session).toEqual(tuned())
  }
})

test('an invalid upper EQ limit is dropped without losing calibration or limiting the sweep', () => {
  const source = initialLibrary(tuned())
  for (const upperHz of [null, '17000', 7999, 20001, 16500.5]) {
    const restored = importSession(source, JSON.stringify({ ...tuned(), upperHz }))
    expect(restored.active.session).toEqual(tuned())
  }
})

test('an unrecognized previous EQ restores only the starting sound, even after changing models', () => {
  const originalEQ = { name: 'old curve.txt', base: focusDirection('mid', 2) }
  const source = { ...tuned(), originalEQ, startingTarget: 'Diamond' as const }
  const current = initialLibrary(source)
  const restored = recover(current, originalEQ)
  expect(restored.active.session).toEqual({ ...source, ...originalEQ, startingTarget: undefined, originalEQ: undefined })
  expect(restored.others[0].session).toEqual(source)
  const anotherPair = changeModel(restored, 'Another pair', true)
  expect(anotherPair.active.session.marks).toEqual([])
  expect(anotherPair.active.session.base).toEqual([])
  expect(anotherPair.others[0].session).toEqual(restored.active.session)
  expect(anotherPair.others[1].session).toEqual(source)
})

test('turning off a starting EQ preserves the exact pre-change tuning separately from later edits', () => {
  const source = tuned()
  const off = editSession(initialLibrary(source), replaceStartingEQ(source, modelPreset(source.name)))
  const edited = editSession(off, { marks: [], choices: [] })
  expect(edited.active.session.base).toEqual([])
  expect(edited.active.session.originalEQ?.base).toEqual(source.base)
  expect(edited.others[0].session).toEqual(tuned())
  expect(editSession(duplicate(off), { settings: fresh().settings }).others[0]).toEqual(off.active)
})

test('only old name-only work is eligible for reconstruction, not new or intentionally uncorrected work', () => {
  const old = { ...tuned(), base: [] }
  const migrated = initialLibrary(old)
  expect(migrated.active.legacyModel).toBe(old.name)
  expect(importSession(migrated, JSON.stringify(old)).active.legacyModel).toBe(old.name)
  expect(initialLibrary({ ...fresh(), name: old.name }).active.legacyModel).toBeUndefined()
  expect(initialLibrary({ ...old, originalEQ: { name: old.name, base: tuned().base } }).active.legacyModel).toBeUndefined()
  const intentional = editSession(newSession(migrated, 'Clean'), old)
  expect(importSession(migrated, sessionJSON(intentional.active)).active.legacyModel).toBeUndefined()
  expect(newSession(migrated, 'Clean').others[0].session).toEqual(old)
})

test('changing starting EQ or model opens a clean session while preserving upperHz and keeping the prior tuning untouched', () => {
  const source = { ...tuned(), upperHz: 16500 }
  const library = initialLibrary(source)
  const diamond = { name: source.name, base: focusDirection('low', 3), startingTarget: 'Diamond' as const }
  const switched = changeStartingEQ(library, diamond, true)
  expect(switched.active.session.base).toEqual(diamond.base)
  expect(switched.active.session.startingTarget).toBe('Diamond')
  expect(switched.active.session.marks).toEqual([])
  expect(switched.active.session.choices).toEqual([])
  expect(switched.active.session.settings).toEqual(source.settings)
  expect(switched.active.session.fit).toEqual(source.fit)
  expect(switched.active.session.upperHz).toBe(16500)
  expect(switched.active.session.resume).toBe('Sweep')
  expect(switched.others[0].session).toEqual(source)

  const otherModel = changeModel(switched, 'Other headphones', false)
  expect(otherModel.active.session.upperHz).toBe(16500)
  expect(otherModel.active.session.base).toEqual([])
})

test('concurrent IndexedDB writes serialize in order without false stale conflicts', async () => {
  const data = new Map<number, unknown>()
  const db = {
    transaction() {
      const tx: {
        onabort?: () => void
        oncomplete?: () => void
        aborted: boolean
        abort: () => void
        objectStore: () => { get: (k: number) => { result?: unknown; onsuccess?: () => void }; put: (v: unknown, k: number) => void; delete: (k: number) => void }
      } = {
        aborted: false,
        abort() { this.aborted = true; queueMicrotask(() => this.onabort?.()) },
        objectStore() {
          return {
            get(k: number) {
              const req: { result?: unknown; onsuccess?: () => void } = {}
              queueMicrotask(() => {
                req.result = data.get(k)
                req.onsuccess?.()
                if (!tx.aborted) setTimeout(() => tx.oncomplete?.(), 5)
              })
              return req
            },
            put(v: unknown, k: number) { data.set(k, v) },
            delete(k: number) { data.delete(k) },
          }
        },
      }
      return tx
    },
  } as unknown as IDBDatabase

  const save = writer(db, 0, [])
  const first = initialLibrary(tuned())
  const second = editSession(first, { upperHz: 15000 })
  const third = editSession(second, { upperHz: 16000 })
  await Promise.all([save(first), save(second), save(third)])
  expect((data.get(0) as { revision: number }).revision).toBe(3)
  expect((data.get(third.active.id) as { session: Session }).session.upperHz).toBe(16000)

  // An external tab advancing the revision still triggers stale.
  data.set(0, { revision: 99, ids: [third.active.id] })
  await expect(save(editSession(third, { upperHz: 17000 }))).rejects.toThrow(stale)
})

test('malformed, incomplete and future-version imports cannot replace a calibration', () => {
  const source = initialLibrary(tuned())
  for (const json of ['{', '{}', 'null', JSON.stringify({ ...tuned(), version: 3 }),
    JSON.stringify({ ...tuned(), base: [1] }), JSON.stringify({ ...tuned(), choices: [{ value: 1, direction: [] }] })]) {
    expect(() => importSession(source, json)).toThrow()
    expect(() => load({ getItem: () => json })).toThrow()
  }
  expect(source.active.session).toEqual(tuned())
})
