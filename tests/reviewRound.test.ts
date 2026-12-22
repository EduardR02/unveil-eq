import { expect, test } from 'bun:test'
import { add, at, flat, hz } from '../src/grid'
import { focusDirection, guidedCount, preference, propose, roundLimit } from '../src/inference'
import { decodeSession, fresh, type Session } from '../src/session'
import { restoreMarks, reviewCurve, reviewDue, reviewPair, selectReview, strengthAt, turnOffMarks, withReview } from '../src/reviewRound'
import { buildPassages, reviewSelector } from '../src/passage'
import { reviewableMarks, reviewedLayers, reviewStrengths } from '../src/sweepReview'
import { limitEQ, previewEQ } from '../src/upperEQ'
import { remember, undo } from '../src/sweep-history'
import { padReview, refinement, splitMarks, suggestAxes, type Axes } from '../src/refinement'

function marked(): Session {
  const session = fresh()
  session.sweepMode = 'full'
  session.seed = 81
  session.marks = [
    { lo: 4290, hi: 5150, db: 5, pass: 1, excluded: false },
    { lo: 4850, hi: 5770, db: -3, pass: 2, excluded: false },
    { lo: 7900, hi: 8800, db: 5, pass: 1, excluded: true },
  ]
  return session
}

const round = { indices: [0], guided: true, flip: false }

test('after Balance, estimates stay identical across preview, save, reload and explicit overrides', () => {
  const s = marked()
  s.sweepMode = 'partial'
  s.choices = [{ direction: focusDirection('high', 0), value: 0.4 }]
  const mix = (s: Session) => add(reviewedLayers(s).correction, preference(s.choices))
  const levels = reviewStrengths(s)
  const before = mix(s)
  const manual = { ...round, guided: false, restore: true }
  const pair = reviewPair(s, manual, preference(s.choices), null)
  const delta = (a: Float64Array, b: Float64Array) => Math.max(...a.map((v, i) => Math.abs(v - b[i])))
  expect(delta(reviewCurve(pair, 2 * levels[0] - 1), before)).toBeLessThan(1e-10)
  const saved = decodeSession(JSON.parse(JSON.stringify(withReview(s, manual, 0.64))))
  expect(delta(reviewCurve(pair, 0.28), mix(saved))).toBeLessThan(1e-10)
  expect(reviewStrengths(saved)).toEqual([0.64, levels[1], 1])
  expect(reviewStrengths({ ...saved, sweepMode: 'full' })).toEqual([0.64, 1, 1])
  const kept = withReview(s, round, 1)
  expect(mix(kept)).toEqual(before)
  expect(reviewStrengths({ ...kept, sweepMode: 'full' })).toEqual([levels[0], 1, 1])
  const full = { ...s, sweepMode: 'full' as const }
  expect(reviewStrengths({ ...withReview(full, round, 1), sweepMode: 'partial' })).toEqual([1, levels[1], 1])
  const pad = refinement(s, [[0], [1]], levels, before)
  const point = { x: 0.8, y: 0.3 }
  const both = { ...s, reviews: [padReview([[0], [1]], point, 1)] }
  expect(delta(pad.curve(point), mix(both))).toBeLessThan(1e-10)
  expect(reviewedLayers(both).compensation).toEqual(flat())
})

test('later counter-marks cannot revise the strength heard in an earlier music check', () => {
  const treble = { lo: 7800, hi: 8200, db: -5, pass: 1, excluded: false }
  const bass = { ...treble, lo: 100, hi: 150, db: 3 }
  const s: Session = { ...fresh(), sweepMode: 'partial', marks: [bass, treble] }
  const saved = withReview(s, { ...round, indices: [1, 0] }, 1)
  const next = [...s.marks, { ...treble, db: 5, pass: 2 }]
  const added = { ...saved, ...remember(saved, 2, next), pass: 2 }
  expect(reviewStrengths(added)).toEqual([0.5, 0.6, 0])
  expect(reviewStrengths({ ...added, sweepMode: 'full' })).toEqual([0.5, 0.6, 1])
  const deleted = decodeSession(JSON.parse(JSON.stringify({ ...added, ...remember(added, 1, [bass, next[2]]) })))
  expect(reviewStrengths(deleted)).toEqual([0.5, 0])
  const restored = { ...deleted, ...undo(deleted) }
  expect(reviewedLayers(restored)).toEqual(reviewedLayers(added))
  expect(reviewedLayers({ ...restored, ...undo(restored) })).toEqual(reviewedLayers(saved))
  expect(() => decodeSession({ ...saved, reviews: [{ ...saved.reviews![0], from: [0.75] }] })).toThrow()
})

