import { expect, test } from 'bun:test'
import { focusDirection, preference } from '../src/inference'
import { decodeSession, fresh, isUuidV4, key, load, type Session } from '../src/session'
import { changeModel, changeStartingEQ, deleteSession, duplicate, editSession, finishOpening, hasTuning, hasWork, importSession, initialLibrary, leavesTuning, newSession, nextSessionTitle, onlyNames, recover, renameSession, retryBalance, sessionJSON, switchSession, type Library } from '../src/sessions'
import { LibraryTab } from '../src/libraryTab'
import { openSessions, stale, writeFailed, writer } from '../src/sessionStore'
import { modelPreset, replaceStartingEQ } from '../src/startingEQ'
import { remember, undo } from '../src/sweep-history'
import { withReview } from '../src/reviewRound'
import { reviewedLayers, reviewStrengths } from '../src/sweepReview'
import { add, N } from '../src/grid'
import { limitEQ, previewEQ } from '../src/upperEQ'

const fixedResearchId = '11111111-1111-4111-8111-111111111111'
function tuned(): Session {
  return {
    ...fresh(), researchId: fixedResearchId, name: 'A pair', seed: 127, pass: 2, base: focusDirection('high', 5),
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

test('a deleted session frees its name, and names start over with a number after Zither', () => {
  let library = newSession(initialLibrary({ ...fresh(), name: 'A pair' }), 'Aria')
  library = newSession(newSession(library, 'Ballad'), 'Cadence')
  expect(nextSessionTitle(library)).toBe('Duet')
  library = deleteSession(library, library.others.find(entry => entry.title === 'Ballad')!.id)
  expect(nextSessionTitle(library)).toBe('Ballad')
  for (let i = 0; i < 24; i++) library = newSession(library, nextSessionTitle(library))
  expect(library.active.title).toBe('Zither')
  library = newSession(library, nextSessionTitle(library))
  expect(library.active.title).toBe('Aria (2)')
  expect(nextSessionTitle(library)).toBe('Ballad (2)')
  expect(new Set([library.active, ...library.others].map(entry => entry.id)).size).toBe(library.others.length + 1)
})

test('deleting another session leaves the open one untouched, and deleting the open one opens the last used', () => {
  let library = initialLibrary(tuned())
  library = newSession(newSession(library, 'Second'), 'Third')
  const [second, first] = library.others
  const without = deleteSession(library, second.id)
  expect(without.active).toBe(library.active)
  expect(without.others).toEqual([first])
  expect(deleteSession(library, library.active.id)).toEqual({ active: second, others: [first] })
  const last = deleteSession(initialLibrary(tuned()), 1)
  expect(last.others).toEqual([])
  expect(last.active.title).toBe('Aria')
  expect(hasTuning(last.active.session)).toBe(false)
})

test('any session can be renamed without changing its tuning or the order', () => {
  const library = newSession(initialLibrary(tuned()), 'Second')
  const renamed = renameSession(library, 1, 'Evening')
  expect(renamed.active).toBe(library.active)
  expect(renamed.others).toEqual([{ ...library.others[0], title: 'Evening' }])
  expect(renamed.others[0].session).toBe(library.others[0].session)
  expect(renameSession(library, library.active.id, 'Late').active.session).toBe(library.active.session)
})

test('a duplicate stays beside the open session, and names of copies don’t chain', () => {
  const library = initialLibrary(tuned())
  const first = duplicate(library)
  expect(first.active).toBe(library.active)
  expect(first.others[0].title).toBe('A pair · Copy')
  expect(duplicate(first).others[0].title).toBe('A pair · Copy (2)')
  expect(duplicate(switchSession(first, first.others[0])).others[0].title).toBe('A pair · Copy (2)')
  const retry = retryBalance(library)
  expect(retry.active.title).toBe('A pair · Balance')
  expect(retryBalance(retry).active.title).toBe('A pair · Balance (2)')
  const unnamed = initialLibrary({ ...tuned(), name: '' })
  const imported = changeStartingEQ(unnamed, { name: '', base: focusDirection('low', 1), startingTarget: 'Imported' }, false)
  expect(imported.active.title).toBe('Aria · Imported EQ')
  expect(changeStartingEQ({ ...imported, active: { ...imported.active, session: { ...tuned(), name: '' } } }, modelPreset(''), false).active.title).toBe('Aria · No starting EQ')
})

test('looking for the right model before tuning keeps one session, but never drops a tuning or an imported EQ', () => {
  const empty = initialLibrary(fresh())
  const named = editSession(empty, modelPreset('HD 600'))
  const other = changeModel(named, 'HD 650', false)
  expect(other.others).toEqual([])
  expect(other.active).toMatchObject({ id: 1, title: 'Aria', session: { name: 'HD 650', base: [] } })
  const model = initialLibrary({ ...fresh(), name: 'HD 600', base: focusDirection('low', 1), startingTarget: 'Diamond' })
  expect(changeModel(model, 'HD 650', true)).toMatchObject({ active: { title: 'HD 650', session: { base: [], resume: 'Sweep' } }, others: [] })
  expect(changeModel(renameSession(model, 1, 'Desk'), 'HD 650', false).active.title).toBe('Desk')
  for (const session of [tuned(), { ...fresh(), name: 'HD 600', base: focusDirection('low', 1), startingTarget: 'Imported' as const },
    { ...fresh(), name: 'HD 600', originalEQ: { name: 'HD 600', base: focusDirection('low', 1) } }]) {
    const library = initialLibrary(session)
    expect(changeModel(library, 'HD 650', false).others).toEqual([library.active])
    expect(leavesTuning(session)).toBe(true)
  }
  for (const { active: { session } } of [empty, other, model]) expect(leavesTuning(session)).toBe(false)
  // Without a model, only an EQ from elsewhere has to stay behind.
  const shared: Session = { ...tuned(), name: '', base: focusDirection('low', 1), startingTarget: 'Shared' }
  expect([onlyNames(shared), leavesTuning(shared)]).toEqual([false, true])
  for (const session of [{ ...tuned(), name: '', base: [] }, { ...shared, startingTarget: 'Imported' as const }]) expect([onlyNames(session), leavesTuning(session)]).toEqual([true, false])
})

test('starting over or importing reuses an empty session only if nobody named or set it up', () => {
  const empty = initialLibrary({ ...fresh(), name: 'HD 600' })
  expect(newSession(empty, '')).toMatchObject({ active: { title: 'Aria' }, others: [] })
  expect(newSession(empty, '').active.id).not.toBe(1)
  expect(importSession(empty, sessionJSON(initialLibrary(tuned()).active)).others).toEqual([])
  expect(newSession(empty, 'Desk').others).toEqual([empty.active])
  for (const kept of [renameSession(empty, 1, 'Desk'), initialLibrary(tuned()), editSession(empty, { settings: { ...fresh().settings, delay: 300 } }),
    editSession(empty, { upperHz: 12000 }), editSession(empty, { manual: [{ type: 'PK', freq: 100, gain: 1, q: 1, enabled: false }] })]) {
    expect(newSession(kept, '').others).toEqual([kept.active])
  }
})

test('a new model chosen while sessions are still loading gets a free name', () => {
  const active = initialLibrary({ ...fresh(), name: 'HD 600' }).active
  const loaded = { active, others: [{ ...initialLibrary(tuned()).active, id: 2, title: 'HD 650' }] }
  const merged = finishOpening(loaded, changeModel({ active, others: [] }, 'HD 650', false))
  expect(merged.active).toMatchObject({ id: 1, title: 'HD 650 (2)' })
  expect(merged.others).toBe(loaded.others)
})

test('Retry Balance starts from the same Sweep with independent undo and no guided or manual choices', () => {
  const source = tuned()
  const library = initialLibrary(source)
  const retry = retryBalance(library)
  const session = retry.active.session
  expect(isUuidV4(session.researchId)).toBe(true)
  expect(session.researchId).not.toBe(source.researchId)
  expect(session).toEqual({ ...source, researchId: session.researchId, choices: [], balanceEnd: undefined, resume: 'Balance' })
  const revised = editSession(retry, { ...undo(session), choices: [{ direction: focusDirection('high', 1), value: 1 }] })
  expect(revised.active.session.marks).toEqual([])
  expect(switchSession(revised, revised.others[0]).active.session).toEqual(tuned())
  expect(deleteSession(revised, revised.active.id).active.session).toEqual(tuned())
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
    { type: 'HSC', freq: 15400.12, gain: 2.375, q: 0.7071, enabled: true },
    { type: 'PK', freq: 3800, gain: -1.5, q: 2, enabled: false },
  ] }
  const library = initialLibrary(source)
  const restored = importSession(library, sessionJSON(library.active))
  expect(isUuidV4(restored.active.session.researchId)).toBe(true)
  expect(restored.active.session.researchId).not.toBe(source.researchId)
  expect(restored.active.session).toEqual({ ...source, researchId: restored.active.session.researchId })
  const [copy] = duplicate(restored).others
  expect(copy.session.researchId).not.toBe(source.researchId)
  expect(copy.session.manual).toEqual(source.manual)
  copy.session.manual![1].enabled = true
  expect(restored.active.session.manual![1].enabled).toBe(false)
  const retry = retryBalance(restored)
  expect(retry.active.session.researchId).not.toBe(source.researchId)
  expect(retry.active.session).toEqual({ ...source, researchId: retry.active.session.researchId, choices: [], balanceEnd: undefined, manual: undefined, resume: 'Balance' })
  expect(retry.others[0].session).toEqual(restored.active.session)
})

