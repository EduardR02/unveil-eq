import { expect, test } from 'bun:test'
import { add, flat, N } from '../src/grid'
import { propose } from '../src/inference'
import { matchLoop, playbackTrim } from '../src/loudness'
import { indexModels, matchModels } from '../src/ModelPicker'
import { refinement } from '../src/refinement'
import { decodeSession, defaults, fresh, idCurve, type Session } from '../src/session'
import { remember, undo } from '../src/sweep-history'
import { move } from '../src/sweep-model'
import { reviewedLayers, reviewStrengths } from '../src/sweepReview'
import { limitEQ } from '../src/upperEQ'

function sessionWithMarks(marks: Session['marks'], upperHz?: number): Session {
  return { ...fresh(), sweepMode: 'full', marks, upperHz }
}

test('refinement marks pad inaudible and returns original curve when both axes are above upperHz', () => {
  const s = sessionWithMarks([
    { lo: 12000, hi: 13500, db: -5, pass: 1, excluded: false },
    { lo: 14500, hi: 16000, db: 4, pass: 1, excluded: false },
  ], 6000)
  const levels = reviewStrengths(s)
  const total = limitEQ(reviewedLayers(s).correction, s.upperHz)
  const pad = refinement(s, [[0], [1]], levels, total)

  expect(pad.inaudible).toBe(true)
  expect(pad.curve({ x: 0, y: 0 })).toBe(total)
  expect(pad.curve({ x: 1, y: 1 })).toBe(total)
  expect(pad.curve({ x: 0.25, y: 0.75 })).toBe(total)
  expect(pad.curve({ x: null, y: 0 })).toBe(total)
  expect(pad.endpoints.a.curve).toBe(total)
  expect(pad.endpoints.b.curve).toBe(total)
  expect(pad.midpoint).toBe(total)
})

test('refinement handles mixed-level axes above upperHz as inaudible no-op', () => {
  const s = sessionWithMarks([
    { lo: 11500, hi: 12500, db: -4, pass: 1, excluded: false },
    { lo: 12800, hi: 13800, db: -3, pass: 1, excluded: false },
    { lo: 15000, hi: 16500, db: 3, pass: 1, excluded: false },
  ], 5000)
  s.reviews = [{ indices: [0], strength: 0.4, after: 0, guided: false, local: 'set' }]
  const levels = reviewStrengths(s)
  const total = limitEQ(reviewedLayers(s).correction, s.upperHz)
  const pad = refinement(s, [[0, 1], [2]], levels, total)

  expect(pad.start.x).toBeNull()
  expect(pad.inaudible).toBe(true)
  expect(pad.curve({ x: 0.5, y: 0.5 })).toBe(total)
  expect(pad.curve({ x: 0, y: 1 })).toBe(total)
})

test('refinement returns original curve when only an inaudible axis moves, and updates when audible axis moves', () => {
  const s = sessionWithMarks([
    { lo: 800, hi: 1200, db: -4, pass: 1, excluded: false },
    { lo: 14000, hi: 16000, db: -5, pass: 1, excluded: false },
  ], 6000)
  const levels = reviewStrengths(s)
  const total = limitEQ(reviewedLayers(s).correction, s.upperHz)
  const pad = refinement(s, [[0], [1]], levels, total)

  expect(pad.inaudible).toBe(false)
  expect(pad.curve(pad.start)).toBe(total)
  // Moving only the inaudible Y axis produces zero delta, so curve returns total directly.
  expect(pad.curve({ x: pad.start.x, y: 0 })).toBe(total)
  expect(pad.curve({ x: pad.start.x, y: 0.35 })).toBe(total)
  // Moving the audible X axis produces a distinct curve.
  const moved = pad.curve({ x: 0.5, y: pad.start.y })
  expect(moved).not.toBe(total)
  expect(moved.some((db, i) => db !== total[i])).toBe(true)
})