test('Turn on remembers unequal estimates after changing the default, saving and reloading', () => {
  const s = marked()
  s.sweepMode = 'partial'
  const levels = reviewStrengths(s)
  const off = turnOffMarks([0, 1], levels, 0)
  const reopened = decodeSession(JSON.parse(JSON.stringify({ ...s, sweepMode: 'full', reviews: [off] })))
  expect(reviewStrengths(reopened)).toEqual([0, 0, 1])
  const restored = restoreMarks(reopened, [1, 0])
  expect(reviewStrengths({ ...reopened, reviews: [off, restored] })).toEqual(levels)
  expect(reviewedLayers({ ...reopened, reviews: [off, restored] })).toEqual(reviewedLayers(s))
})

test('turning marks on after other changes restores their own levels, including the second pad axis', () => {
  const s = marked()
  s.sweepMode = 'partial'
  s.marks.push({ lo: 1200, hi: 1600, pass: 1, db: -3, excluded: false })
  const adjusted = padReview([[0], [1]], { x: 0.34, y: 0.71 }, 0)
  const off = padReview([[0], [1]], { x: 0, y: 0 }, 0)
  s.reviews = [adjusted, off, { indices: [3], strength: 0.82, local: 'set', after: 0, guided: false }]
  expect(reviewStrengths(s)).toEqual([0, 0, 1, 0.82])
  const single = restoreMarks(s, [1])
  expect(reviewStrengths({ ...s, reviews: [...s.reviews, single] })).toEqual([0, 0.71, 1, 0.82])
  const restored = decodeSession(JSON.parse(JSON.stringify({ ...s, reviews: [...s.reviews, restoreMarks(s, [1, 0])] })))
  expect(reviewStrengths(restored)).toEqual([0.34, 0.71, 1, 0.82])
  expect(reviewedLayers(restored)).toEqual(reviewedLayers({ ...s, reviews: [adjusted, s.reviews[2]] }))
})

test('two-axis edits save both strengths atomically and replay the exact full mix after a reload', () => {
  const s = marked()
  s.upperHz = 8900
  s.marks.push({ ...s.marks[0], lo: 8590, hi: 9240, db: -6 })
  s.base = focusDirection('mid', 1)
  s.choices = [{ direction: focusDirection('high', 0), value: 0.4 }]
  s.reviews = [{ indices: [0], strength: 0.55, after: 1, guided: false },
    { indices: [1, 3], strength: 0, after: 1, guided: false, local: 'set' }]
  const manual = flat().map((_, i) => 3 / (1 + (6800 / hz(i)) ** 4))
  const raw = preference(s.choices)
  function mix(session: Session) {
    const { correction, compensation } = reviewedLayers(session)
    return add(add(limitEQ(correction, session.upperHz), limitEQ(add(raw, compensation), session.upperHz)), manual)
  }
  const levels = reviewStrengths(s), total = mix(s)
  const axes = splitMarks(s.marks, levels, [3, 0, 1])!
  expect(axes).toEqual([[0], [1, 3]])
  const pad = refinement(s, axes, levels, total)
  expect(pad.curve(pad.start)).toBe(total)
  for (const point of [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 0.26, y: 0.92 }]) {
    const heard = pad.curve(point)
    const saved = decodeSession(JSON.parse(JSON.stringify({ ...s, reviews: [...s.reviews!, padReview(axes, point, 1)] })))
    expect(reviewStrengths(saved)).toEqual([point.x, point.y, 1, point.y])
    const replay = mix(saved)
    expect(Math.max(...heard.map((db, i) => Math.abs(db - replay[i])))).toBeLessThan(1e-10)
    expect(at(heard, 9000)).toBe(at(manual, 9000))
    expect(mix({ ...saved, reviews: saved.reviews!.slice(0, -1) })).toEqual(total)
  }
})