test('reviewed correction and balance survive downloads and duplicates; Retry restores the original Sweep', () => {
  const source: Session = { ...tuned(), upperHz: 9000, reviews: [
    { indices: [0], strength: 0.5, after: 1, guided: false },
    { indices: [0], strength: 0, after: 2, guided: false },
    { indices: [0], strength: null, after: 2, guided: false },
  ] }
  const library = initialLibrary(source)
  const restored = importSession(library, sessionJSON(library.active))
  const session = restored.active.session
  expect(isUuidV4(session.researchId)).toBe(true)
  expect(session.researchId).not.toBe(source.researchId)
  expect(session).toEqual({ ...source, researchId: session.researchId })
  const { correction, compensation } = reviewedLayers(session)
  expect(correction).toEqual(new Float64Array(source.base))
  expect(compensation.some(Boolean)).toBe(true)
  const preferred = limitEQ(add(preference(session.choices), compensation), session.upperHz)
  const last = session.choices.at(-1)!
  const preview = previewEQ(limitEQ(correction, session.upperHz), preference(session.choices.slice(0, -1)),
    last.direction, last.value!, session.upperHz, null, compensation)
  expect(preview).toEqual(add(limitEQ(correction, session.upperHz), preferred))

  const copy = duplicate(restored).others[0].session
  expect(reviewedLayers(copy)).toEqual({ correction, compensation })
  copy.reviews![1].strength = 1
  expect(session.reviews![1].strength).toBe(0)
  const retry = retryBalance(restored)
  expect(retry.active.session.reviews).toBeUndefined()
  expect(reviewedLayers(retry.active.session)).toEqual(reviewedLayers(tuned()))
  expect(retry.others[0].session).toEqual(restored.active.session)
})

test('a check made after Balance by an older version is an ordinary review that keeps its sound', () => {
  const base: Session = { ...tuned(), sweepUndo: [] }
  for (const sweepMode of ['full', 'partial'] as const) for (const strength of [0, 1, 0.35, null]) {
    const from = sweepMode === 'partial' ? { from: [0.6] } : {}
    const review = { indices: [0], strength, after: base.choices.length, local: 'scale' as const, ...from }
    const old = { ...base, sweepMode, reviews: [{ ...review, guided: true }], resume: 'Balance' as const }
    const heard = strength === null ? reviewStrengths({ ...base, sweepMode })[0] : (sweepMode === 'partial' ? 0.6 : 1) * strength
    const opened = decodeSession(JSON.parse(JSON.stringify(old)))
    expect(opened.reviews).toStrictEqual([{ ...review, guided: false }])
    expect(reviewStrengths(opened)).toEqual([heard])
    expect(reviewedLayers(opened)).toEqual(reviewedLayers(old as unknown as Session))
    expect(opened.resume).toBe('Balance')
    const library = initialLibrary(opened)
    const reopened = importSession(library, sessionJSON(library.active)).active.session
    expect({ ...reopened, researchId: undefined }).toEqual({ ...opened, researchId: undefined })
    const undone = editSession(library, { reviews: undefined }).active.session
    expect(reviewedLayers(undone)).toEqual(reviewedLayers({ ...base, sweepMode }))
    // A later edit replaces the strength like any other.
    expect(reviewStrengths(withReview(reopened, [0], 0.8))).toEqual([0.8])

    // Deleting the mark puts the old check into the Sweep's own undo history.
    const removed = { ...old, ...remember(opened, 0, []) }
    const restore = removed.sweepUndo.map(a => a.kind === 'add' ? a : { ...a, restore: a.restore?.map(r => ({ ...r, review: { ...r.review, guided: true } })) })
    expect(undo(decodeSession(JSON.parse(JSON.stringify({ ...removed, sweepUndo: restore })))).reviews).toStrictEqual(opened.reviews)
  }
})