test('ModelPicker indexModels and matchModels match punctuation-insensitively and respect limit', () => {
  const names = [
    'Sennheiser HD 600',
    'Sennheiser HD 650',
    'Sennheiser HD 660S2',
    'Beyerdynamic DT-770 Pro (80 Ω)',
    'Moondrop Chu II',
    'Focal Élan',
  ]
  const entries = indexModels(names)

  expect(entries[0]).toMatchObject({ name: 'Sennheiser HD 600', text: 'sennheiserhd600' })
  expect(entries[3]).toMatchObject({ name: 'Beyerdynamic DT-770 Pro (80 Ω)', text: 'beyerdynamicdt770pro80ω' })

  expect(matchModels(entries, 'HD600')).toEqual(['Sennheiser HD 600'])
  expect(matchModels(entries, 'HD 600')).toEqual(['Sennheiser HD 600'])
  expect(matchModels(entries, '600 senn')).toEqual(['Sennheiser HD 600'])
  expect(matchModels(entries, 'dt 770 80')).toEqual(['Beyerdynamic DT-770 Pro (80 Ω)'])
  expect(matchModels(entries, 'élan')).toEqual(['Focal Élan'])
  expect(matchModels(entries, '')).toEqual([])
  expect(matchModels(entries, '   ---   ')).toEqual([])
  const ranked = indexModels(['Denon AH-D600', 'Sennheiser HD 600S', 'Sennheiser HD 600'])
  for (const query of ['hd600', 'hd 600']) expect(matchModels(ranked, query)).toEqual(['Sennheiser HD 600', 'Sennheiser HD 600S', 'Denon AH-D600'])
  expect(matchModels(ranked, 'hd600', 1)).toEqual(['Sennheiser HD 600'])

  const many = indexModels(Array.from({ length: 100 }, (_, i) => `Model HD ${i}`))
  expect(matchModels(many, 'hd')).toHaveLength(60)
  expect(matchModels(many, 'hd', 10)).toHaveLength(10)
})

test('neutral endpoints in adaptive/full modes match total-centered endpoints and off mode is as loud', () => {
  const leftPower = flat(), rightPower = flat()
  leftPower[192] = 0.5
  rightPower[672] = 0.5
  const power = { leftPower, rightPower, reference: 1 }
  const boost = flat().map((_, i) => i < 100 ? 6 : 0)
  const total = add(idCurve, boost)

  const flatSetting = { curve: idCurve }
  const neutral = { center: flatSetting, a: flatSetting, b: flatSetting }
  const exact = { center: { curve: total }, a: { curve: total }, b: { curve: total } }

  for (const mode of ['adaptive', 'full'] as const) {
    const mNeutral = matchLoop(power, { mode, ...neutral })
    const mExact = matchLoop(power, { mode, ...exact })
    expect(mNeutral.limitDb).toBe(0)
    expect(mNeutral.anchorDb).toBe(0)
    expect(playbackTrim(mNeutral, total)).toBe(playbackTrim(mExact, total))
  }

  // Turning matching off keeps the level of what is already playing.
  const adaptive = playbackTrim(matchLoop(power, { mode: 'adaptive', ...exact }), total)
  expect(playbackTrim(matchLoop(power, { mode: 'off', ...exact }), total)).toBeCloseTo(adaptive, 10)
})

const original = { lo: 3000, hi: 3200, db: -2, excluded: false, pass: 1 }

test('a grip cannot collapse a moved mark after narrowing either sweep limit', () => {
  for (const grip of ['hi', 'lo'] as const) {
    const high = grip === 'hi'
    const edge = move(original, 'center', high ? 12 : -12, defaults)
    const settings = { ...defaults, ...(high ? { high: 16000 } : { low: 2000 }) }
    if (high) expect(edge.lo).toBeGreaterThan(settings.high)
    else expect(edge.hi).toBeLessThan(settings.low)
    for (const delta of [-1 / 96, 1 / 96]) {
      const moved = move(edge, grip, delta, settings)
      expect(moved).toEqual(edge)
      const session = { ...sessionWithMarks([original]), settings }
      const saved = { ...session, ...remember(session, 0, [moved]) }
      const decoded = decodeSession(JSON.parse(JSON.stringify(saved)))
      expect(decoded.marks).toEqual([edge])
      expect(undo(decoded).marks).toEqual([original])
    }
  }
})