test('the second group alone can change the mix and repeated selections never average strengths', () => {
  const s = marked(), axes: Axes = [[0], [1]]
  const full = reviewedLayers(s).correction
  const pad = refinement(s, axes, [1, 1, 1], full)
  const point = { x: 1, y: 0 }
  const reduced = reviewedLayers({ ...s, reviews: [padReview(axes, point, 0)] }).correction
  expect(at(reduced, 5300)).toBeGreaterThan(at(full, 5300) + 2)
  expect(at(pad.curve(point), 5300)).toBeCloseTo(at(reduced, 5300), 9)
  const marks = [...s.marks.slice(0, 2), { ...s.marks[0], lo: 1000, hi: 1200 }]
  expect(splitMarks(marks, [1, 1, 1], [0, 1, 2])).toEqual([[1], [2, 0]])
})

test('mixed groups keep every saved strength until that axis moves, including across reload and undo', () => {
  const s = marked()
  s.marks = [500, 1400, 5100, 7400].map((f, i) => ({
    ...s.marks[0], lo: f / 1.08, hi: f * 1.08, db: i % 2 ? 4 : -3,
  }))
  s.reviews = [{ indices: [0, 1, 2, 3], strength: 1, from: [0.625, 0, 1, 0.3], after: 0, local: 'scale', guided: false }]
  const levels = reviewStrengths(s), total = reviewedLayers(s).correction
  const axes = splitMarks(s.marks, levels, [3, 0, 1, 2])!
  expect(axes).toEqual([[0, 2], [1, 3]])
  const pad = refinement(s, axes, levels, total)
  expect(pad.start).toEqual({ x: null, y: null })
  expect(pad.curve(pad.start)).toBe(total)
  for (const point of [{ x: 0, y: null }, { x: null, y: 0.5 }, { x: 0.85, y: 0.5 }]) {
    const change = padReview(axes, point, 0)
    const saved = decodeSession(JSON.parse(JSON.stringify({ ...s, reviews: [...s.reviews, change] })))
    expect(reviewStrengths(saved)).toEqual([point.x ?? 0.625, point.y ?? 0, point.x ?? 1, point.y ?? 0.3])
    const heard = pad.curve(point), replay = reviewedLayers(saved).correction
    expect(Math.max(...heard.map((db, i) => Math.abs(db - replay[i])))).toBeLessThan(1e-10)
    expect(reviewedLayers({ ...saved, reviews: saved.reviews!.slice(0, -1) }).correction).toEqual(total)
  }
})

test('three different cuts split at the widest gap without leveling the closer pair', () => {
  const s = marked()
  s.marks = [200, 5400, 5600].map(f => ({ ...s.marks[1], lo: f / 1.08, hi: f * 1.08 }))
  s.reviews = [{ indices: [0, 1, 2], strength: 1, from: [0.625, 0, 0.4], after: 0, local: 'scale', guided: false }]
  const levels = reviewStrengths(s), total = reviewedLayers(s).correction
  const axes = splitMarks(s.marks, levels, [2, 0, 1])!
  expect(axes).toEqual([[0], [1, 2]])
  const pad = refinement(s, axes, levels, total)
  expect(pad.start).toEqual({ x: 0.625, y: null })
  const point = { ...pad.start, x: 1 }
  const change = padReview(axes, point, 0)
  expect(reviewStrengths({ ...s, reviews: [...s.reviews, change] })).toEqual([1, 0, 0.4])
  expect(pad.curve(pad.start)).toBe(total)
})

test('live review favors the largest remaining corrections without requiring a recording', () => {
  const s = marked()
  s.marks = [1000, 2500, 5900, 11000].map((f, i) =>
    ({ ...s.marks[0], lo: f / 1.08, hi: f * 1.08, db: [-2, -3, -6, -8][i] }))
  s.upperHz = 9000
  const total = reviewedLayers(s).correction
  expect(selectReview(s, total)).toEqual([2])
  expect(suggestAxes(s, [1, 1, 1, 1], total)).toEqual([[1], [2]])
  s.marks[2].excluded = true
  s.marks[1].excluded = true
  expect(selectReview(s, total)).toEqual([0])
  expect(suggestAxes(s, [1, 1, 1, 1], total)).toBeUndefined()
})

