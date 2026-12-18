import { expect, test } from 'bun:test'
import { add, at, flat, hz, index, OCT, type Curve } from '../src/grid'
import { focusDirection, preference, type Mark } from '../src/inference'
import { correction, fresh, type Session, type SweepReview } from '../src/session'
import { reviewCandidates, reviewedLayers, reviewStrengths } from '../src/sweepReview'
import { limitEQ } from '../src/upperEQ'

function mark(f: number, db: number, radius = 4): Mark {
  const i = index(f)
  return { lo: hz(i - radius), hi: hz(i + radius), db, excluded: false, pass: 1 }
}

function review(indices: number[], strength: number | null): SweepReview {
  return { indices, strength, after: 0, guided: false }
}

function heard(session: Session) {
  const { correction, compensation } = reviewedLayers(session)
  const choice = add(preference(session.choices), compensation)
  return add(limitEQ(correction, session.upperHz), limitEQ(choice, session.upperHz))
}

const peak = (curve: Curve) => Math.max(...curve.map(Math.abs))

test('absolute strengths replay residuals in order, omitting muted evidence and ignoring ties', () => {
  const marks = [mark(4000, 5), mark(4000, -6), mark(4040, 4)]
  const reviews = [review([0, 1, 2], 0.5), review([0], 0), review([2], 1), review([0, 1], null)]
  const session = { ...fresh(), marks, reviews }
  expect(reviewStrengths(marks, reviews)).toEqual([0, 0.5, 1])
  const result = reviewedLayers(session)
  expect(result.correction).toEqual(correction(flat(), [mark(4000, -3), marks[2]]))
  expect(marks.map(m => m.db)).toEqual([5, -6, 4])

  // Retracing a group then returning to a previous setting must not accumulate EQ.
  reviews.push(review([0, 1, 2], 0), review([1], 0.5), review([2], 1))
  expect(reviewedLayers(session)).toEqual(result)
  reviews.push(review([0, 1], 1))
  expect(reviewedLayers(session)).toEqual({ correction: correction(flat(), marks), compensation: flat() })
})

test('protected spans still bridge the starting EQ, without compensating through the holes', () => {
  const base = flat().map((_, i) => 4 * Math.cos(i / 10))
  const holes = [4050, 4400].map(f => ({ ...mark(f, 2, 10), excluded: true }))
  const marks = [mark(4000, -6, 40), ...holes]
  const session = { ...fresh(), base: [...base], marks, reviews: [review([0], 0)] }
  const muted = reviewedLayers(session)
  expect(muted.correction).toEqual(correction(base, holes))
  expect(muted.correction).not.toEqual(base)
  expect(peak(muted.compensation)).toBeGreaterThan(0.1)
  for (const { lo, hi } of holes) {
    for (const f of [lo, Math.sqrt(lo * hi), hi]) expect(Math.abs(at(muted.compensation, f))).toBe(0)
  }
  expect(session.base).toEqual([...base])
})

test('the broad treble contrast stays near its original value while a local boost goes away', () => {
  const session = { ...fresh(), marks: [mark(5600, 6)] }
  const original = heard(session)
  const { correction, compensation } = reviewedLayers({ ...session, reviews: [review([0], 0)] })
  const shelf = focusDirection('high', 0)
  const contrast = (curve: Curve) => curve.reduce((sum, db, i) => sum + db * shelf[i], 0)
  expect(correction).toEqual(flat())
  expect(Math.abs(contrast(compensation) / contrast(original) - 1)).toBeLessThan(0.35)
  expect(at(original, 5600) - at(compensation, 5600)).toBeGreaterThan(4)
  expect(compensation.reduce((sum, db) => sum + db, 0)).toBeCloseTo(0, 8)

  const broad = reviewedLayers({ ...session, marks: [mark(5600, -12, OCT / 2)], reviews: [review([0], 0)] })
  expect(peak(broad.compensation)).toBeLessThanOrEqual(3.000001)
})

test('energy beyond the upper EQ limit cannot steer compensation or trigger a comparison', () => {
  const session = { ...fresh(), upperHz: 8000, marks: [mark(18500, 6)] }
  expect(reviewCandidates(session)).toEqual([])
  const muted = { ...session, reviews: [review([0], 0)] }
  expect(peak(reviewedLayers(muted).compensation)).toBeLessThan(1e-10)
  expect(peak(reviewedLayers({ ...muted, upperHz: undefined }).compensation)).toBeGreaterThan(0.1)
})

test('focus matches the actual muted-minus-current mix including the fade and earlier reviews', () => {
  const session = { ...fresh(), upperHz: 9000, base: focusDirection('mid', 1),
    marks: [mark(8800, 6, 15), mark(3000, -5), mark(1400, 3)], reviews: [review([0, 1], 0.7), review([2], 0)],
    choices: [{ direction: focusDirection('high', 0), value: 0.6 }] }
  const current = heard(session), candidates = reviewCandidates(session)
  expect(candidates.map(c => c.indices)).toContainEqual([0, 1])
  for (const { indices, focus } of candidates) {
    expect(indices).not.toContain(2)
    const muted = heard({ ...session, reviews: [...session.reviews, review(indices, 0)] })
    expect(peak(focus.map((db, i) => db - (muted[i] - current[i])))).toBeLessThan(1e-10)
    expect(at(focus, 9000)).toBe(0)
  }
})

test('cancelled, protected and negligible corrections do not create review questions', () => {
  const marks = [mark(4700, 2), { ...mark(4700, -2), pass: 2 }, mark(2200, 5),
    { ...mark(2200, 0, 45), excluded: true }, mark(8400, -0.1)]
  expect(reviewCandidates({ ...fresh(), marks })).toEqual([])
})

test('a consequential narrow boost outranks many cuts and repeated passes stay together', () => {
  const cuts = Array.from({ length: 20 }, (_, i) => mark(hz(50 + 30 * i), -3))
  const marks = [mark(7000, 3), ...cuts, { ...mark(7000, 2), pass: 2 }]
  const candidates = reviewCandidates({ ...fresh(), marks })
  expect(candidates[0].indices).toEqual([0, marks.length - 1])
  expect(candidates.some(c => c.indices.length === marks.length)).toBe(true)
  for (let i = 1; i < candidates.length; i++) expect(candidates[i].score).toBeLessThanOrEqual(candidates[i - 1].score)
})