test('existing sub-minimum marks can grow to either limit but cannot shrink further', () => {
  const narrow = { ...original, lo: 19800, hi: 19900 }
  const tightSettings = { ...defaults, low: 19600 }
  const hiUp = move(narrow, 'hi', 0.1, defaults)
  const loDown = move(narrow, 'lo', -0.1, tightSettings)
  expect(hiUp).toEqual({ ...narrow, hi: 20000 })
  expect(loDown).toEqual({ ...narrow, lo: 19600 })
  expect(move(narrow, 'hi', -0.1, defaults)).toEqual(narrow)
  expect(move(narrow, 'lo', 0.1, tightSettings)).toEqual(narrow)
  const marks = [narrow, hiUp, loDown]
  expect(decodeSession(sessionWithMarks(marks)).marks).toEqual(marks)
})

test('a saved collapsed grip recovers its last span through later edits, without losing other changes', () => {
  const other = { ...original, lo: 4000, hi: 4500 }
  const session = sessionWithMarks([other, original])
  session.settings.high = 16000
  const collapsed = { ...original, lo: 18750, hi: 18750, db: -3, excluded: true }
  const edit = remember(session, 1, [other, collapsed])
  const removed = remember(edit, 0, [collapsed])
  const saved = { ...session, ...removed }
  const decoded = decodeSession(JSON.parse(JSON.stringify(saved)))
  const recovered = { ...original, db: -3, excluded: true }
  expect(decoded.marks).toEqual([recovered])
  expect(undo(decoded).marks).toEqual([other, recovered])
  expect(undo(undo(decoded)).marks).toEqual(session.marks)
  expect(decodeSession(decoded).marks).toEqual([recovered])
})

test('invalid marks cannot borrow an unrelated inverse or bypass validation', () => {
  const collapsed = { ...original, lo: 18750, hi: 18750 }
  const session = sessionWithMarks([collapsed])
  session.settings.high = 16000
  const edit = { kind: 'edit', index: 0, mark: original }
  expect(() => decodeSession(session)).toThrow()
  expect(() => decodeSession({ ...session, sweepUndo: [edit, { kind: 'delete', index: 0, mark: original }, { kind: 'add', index: 0 }] })).toThrow()
  expect(() => decodeSession({ ...session, sweepUndo: [{ ...edit, mark: collapsed }] })).toThrow()
  for (const mark of [{ ...collapsed, pass: 2 }, { ...collapsed, hi: 18000 }, { ...original, hi: original.lo }, { ...collapsed, db: NaN }]) {
    expect(() => decodeSession({ ...session, marks: [mark], sweepUndo: [edit] })).toThrow()
  }
})

test('a revisit with cancelling in-band variance stops instead of proposing NaN gains', () => {
  // Complete broad coverage first. Two overlapping sub-50 Hz shelves then
  // cause drift on the first line. Its residual is constant in 50–10000 Hz,
  // with E[x²] - E[x]² slightly negative after normalization.
  const history: Session['choices'] = []
  for (let i = 0; i < 4; i++) history.push({ direction: propose(history, 37).direction, value: null })
  const shelf = (end: number) => Array.from({ length: N }, (_, i) => i < end ? 6 : 0)
  history.push({ direction: shelf(100), value: 0 }, { direction: shelf(32), value: 0.8 })
  expect(propose(history, 37)).toEqual({ done: true, reason: 'stable', direction: [] })
})