test('a cut centered above the limit stays reviewable if its lower shoulder reaches the mix', () => {
  const s = marked()
  s.upperHz = 8000
  s.marks[1] = { ...s.marks[1], lo: 7000, hi: 11000, db: -6 }
  s.marks.push({ ...s.marks[1], lo: 13000, hi: 15000 })
  const total = limitEQ(reviewedLayers(s).correction, s.upperHz)
  expect(at(total, 7500)).toBeLessThan(-0.3)
  expect(at(total, 8800)).toBe(0)
  expect(reviewableMarks(s.marks, s.upperHz)).toEqual([true, true, false, false])
  expect(suggestAxes(s, [1, 1, 1, 1], total)).toEqual([[0], [1]])
})

test('a broad mark beyond the upper limit can still qualify for review below the cutoff', () => {
  const s = marked()
  s.marks = [{ ...s.marks[0], lo: 8100, hi: 15500, db: -6 }]
  s.choices = [{ direction: focusDirection('high', 0), value: 0.2 }]
  s.upperHz = 8000
  expect(reviewableMarks(s.marks, s.upperHz)).toEqual([true])
  expect(reviewDue(s)).toBe(true)
})

test('automatic pair suggestions need independent contrast on the same passage', () => {
  const s = marked()
  s.marks = [375, 1000, 2200].map((f, i) => ({ ...s.marks[0], lo: f / 1.08, hi: f * 1.08, db: i ? -4 : 6 }))
  const total = reviewedLayers(s).correction
  const rate = 8000, levels = [1, 1, 1]
  function suggest(notes: number[]) {
    const samples = Float32Array.from({ length: 3 * rate }, (_, i) =>
      notes.reduce((sum, f) => sum + 0.1 * Math.sin(2 * Math.PI * i * f / rate), 0))
    const review = reviewSelector(buildPassages(rate, samples))
    return suggestAxes(s, levels, total, (a, m, b) => review(a, m, null, b)?.coverage ?? 0)
  }
  expect(suggest([375, 1000])).toBeUndefined()
  expect(suggest([1000, 2200, 1600])).toEqual([[1], [2]])
})

test('finishing early, on ties or at the round limit allows a separate optional check', () => {
  const s = marked()
  expect(reviewDue(s)).toBe(false)
  for (const value of [0.35, -0.15, null, null]) {
    const proposal = propose(s.choices, s.seed)
    s.choices.push({ direction: proposal.direction, value })
  }
  expect(propose(s.choices, s.seed).reason).toBe('ties')
  expect(reviewDue(s)).toBe(true)
  expect(reviewDue({ ...s, marks: [] })).toBe(false)
  expect(reviewDue({ ...s, upperHz: 4000 })).toBe(false)
  expect(reviewDue({ ...s, balanceEnd: s.choices.length })).toBe(true)
  const done = withReview(s, round, null)
  expect(reviewedLayers(done)).toEqual(reviewedLayers(s))
  expect(guidedCount(done.choices)).toBe(4)
  expect(reviewDue(done)).toBe(false)
  s.choices = Array(roundLimit).fill(s.choices[0])
  expect(reviewDue(s)).toBe(true)
})

test('a music check changes only the sweep, including for previously adjusted overlapping marks', () => {
  const s = marked()
  s.choices = [{ direction: focusDirection('high', 0), value: 0.3 }]
  const current = withReview(s, { ...round, guided: false }, 0.6)
  const group = { ...round, indices: [0, 1], guided: false }
  const raw = preference(s.choices)
  const before = reviewedLayers(current)
  expect(before.compensation).toEqual(flat())
  const pair = reviewPair(current, group, raw, null)
  expect(pair.b.curve).toEqual(add(before.correction, raw))
  expect(pair.a.curve).toEqual(raw)
  const half = decodeSession(JSON.parse(JSON.stringify(withReview(current, group, 0.5))))
  expect(reviewStrengths(half)).toEqual([0.3, 0.5, 1])
  expect(reviewedLayers(half).compensation).toEqual(flat())
  const off = withReview(half, group, 0)
  const restored = withReview(off, { ...group, restore: true }, 1)
  expect(reviewedLayers(restored)).toEqual(reviewedLayers(s))
})