test('only changing the raw Sweep or starting EQ invalidates music reviews', () => {
  const source: Session = { ...tuned(), reviews: [{ indices: [0], strength: 0, after: 1, guided: false }] }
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
    { indices: [2, 0, 1], strength: 0.7, after: 0, guided: false },
    { indices: [0], strength: null, after: 1, guided: false },
    { indices: [0], strength: 0, second: { indices: [2, 1], strength: 0.4 }, after: 2, guided: false, local: 'set' },
    { indices: [1], strength: 0.9, second: { indices: [0, 2], strength: 0.1 }, after: 2, guided: false, local: 'set' },
  ] }
  const library = initialLibrary(source)
  const removed = editSession(library, remember(source, 0, source.marks.slice(1)))
  const expected = [
    { indices: [1, 0], strength: 0.7, after: 0, guided: false },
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
    { indices: [1], strength: 0.2, after: 1, guided: false },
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

test('undoing nested edits keeps a later check beside the restored one', () => {
  const mark = tuned().marks[0]
  const source: Session = { ...tuned(), marks: [mark, { ...mark }, { ...mark }], sweepUndo: [],
    reviews: [{ indices: [0, 1], strength: 0, after: 1, guided: false }] }
  const first = remember(source, 0, source.marks.slice(1))
  const second = remember(first, 0, first.marks.slice(1))
  const checked: Session = { ...source, ...second, reviews: [{ indices: [0], strength: 0.4, after: 2, guided: false }] }
  const restored = undo(undo(checked))
  expect(restored.reviews).toStrictEqual([
    { indices: [0, 1], strength: 0, after: 1, guided: false },
    { indices: [2], strength: 0.4, after: 2, guided: false },
  ])
})

test('a new EQ, Retry or undoing music cannot resurrect stale checks from Sweep undo', () => {
  const source: Session = { ...tuned(), reviews: [{ indices: [0], strength: 0, after: 2, guided: false }] }
  const removed = editSession(initialLibrary(source), remember(source, 0, []))
  const preset = modelPreset(source.name)
  for (const changed of [retryBalance(removed), recover(removed, preset), editSession(removed, preset),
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
  for (const next of [newSession(library, 'Clean'), changeModel(library, 'New pair', false), changeStartingEQ(library, preset, true), deleteSession(library, library.active.id)]) {
    expect(next.active.session.manual).toBeUndefined()
  }
})

test('the upper EQ limit survives copies, retry and downloads without changing the saved tuning', () => {
  const source = initialLibrary(tuned())
  for (const upperHz of [8000, 17001, 20000]) {
    const limited = editSession(source, { upperHz })
    const restored = importSession(source, sessionJSON(limited.active))
    expect(restored.active.session).toEqual({ ...tuned(), researchId: restored.active.session.researchId, upperHz })
    expect(duplicate(restored).others[0].session.upperHz).toBe(upperHz)
    expect(retryBalance(restored).active.session.upperHz).toBe(upperHz)
    expect(editSession(restored, { upperHz: undefined }).active.session).toEqual({ ...tuned(), researchId: restored.active.session.researchId })
  }
})

test('an invalid upper EQ limit is dropped without losing calibration or limiting the sweep', () => {
  const source = initialLibrary(tuned())
  for (const upperHz of [null, '17000', 7999, 20001, 16500.5]) {
    const restored = importSession(source, JSON.stringify({ ...tuned(), upperHz }))
    expect(restored.active.session).toEqual({ ...tuned(), researchId: restored.active.session.researchId })
  }
})

test('an unrecognized previous EQ restores only the starting sound, even after changing models', () => {
  const originalEQ = { name: 'old curve.txt', base: focusDirection('mid', 2) }
  const source = { ...tuned(), originalEQ, startingTarget: 'Diamond' as const }
  const current = initialLibrary(source)
  const restored = recover(current, originalEQ)
  expect(isUuidV4(restored.active.session.researchId)).toBe(true)
  expect(restored.active.session.researchId).not.toBe(source.researchId)
  expect(restored.active.session).toEqual({ ...source, ...originalEQ, researchId: restored.active.session.researchId, startingTarget: undefined, originalEQ: undefined })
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
  expect(duplicate(editSession(off, { settings: fresh().settings })).others[1]).toEqual(off.others[0])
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
  const { data, db } = mockIndexedDB()
  const { save } = writer(db)
  const first = initialLibrary(tuned())
  const second = editSession(first, { upperHz: 15000 })
  const third = editSession(second, { upperHz: 16000 })
  await Promise.all([save(first), save(second), save(third)])
  expect((data.get(0) as { revision: number }).revision).toBe(3)
  expect((data.get(third.active.id) as { session: Session }).session.upperHz).toBe(16000)

  // Another tab changing the same tuning still triggers stale.
  data.set(0, { revision: 99, ids: [third.active.id] })
  data.set(third.active.id, editSession(third, { upperHz: 12000 }).active)
  await expect(save(editSession(third, { upperHz: 17000 }))).rejects.toThrow(stale)
})

test('malformed, incomplete and future-version imports cannot replace a calibration', () => {
  const source = initialLibrary(tuned())
  for (const json of ['{', '{}', 'null', JSON.stringify({ ...tuned(), version: 4 }),
    JSON.stringify({ ...tuned(), base: [1] }), JSON.stringify({ ...tuned(), choices: [{ value: 1, direction: [] }] })]) {
    expect(() => importSession(source, json)).toThrow()
    expect(() => load({ getItem: () => json })).toThrow()
  }
  expect(source.active.session).toEqual(tuned())
})

test('assigning a headphone name without changing the starting curve does not create a duplicate backup session', () => {
  const source: Session = { ...tuned(), name: '', base: [] }
  const library = initialLibrary(source)
  const renamed = editSession(library, modelPreset('Sennheiser HD 600'))
  expect(renamed.others).toEqual([])
  expect(renamed.active.session.name).toBe('Sennheiser HD 600')
  expect(renamed.active.session.base).toEqual([])
  expect(renamed.active.session.marks).toEqual(source.marks)
  expect(renamed.active.session.choices).toEqual(source.choices)

  // Replacing a non-empty base with an identical curve also avoids a backup.
  const withBase = initialLibrary(tuned())
  const sameCurve = editSession(withBase, { name: 'Renamed', base: [...tuned().base] })
  expect(sameCurve.others).toEqual([])
  expect(sameCurve.active.session.name).toBe('Renamed')
})

function mockIndexedDB(initial = new Map<number, unknown>(), options: {
  onInitialWrite?: () => void
  onRead?: (call: number) => void
  onRow?: (key: number) => void
  abortWrite?: (call: number) => boolean
} = {}) {
  const data = new Map<number, unknown>(initial)
  let readCount = 0
  let writeCount = 0
  const db = {
    close() {},
    transaction(_name: string, mode?: string) {
      if (mode !== 'readwrite') options.onRead?.(++readCount)
      let pending = 0
      const tx: {
        onabort?: () => void
        oncomplete?: () => void
        error?: Error
        aborted: boolean
        abort: () => void
        objectStore: () => {
          get: (k: number) => { result?: unknown; onsuccess?: () => void }
          count: () => { result: number }
          put: (v: unknown, k: number) => void
          delete: (k: number) => void
        }
      } = {
        aborted: false,
        abort() { this.aborted = true; queueMicrotask(() => this.onabort?.()) },
        objectStore() {
          return {
              count: () => ({ get result() { return data.size } }),
            get(k: number) {
              const req: { result?: unknown; onsuccess?: () => void } = {}
              pending++
              queueMicrotask(() => {
                if (mode === 'readwrite') {
                  if (++writeCount === 1) options.onInitialWrite?.()
                  if (options.abortWrite?.(writeCount)) { tx.abort(); return }
                } else options.onRow?.(k)
                req.result = structuredClone(data.get(k))
                req.onsuccess?.()
                if (!--pending && !tx.aborted) queueMicrotask(() => tx.oncomplete?.())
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
  const factory = {
    open() {
      const req: { result?: IDBDatabase; onupgradeneeded?: () => void; onsuccess?: () => void } = {}
      queueMicrotask(() => {
        req.result = db
        req.onsuccess?.()
      })
      return req
    },
  } as unknown as IDBFactory
  return { data, db, factory }
}

async function withMockBrowserStorage<T>(factory: IDBFactory, storedV1: string | null, run: () => Promise<T>) {
  const prevIDB = globalThis.indexedDB
  const prevLocal = globalThis.localStorage
  Object.defineProperty(globalThis, 'indexedDB', { value: factory, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (candidate: string) => candidate === key ? storedV1 : null },
    configurable: true,
    writable: true,
  })
  try {
    return await run()
  } finally {
    Object.defineProperty(globalThis, 'indexedDB', { value: prevIDB, configurable: true, writable: true })
    Object.defineProperty(globalThis, 'localStorage', { value: prevLocal, configurable: true, writable: true })
  }
}

test('simultaneous first-open multi-tab stale race adopts the winning tab cleanly without warning', async () => {
  const firstTab = initialLibrary(tuned())
  const { data, factory } = mockIndexedDB(new Map(), {
    onInitialWrite() {
      // Another tab committed revision 1 between our empty read and our initial save.
      data.set(0, { revision: 1, ids: [firstTab.active.id] })
      data.set(firstTab.active.id, structuredClone(firstTab.active))
    },
  })
  const store = await withMockBrowserStorage(factory, null, () => openSessions())
  expect(store.warning).toBeUndefined()
  expect(store.library.active.session).toEqual(firstTab.active.session)
  expect(store.save).toBeDefined()
  // Adopted tab is synchronized with revision 1 and can save cleanly.
  const next = editSession(store.library, { upperHz: 14000 })
  await store.save!(next)
  expect((data.get(0) as { revision: number }).revision).toBe(2)

  // If the retry after stale finds an empty DB, stale warning is still reported.
  let reads = 0
  const emptyRetry = mockIndexedDB(new Map(), {
    onInitialWrite() {
      data.clear()
      emptyRetry.data.set(0, { revision: 1, ids: [firstTab.active.id] })
    },
    onRead(call) {
      reads = call
      if (call === 2) emptyRetry.data.clear()
    },
  })
  const failed = await withMockBrowserStorage(emptyRetry.factory, null, () => openSessions())
  expect(reads).toBe(2)
  expect(failed.warning).toBe(stale)
})

function packedLibrary() {
  const originalEQ = { name: 'old.txt', base: focusDirection('mid', 2) }
  const packedEQ = { ...originalEQ, base: Float64Array.from(originalEQ.base) }
  const source = { ...tuned(), originalEQ }
  const recovery = { ...fresh(), originalEQ }
  const plain = initialLibrary(tuned()).active
  const records = new Map<number, unknown>([
    [0, { revision: 3, ids: [2, 1, 3] }],
    [1, plain],
    // Old readers accept this row but silently strip its only recovery curve.
    [2, { id: 2, title: 'Recovery', session: { ...recovery, originalEQ: packedEQ } }],
    [3, { id: 3, title: 'Packed', session: {
      ...source, base: Float64Array.from(source.base), originalEQ: packedEQ,
      choices: source.choices.map(c => ({ ...c, direction: Float64Array.from(c.direction) })),
    } }],
  ])
  return { records, source, recovery, plain }
}

// The previous app passes IDB rows straight to decodeSession, just like JSON.
function rollbackSession(row: unknown) {
  if (!row || typeof row !== 'object' || !('session' in row)) throw new Error('Missing session')
  // Version gate from e1112e0, before its decoder discarded unknown choice fields.
  const { version } = row.session as { version?: number }
  if (version !== undefined && version !== 1 && version !== 2) throw new Error('Invalid or unsupported session')
  return decodeSession(row.session)
}

test('a rollback refuses tagged downloads and stored rows, while a retry remains backward readable', async () => {
  const { data, factory } = mockIndexedDB()
  const store = await withMockBrowserStorage(factory, JSON.stringify(tuned()), openSessions)
  const history = store.library.active.session.choices
  const choices: Session['choices'] = [...history,
    { direction: focusDirection('high', 3), value: -0.4, balance: { version: 3, tracks: [1, 'tab'] } }]
  const edited = editSession(store.library, { choices })
  expect(edited.active.session.version).toBe(3)
  const imported = importSession(edited, JSON.stringify({ ...tuned(), choices }))
  const duplicated = duplicate(imported), copy = switchSession(duplicated, duplicated.others[0])
  const retry = retryBalance(copy)
  await store.save!(retry)

  for (const entry of retry.others) {
    const row = data.get(entry.id)
    const download = JSON.parse(sessionJSON(entry))
    expect(() => rollbackSession(row)).toThrow('Invalid or unsupported session')
    expect(() => rollbackSession({ session: download })).toThrow('Invalid or unsupported session')
    expect(decodeSession(download).choices).toStrictEqual(choices)
  }
  expect(rollbackSession(data.get(retry.active.id)).choices).toEqual([])
  const reopened = await withMockBrowserStorage(factory, null, openSessions)
  expect(reopened.library).toEqual(retry)
})

test('old tagged rows are not rewritten on open and are protected on export and the next edit', async () => {
  const source = tuned()
  source.choices[0].balance = { version: 3, tracks: [1] }
  const row = { id: 1, title: 'Early Balance', session: source }
  const { data, factory } = mockIndexedDB(new Map<number, unknown>([[0, { revision: 1, ids: [1] }], [1, row]]))
  const store = await withMockBrowserStorage(factory, null, openSessions)
  expect(data.get(1)).toBe(row)
  expect(data.get(0)).toEqual({ revision: 1, ids: [1] })
  expect(store.library.active.session.choices).toStrictEqual(source.choices)
  expect(JSON.parse(sessionJSON(row)).version).toBe(3)
  expect(source.version).toBe(2)
  await store.save!(editSession(store.library, { upperHz: 12000 }))
  expect(() => rollbackSession(data.get(1))).toThrow('Invalid or unsupported session')
  const reopened = await withMockBrowserStorage(factory, null, openSessions)
  expect(reopened.library.active.session).toEqual({ ...source, version: 3, upperHz: 12000 })

  // A new entry assembled from old data need not have gone through editSession.
  const added = { ...row, id: 2, title: 'Imported copy' }
  await reopened.save!({ active: added, others: [reopened.library.active] })
  expect(() => rollbackSession(data.get(2))).toThrow('Invalid or unsupported session')
  expect(added.session.version).toBe(2)
  const copied = await withMockBrowserStorage(factory, null, openSessions)
  expect(copied.library.active.session.choices).toStrictEqual(source.choices)
})

test('an existing library opens on the active row and preserves edits and new sessions made before repair', async () => {
  const { records, recovery, plain, source } = packedLibrary()
  const reads: number[] = []
  const { factory, data } = mockIndexedDB(records, { onRow: id => reads.push(id) })
  let atRender: number[] = []
  let draft!: Library
  const store = await withMockBrowserStorage(factory, null, () => openSessions(library => {
    atRender = reads.slice()
    draft = editSession(library, { upperHz: 14000 })
    draft = newSession(draft, 'Packed')
    draft = editSession(draft, { upperHz: 12000 })
  }))
  expect(atRender).toEqual([0, 2])
  const merged = finishOpening(store.library, draft)
  expect(merged.active.session).toBe(draft.active.session)
  expect(merged.active.title).toBe('Packed (2)')
  expect(merged.others[0].session).toEqual({ ...recovery, upperHz: 14000 })
  await store.save!(merged)
  expect(rollbackSession(data.get(3))).toEqual(source)
  expect(data.get(1)).toBe(plain)
  const reopened = await withMockBrowserStorage(factory, null, openSessions)
  expect(reopened.library).toEqual(merged)
})

test('an edit during startup cannot overwrite a concurrent change or detach inactive sessions', async () => {
  const active = initialLibrary(tuned()).active
  const other = { ...active, id: 2, title: 'Other' }
  const records = new Map<number, unknown>([[0, { revision: 3, ids: [1, 2] }], [1, active], [2, other]])
  const { factory, data } = mockIndexedDB(records)
  let draft!: Library
  const store = await withMockBrowserStorage(factory, null, () => openSessions(library => {
    draft = editSession(library, { upperHz: 14000 })
  }))
  const merged = finishOpening(store.library, draft)
  expect(merged.others).toEqual([other])
  expect(merged.active.session.upperHz).toBe(14000)
  const changed = { ...active, session: { ...active.session, upperHz: 9000 } }
  data.set(0, { revision: 4, ids: [2, 1] })
  data.set(1, changed)
  await expect(store.save!(merged)).rejects.toThrow(stale)
  expect(data.get(1)).toBe(changed)
  expect(JSON.parse(sessionJSON(merged.active)).upperHz).toBe(14000)
})

test('startup edits stay with their session when another tab opens a different one during the repair', async () => {
  const { records, recovery } = packedLibrary()
  const { data, factory } = mockIndexedDB(records, {
    onInitialWrite() { data.set(0, { revision: 4, ids: [1, 2, 3] }) },
  })
  const { plain, source } = packedLibrary()
  let draft!: Library
  const store = await withMockBrowserStorage(factory, null, () => openSessions(library => {
    draft = editSession(library, { upperHz: 16000 })
  }))
  expect(store.warning).toBeUndefined()
  const merged = finishOpening(store.library, draft)
  expect(merged.active.session).toEqual({ ...recovery, upperHz: 16000 })
  expect(merged.others.map(entry => entry.id)).toEqual([1, 3])
  await store.save!(merged)
  expect(rollbackSession(data.get(2))).toEqual({ ...recovery, upperHz: 16000 })
  expect(rollbackSession(data.get(3))).toEqual(source)
  expect(data.get(1)).toEqual(plain)
})

test('an invalid inactive session leaves early edits and their starting-sound backup downloadable, never writable', async () => {
  const { records, source } = packedLibrary()
  records.set(0, { revision: 3, ids: [1, 2, 3] })
  records.set(3, { id: 3, title: 'Broken', session: { ...source, choices: null } })
  const { factory, data } = mockIndexedDB(records)
  let draft!: Library
  const store = await withMockBrowserStorage(factory, null, () => openSessions(library => {
    draft = editSession(library, { base: [], upperHz: 16000 })
  }))
  const merged = finishOpening(store.library, draft)
  expect(JSON.parse(sessionJSON(merged.active)).upperHz).toBe(16000)
  expect(JSON.parse(sessionJSON(merged.others[0])).base).toEqual(tuned().base)
  expect(store.warning).toContain('haven’t been changed')
  expect(store.save).toBeUndefined()
  expect(data).toEqual(records)
})

test('extra rows or records under the wrong key cannot become a writable library', async () => {
  const { records } = packedLibrary()
  for (const bad of [new Map(records).set(5, { id: 5 }), new Map(records).set(1, records.get(3))]) {
    const { factory, data } = mockIndexedDB(bad)
    const store = await withMockBrowserStorage(factory, null, openSessions)
    expect(store.save).toBeUndefined()
    expect(store.warning).toContain('haven’t been changed')
    expect(data).toEqual(bad)
  }
})

test('mixed v1 records are repaired once so a rollback can read and edit every session without losing previous EQ', async () => {
  const { records, source, recovery, plain } = packedLibrary()
  const { data, factory } = mockIndexedDB(records)
  const store = await withMockBrowserStorage(factory, null, openSessions)
  expect(store.warning).toBeUndefined()
  expect(store.library.active.session).toEqual(recovery)
  expect(store.library.others[1].session).toEqual(source)
  expect(data.get(0)).toEqual({ revision: 4, ids: [2, 1, 3] })
  expect(data.get(1)).toBe(plain)

  expect(rollbackSession(data.get(2))).toEqual(recovery)
  expect(rollbackSession(data.get(3))).toEqual(source)
  const importedOther = importSession(store.library, sessionJSON(store.library.others[1])).active.session
  expect(importedOther.researchId).not.toBe(source.researchId)
  expect(importedOther).toEqual({ ...source, researchId: importedOther.researchId })

  const edited = editSession(switchSession(store.library, store.library.others[1]), { upperHz: 12000 })
  const dup = duplicate(edited)
  expect(dup.others[0].session.researchId).not.toBe(edited.active.session.researchId)
  await store.save!(dup)
  expect(rollbackSession(data.get(3))).toEqual(edited.active.session)
  expect(rollbackSession(data.get(dup.others[0].id))).toEqual(dup.others[0].session)
  const reopened = await withMockBrowserStorage(factory, null, openSessions)
  expect(reopened.library.active.session).toEqual(dup.active.session)
  expect(data.get(0)).toEqual({ revision: 5, ids: [3, dup.others[0].id, 2, 1] })
})

test('repair quota failure preserves the database, downloads and the next save including unchanged packed rows', async () => {
  const { records, source, recovery } = packedLibrary()
  const { data, factory } = mockIndexedDB(records, { abortWrite: call => call === 1 })
  const store = await withMockBrowserStorage(factory, null, openSessions)
  expect(store.warning).toBe(writeFailed)
  expect(data).toEqual(records)
  expect(store.library.active.session).toEqual(recovery)
  const importedOther = importSession(store.library, sessionJSON(store.library.others[1])).active.session
  expect(importedOther.researchId).not.toBe(source.researchId)
  expect(importedOther).toEqual({ ...source, researchId: importedOther.researchId })
  await store.save!(deleteSession(store.library, store.library.active.id))
  expect(data.get(0)).toEqual({ revision: 4, ids: [1, 3] })
  expect(data.has(2)).toBe(false)
  expect(rollbackSession(data.get(3))).toEqual(source)
})

test('a future-version row prevents any repair or overwrite of the library', async () => {
  const { records, source } = packedLibrary()
  records.set(3, { id: 3, title: 'Future', session: { ...source, version: 4 } })
  const { data, factory } = mockIndexedDB(records)
  const store = await withMockBrowserStorage(factory, null, openSessions)
  expect(store.warning).toBeDefined()
  expect(store.save).toBeUndefined()
  expect(data).toEqual(records)
})

// A tab whose saves can be held back or fail. Each save is listed with its sessions' titles and limits.
function slowTab(library: Library) {
  const saves: string[] = [], held: (() => void)[] = []
  const control = { hold: false, fail: undefined as string | undefined }
  const tab = new LibraryTab(library)
  tab.open({ library, async save(next) {
    saves.push([next.active, ...next.others].map(({ title, session }) => `${title} ${session.upperHz}`).join(', '))
    if (control.hold) await new Promise<void>(resolve => held.push(resolve))
    if (control.fail) throw new Error(control.fail)
  } })
  return { tab, saves, control, release() { control.hold = false; held.splice(0).forEach(resolve => resolve()) } }
}

test('a failed duplicate cannot absorb queued edits behind an in-flight save', async () => {
  const { factory } = mockIndexedDB(new Map(), { abortWrite: call => call === 4 })
  const store = await withMockBrowserStorage(factory, JSON.stringify(tuned()), openSessions)
  const tab = new LibraryTab(store.library)
  tab.open(store)
  const inFlight = tab.edit(editSession(tab.library, { upperHz: 12000 }))
  await Promise.resolve()
  await Promise.resolve()
  const latest = editSession(tab.library, { upperHz: 15000 })
  const edit = tab.edit(latest), transaction = tab.apply(tab.library, duplicate(tab.library))
  expect(await Promise.all([inFlight, edit, transaction])).toEqual([true, true, false])
  expect(tab.warning).toBe(writeFailed)
  expect(tab.library).toEqual(latest)
  const reopened = await withMockBrowserStorage(factory, null, openSessions)
  expect(reopened.library).toEqual(latest)
})

test('rapid edits share a save, and changes to the list have their own', async () => {
  const { tab, saves, control, release } = slowTab(initialLibrary({ ...tuned(), name: 'A' }))
  const limit = (upperHz: number) => tab.edit(editSession(tab.library, { upperHz }))
  await Promise.all([limit(9000), limit(9001)])
  expect(saves).toEqual(['A 9001'])
  control.hold = true
  const slow = limit(9002)
  await Promise.resolve()
  await Promise.resolve()
  const rest = [limit(9003), limit(9004), tab.edit(newSession(tab.library, 'B'), true), limit(9005), limit(9006)]
  release()
  expect(await Promise.all([slow, ...rest])).toEqual(Array(6).fill(true))
  expect(saves).toEqual(['A 9001', 'A 9002', 'A 9004', 'B undefined, A 9004', 'B 9006, A 9004'])
  expect(tab.unsaved).toBe(false)

  // A failed save is reported to its own edits only, and the next one includes them.
  control.fail = stale
  expect(await Promise.all([limit(9007), limit(9008)])).toEqual([false, false])
  expect([tab.warning, tab.unsaved]).toEqual([stale, true])
  control.fail = undefined
  expect(await limit(9009)).toBe(true)
  expect([tab.warning, tab.unsaved]).toEqual([undefined, false])
})

test('a reload waits for every save, including ones added meanwhile, and is refused if one failed', async () => {
  const { tab, saves, control, release } = slowTab(initialLibrary({ ...tuned(), name: 'A' }))
  const limit = (upperHz: number) => tab.edit(editSession(tab.library, { upperHz }))
  expect(await tab.settled()).toBe(true)
  control.hold = true
  void limit(9000)
  let settled: boolean | undefined
  const waiting = tab.settled().then(result => { settled = result })
  await Bun.sleep(1)
  void limit(9001)
  expect(settled).toBeUndefined()
  release()
  await waiting
  expect([settled, saves.at(-1)]).toEqual([true, 'A 9001'])
  control.fail = writeFailed
  void limit(9002)
  expect(await tab.settled()).toBe(false)
})

test('edits and new sessions made while the list is being saved keep both changes, in any order', async () => {
  const model = (library: Library) => changeStartingEQ(library, { name: 'Mine', base: focusDirection('low', 1), startingTarget: 'Imported' }, false)
  const start = newSession(initialLibrary({ ...tuned(), name: 'A' }), 'B')
  const [a] = start.others
  for (const [change, titles, opened] of [
    [duplicate, ['A', 'B', 'B · Copy', 'Mine · Imported EQ'], 'Mine · Imported EQ'],
    [(library: Library) => switchSession(library, a), ['A', 'B', 'Mine · Imported EQ'], 'Mine · Imported EQ'],
    [(library: Library) => renameSession(library, a.id, 'C'), ['B', 'C', 'Mine · Imported EQ'], 'Mine · Imported EQ'],
    [(library: Library) => deleteSession(library, a.id), ['B', 'Mine · Imported EQ'], 'Mine · Imported EQ'],
    [(library: Library) => newSession(library, 'C'), ['A', 'B', 'C', 'Mine · Imported EQ'], 'Mine · Imported EQ'],
  ] as const) {
    const { tab, saves, control, release } = slowTab(start)
    control.hold = true
    const first = tab.apply(tab.library, change(tab.library))
    await Promise.resolve()
    await Promise.resolve()
    expect(saves).toHaveLength(1)
    const edit = tab.edit(editSession(tab.library, { upperHz: 9000 })), added = tab.edit(model(tab.library), true)
    release()
    expect(await Promise.all([first, edit, added])).toEqual([true, true, true])
    const entries = [tab.library.active, ...tab.library.others]
    expect(entries.map(entry => entry.title).sort()).toEqual([...titles])
    expect(entries.find(entry => entry.title === 'B')!.session.upperHz).toBe(9000)
    expect(tab.library.active.title).toBe(opened)
    expect(saves.at(-1)).toBe(entries.map(({ title, session }) => `${title} ${session.upperHz}`).join(', '))
    expect(tab.unsaved).toBe(false)
  }
})

test('without room for a change, only opening an existing session still works', async () => {
  const start = newSession(initialLibrary({ ...tuned(), name: 'A' }), 'B')
  const { tab, control } = slowTab(start)
  control.fail = writeFailed
  let opened = 0
  for (const next of [duplicate(start), newSession(start, 'C'), renameSession(start, 1, 'C'), deleteSession(start, 1)]) {
    expect(await tab.apply(start, next, () => { opened++ })).toBe(false)
    expect(tab.library).toBe(start)
  }
  expect(await tab.apply(start, switchSession(start, start.others[0]), () => { opened++ })).toBe(true)
  expect([tab.library.active.title, tab.unsaved, tab.warning, opened]).toEqual(['A', true, writeFailed, 1])
})

test('researchId persists across normal edits and decode, and regenerates on forks and new baselines', () => {
  const a = fresh(), b = fresh()
  expect(isUuidV4(a.researchId)).toBe(true)
  expect(isUuidV4(b.researchId)).toBe(true)
  expect(a.researchId).not.toBe(b.researchId)

  // Legacy saved sessions without researchId decode cleanly without inventing one.
  const legacyRaw = { ...a }
  delete legacyRaw.researchId
  expect(decodeSession(legacyRaw).researchId).toBeUndefined()
  expect(decodeSession({ ...a, researchId: 'not-a-uuid' }).researchId).toBeUndefined()
  expect(decodeSession(a).researchId).toBe(a.researchId)

  const source = tuned()
  const lib = initialLibrary(source)
  // Ordinary edits preserve researchId so re-exports stay grouped under one preset.
  expect(editSession(lib, { upperHz: 14000 }).active.session.researchId).toBe(source.researchId)
  // Forking or changing starting EQ / model assigns a fresh researchId.
  const dup = duplicate(lib)
  expect(isUuidV4(dup.others[0].session.researchId)).toBe(true)
  expect(dup.others[0].session.researchId).not.toBe(source.researchId)
  const changedModel = changeModel(lib, 'Other model', false)
  expect(isUuidV4(changedModel.active.session.researchId)).toBe(true)
  expect(changedModel.active.session.researchId).not.toBe(source.researchId)
  const changedEq = changeStartingEQ(lib, { name: source.name, base: focusDirection('low', 1), startingTarget: 'Diamond' }, true)
  expect(isUuidV4(changedEq.active.session.researchId)).toBe(true)
  expect(changedEq.active.session.researchId).not.toBe(source.researchId)
  const replacedBase = editSession(lib, { base: focusDirection('mid', 2), startingTarget: 'Diamond' })
  expect(isUuidV4(replacedBase.active.session.researchId)).toBe(true)
  expect(replacedBase.active.session.researchId).not.toBe(source.researchId)
  expect(replacedBase.others[0].session.researchId).toBe(source.researchId)
})

test('mark stimulus survives save, decode and undo while remaining optional on legacy marks', () => {
  const s = {
    ...tuned(),
    marks: [
      { lo: 3000, hi: 3400, db: -2, pass: 1, excluded: false, stimulus: 'noise' as const },
      { lo: 7000, hi: 7500, db: 1.5, pass: 1, excluded: false, stimulus: 'tone' as const },
      { lo: 9000, hi: 9500, db: -1, pass: 2, excluded: false },
    ],
    sweepUndo: [],
  }
  const decoded = decodeSession(JSON.parse(JSON.stringify(s)))
  expect(decoded.marks[0].stimulus).toBe('noise')
  expect(decoded.marks[1].stimulus).toBe('tone')
  expect('stimulus' in decoded.marks[2]).toBe(false)
  const badStim = decodeSession({ ...s, marks: [{ ...s.marks[0], stimulus: 'chirp' }] })
  expect('stimulus' in badStim.marks[0]).toBe(false)

  const edited = remember(decoded, 0, [{ ...decoded.marks[0], db: -4 }, decoded.marks[1], decoded.marks[2]])
  const redecoded = decodeSession(JSON.parse(JSON.stringify({ ...decoded, ...edited })))
  expect(undo(redecoded).marks[0].stimulus).toBe('noise')
})

test('mark slope survives save, decode and undo, and invalid or normal slopes are dropped', () => {
  const plain = { lo: 3000, hi: 3400, db: -2, pass: 1, excluded: false }
  const s = { ...tuned(), marks: [{ ...plain, slope: [-.7, 1] as [number, number] }], sweepUndo: [] }
  const decoded = decodeSession(JSON.parse(JSON.stringify(s)))
  expect(decoded.marks[0].slope).toEqual([-.7, 1])
  for (const slope of [[0, 0], [3, 0], [NaN, 0], [1], 'steep', null]) {
    expect('slope' in decodeSession({ ...s, marks: [{ ...plain, slope }] }).marks[0]).toBe(false)
  }

  // Changing only the slope is an edit that Undo can reverse.
  const edited = remember(decoded, 0, [{ ...decoded.marks[0], slope: [0, .4] }])
  const redecoded = decodeSession(JSON.parse(JSON.stringify({ ...decoded, ...edited })))
  expect(redecoded.marks[0].slope).toEqual([0, .4])
  expect(undo(redecoded).marks[0].slope).toEqual([-.7, 1])

  // Recovering a collapsed span from its undo takes only the coordinates.
  const collapsed = { ...s, settings: { ...s.settings, high: 3400 }, marks: [{ ...plain, lo: 3400 }], sweepUndo: [{ kind: 'edit', index: 0, mark: s.marks[0] }] }
  expect(decodeSession(collapsed).marks[0]).toEqual(plain)
})

test('importSession preserves researchId on cross-device transfer and mints a fresh one on collision or legacy import', () => {
  const source = tuned()
  const file = sessionJSON(initialLibrary(source).active)

  // Importing into a library with a different session preserves researchId (cross-device transfer).
  const otherLibrary = initialLibrary(fresh())
  const transferred = importSession(otherLibrary, file)
  expect(transferred.active.session.researchId).toBe(source.researchId)

  // Importing again into a library that already holds that researchId (active or in others) mints a new ID.
  const collidingActive = importSession(transferred, file)
  expect(isUuidV4(collidingActive.active.session.researchId)).toBe(true)
  expect(collidingActive.active.session.researchId).not.toBe(source.researchId)

  const switched = switchSession(collidingActive, collidingActive.others[0])
  const collidingOther = importSession(switchSession(switched, switched.others[0]), file)
  expect(isUuidV4(collidingOther.active.session.researchId)).toBe(true)
  expect(collidingOther.active.session.researchId).not.toBe(source.researchId)

  // Legacy JSON without researchId receives a newly minted UUID v4 on import.
  const legacy = { ...source }
  delete legacy.researchId
  const importedLegacy = importSession(otherLibrary, JSON.stringify(legacy))
  expect(isUuidV4(importedLegacy.active.session.researchId)).toBe(true)
})

test('sweeps play at full strength unless they build on a starting EQ', () => {
  const marks = [{ lo: 5200, hi: 6000, db: -4, excluded: false, pass: 1 }]
  const reopen = (s: Session) => decodeSession(JSON.parse(JSON.stringify(s)))
  const preset = { name: 'Diamond', base: Array(N).fill(2), startingTarget: 'Diamond' as const }
  const start = initialLibrary(fresh())
  expect(start.active.session.sweepMode).toBe('full')

  // Choosing or removing a starting EQ before the first mark follows the default.
  const chosen = editSession(start, preset)
  expect(chosen.active.session.sweepMode).toBe('partial')
  expect(editSession(chosen, { base: [], startingTarget: undefined }).active.session.sweepMode).toBe('full')

  // With marks, a different starting EQ or model opens a new session instead.
  const marked = editSession(start, { marks })
  expect(changeStartingEQ(marked, preset, false).active.session.sweepMode).toBe('partial')
  expect(changeStartingEQ(editSession(chosen, { marks }), { name: '', base: [] }, false).active.session.sweepMode).toBe('full')
  expect(changeModel(editSession(chosen, { marks }), 'Other', false).active.session.sweepMode).toBe('full')

  // An unmarked save picks up the new default. A marked one keeps what was heard.
  expect(reopen({ ...fresh(), sweepMode: 'partial' }).sweepMode).toBe('full')
  expect(reopen({ ...fresh(), sweepMode: 'partial', marks }).sweepMode).toBe('partial')
  expect(reopen({ ...fresh(), ...preset, sweepMode: 'full', marks }).sweepMode).toBe('full')
})