test('a local check preserves the exact sound and balance of a previously rebalanced session', () => {
  const s = marked()
  s.choices = [{ direction: focusDirection('high', 0), value: 0.2 }]
  s.reviews = [{ indices: [0], strength: 0.4, guided: false, after: 1 }]
  const current = reviewedLayers(s)
  expect(current.compensation.some(Boolean)).toBe(true)
  expect(reviewedLayers(withReview(s, round, 1))).toEqual(current)
  expect(reviewedLayers(withReview(s, round, 0)).compensation).toEqual(current.compensation)
})

test('a review needs a passage that reveals the contrast, not just sound in the changed band', () => {
  const s = marked()
  s.marks = [s.marks[0], { ...s.marks[0], lo: 2200, hi: 2450, db: -6 }]
  s.choices = [{ direction: focusDirection('high', 0), value: -0.4 }]
  const current = add(reviewedLayers(s).correction, preference(s.choices))
  const rate = 16000
  const note = Float32Array.from({ length: 4 * rate }, (_, i) => 0.1 * Math.sin(i * 2 * Math.PI * 4700 / rate))
  const single = reviewSelector(buildPassages(rate, note))
  const mixed = reviewSelector(buildPassages(rate, note.map((x, i) => x + 0.1 * Math.sin(i * 2 * Math.PI * 500 / rate))))
  expect(selectReview(s, current, (delta, mid) => single(delta, mid)?.coverage ?? 0)).toBeUndefined()
  const winner = selectReview(s, current, (delta, mid) => mixed(delta, mid)?.coverage ?? 0)
  expect(winner).toEqual([0])
})

test('shuffled endpoints, slider and saved EQ agree after overlapping marks, a manual filter and an upper limit', () => {
  const s = marked()
  s.upperHz = 8900
  s.base = Array.from(flat(), (_, i) => 4 / (1 + (hz(i) / 4000) ** 2))
  s.choices = [{ direction: focusDirection('high', 0), value: 0.68 }]
  const raw = preference(s.choices), manual = flat().map((_, i) => 2 / (1 + (6000 / hz(i)) ** 4))
  const reversed = { ...round, flip: true }
  const a = reviewPair(s, round, raw, manual), b = reviewPair(s, reversed, raw, manual)
  expect(a.a).toEqual(b.b)
  expect(a.b).toEqual(b.a)
  expect(a.center).toEqual(b.center)
  expect(at(a.b.curve, 4700) - at(a.a.curve, 4700)).toBeGreaterThan(2)
  for (const t of [-1, -0.3, 0, 0.65, 1]) {
    const heard = reviewCurve(b, t)
    const saved = decodeSession(JSON.parse(JSON.stringify(withReview(s, reversed, strengthAt(reversed, t)))))
    const { correction, compensation } = reviewedLayers(saved)
    const baseline = limitEQ(correction, saved.upperHz)
    const exported = add(add(baseline, limitEQ(add(raw, compensation), saved.upperHz)), manual)
    expect(Math.max(...heard.map((db, i) => Math.abs(db - exported[i])))).toBeLessThan(1e-10)
    expect(at(heard, 10000)).toBe(at(manual, 10000))
    expect(saved.marks).toEqual(s.marks)
    expect(saved.choices).toEqual(s.choices)
    // Subsequent preference moves must not feed review compensation into the
    // nonlinear gain limiter, even after driving the treble to its endpoint.
    const next = { direction: focusDirection('high', 0), value: 1 }
    const choices = [...s.choices, next, next]
    const preview = previewEQ(baseline, preference(choices), next.direction, 1, s.upperHz, manual, compensation)
    const updated = limitEQ(add(preference([...choices, next]), compensation), s.upperHz)
    expect(preview).toEqual(add(add(baseline, updated), manual))
  }
})
