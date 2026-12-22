import { expect, test } from 'bun:test'
import { add, at, flat, hz, index, OCT, type Curve } from '../src/grid'
import { focusDirection, preference, type Mark } from '../src/inference'
import { correction, decodeSession, fresh, type Session, type SweepReview } from '../src/session'
import { reviewCandidates, reviewedLayers, reviewStrengths } from '../src/sweepReview'
import { limitEQ } from '../src/upperEQ'

function mark(f: number, db: number, radius = 4): Mark {
  const i = index(f)
  return { lo: hz(i - radius), hi: hz(i + radius), db, excluded: false, pass: 1 }
}

function review(indices: number[], strength: number | null, after = 0): SweepReview {
  return { indices, strength, after, guided: false }
}

function heard(session: Session) {
  const { correction, compensation } = reviewedLayers(session)
  const choice = add(preference(session.choices), compensation)
  return add(limitEQ(correction, session.upperHz), limitEQ(choice, session.upperHz))
}

const peak = (curve: Curve) => Math.max(...curve.map(Math.abs))

test('music weights the original adjustments, never the starting EQ, and old sessions retain full strength', () => {
  const base = focusDirection('low', 1)
  const marks = [mark(1300, 3, 18), mark(2700, -4, 18), mark(6300, 3), mark(8100, 5), mark(11500, -2)]
  const session: Session = { ...fresh(), sweepMode: 'partial', base, marks }
  const original = correction(new Float64Array(base), marks)
  const heard = reviewedLayers(session)
  const levels = reviewStrengths(session)
  expect(levels).toEqual([0.5, 0.75, 0.25, 0, 0.6])
  for (const [i, f] of [1300, 2700, 6300, 8100, 11500].entries()) {
    const baseline = at(new Float64Array(base), f)
    expect(at(heard.correction, f) - baseline).toBeCloseTo((at(original, f) - baseline) * levels[i], 4)
  }
  expect(heard.compensation).toEqual(flat())
  expect(reviewedLayers({ ...session, sweepMode: 'full' }).correction).toEqual(original)
  expect(reviewedLayers(decodeSession({ ...session, sweepMode: undefined })).correction).toEqual(original)
  expect(correction(new Float64Array(base), session.marks)).toEqual(original)
})

test('repeated opposite marks do not introduce a new peak when weakened for music', () => {
  const marks = [mark(6600, 3), { ...mark(6600, -3), pass: 2 }]
  const current = reviewedLayers({ ...fresh(), sweepMode: 'partial', marks }).correction
  expect(peak(current)).toBeLessThan(0.1)
})

test('all opposing reports at one spot share a level regardless of order', () => {
  for (const gains of [[-2, -2, 4], [4, -2, -2], [-2, 4, -2]]) {
    const marks = [...gains.map((db, i) => ({ ...mark(8000, db), pass: i + 1 })), mark(8500, -3)]
    const s: Session = { ...fresh(), sweepMode: 'partial', marks }
    expect(reviewStrengths(s)).toEqual([0, 0, 0, 0.6])
    // The neighboring 8.5 kHz cut still has a shoulder at 8 kHz.
    const parts: Curve[] = []
    correction(flat(), marks, parts)
    expect(reviewedLayers(s).correction).toEqual(parts[3].map(db => db * 0.6 || 0))
  }
})

test('opposing taps with the same modeled width use the same estimate at different sweep speeds', () => {
  const s: Session = { ...fresh(), sweepMode: 'partial', marks: [mark(8000, 5, 1.5), mark(8000, -5, 3)] }
  expect(peak(heard(s))).toBe(0)
})

test('absolute strengths retain the actually heard innovations and ignore ties', () => {
  const marks = [mark(4000, 2), mark(4000, -4), mark(4040, 3)]
  const reviews = [review([0, 1, 2], 0.5), review([0], 0), review([2], 1), review([0, 1], null)]
  const session = { ...fresh(), marks, reviews }
  expect(reviewStrengths(session)).toEqual([0, 0.5, 1])
  const result = reviewedLayers(session)
  const first = correction(flat(), marks.slice(0, 1)), second = correction(flat(), marks.slice(0, 2))
  const original = correction(flat(), marks)
  expect(peak(result.correction.map((db, i) => db - (original[i] - second[i] + (second[i] - first[i]) / 2)))).toBeLessThan(1e-10)
  expect(result.compensation).toEqual(flat())
  expect(marks.map(m => m.db)).toEqual([2, -4, 3])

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
  const choices = [{ direction: focusDirection('high', 0), value: 0 }]
  const session = { ...fresh(), base: [...base], marks, choices, reviews: [review([0], 0, 1)] }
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
  const shelf = focusDirection('high', 0)
  const session: Session = { ...fresh(), sweepMode: 'full', marks: [mark(5600, 6)], choices: [{ direction: shelf, value: 0 }] }
  const original = heard(session)
  const { correction, compensation } = reviewedLayers({ ...session, reviews: [review([0], 0, 1)] })
  const contrast = (curve: Curve) => curve.reduce((sum, db, i) => sum + db * shelf[i], 0)
  expect(correction).toEqual(flat())
  expect(contrast(compensation)).toBeCloseTo(contrast(original), 8)
  expect(at(original, 5600) - at(compensation, 5600)).toBeGreaterThan(4)
  expect(compensation.reduce((sum, db) => sum + db, 0)).toBeCloseTo(0, 8)

  const broad = reviewedLayers({ ...session, marks: [mark(5600, -12, OCT / 2)], reviews: [review([0], 0, 1)] })
  expect(peak(broad.compensation)).toBeLessThanOrEqual(3.000001)
})

test('only guided interior choices transfer, and slider travel is directional', () => {
  const marks = [mark(3200, 4, 12)]
  const original = correction(flat(), marks)
  const direction = Array.from(original, db => db / 2)
  const ignored = [{ direction, value: null }, { direction, value: 1 }, { direction, value: -1 },
    { direction, value: 0.1, fineTune: true }, { direction: direction.map(() => 2), value: 0 }]
  const session = { ...fresh(), marks, choices: ignored, reviews: [review([0], 0, ignored.length)] }
  expect(reviewedLayers(session).compensation).toEqual(flat())
  const choices = [...ignored, { direction, value: 0.8 }]
  const moved = reviewedLayers({ ...session, choices, reviews: [review([0], 0, choices.length)] })
  const mean = direction.reduce((sum, db) => sum + db, 0) / direction.length
  expect(peak(moved.compensation.map((db, i) => db - 0.2 * (direction[i] - mean)))).toBeLessThan(1e-10)
})

test('interior optima replay in listening order, not as an orthogonal basis', () => {
  const marks = [mark(4500, 2, 20)]
  const choices = [{ direction: focusDirection('high', 0), value: 0.3 },
    { direction: focusDirection('high', 2), value: 0 }]
  const expected = correction(flat(), marks)
  for (const { direction } of choices) {
    const shift = expected.reduce((sum, db, i) => sum + db * direction[i], 0)
      / direction.reduce((sum, db) => sum + db * db, 0)
    for (let i = 0; i < expected.length; i++) expected[i] -= shift * direction[i]
  }
  const session = { ...fresh(), marks, choices, reviews: [review([0], 0, 2)] }
  const { compensation } = reviewedLayers(session)
  const original = correction(flat(), marks)
  expect(peak(expected.map((db, i) => db + compensation[i] - original[i]))).toBeLessThan(1e-10)
  const reverse = reviewedLayers({ ...session, choices: choices.slice().reverse() })
  expect(peak(compensation.map((db, i) => db - reverse.compensation[i]))).toBeGreaterThan(0.01)
})

test('later decisions leave a review frozen and hear its edits as their own baseline', () => {
  const marks = [mark(5200, 3, 24), mark(8500, 2, 18)]
  const first = review([0], 0, 0)
  const session: Session = { ...fresh(), sweepMode: 'full', marks, reviews: [first] }
  const before = reviewedLayers(session)
  const direction = focusDirection('high', 0)
  const choices = [{ direction, value: 0.3 }]
  const later = { ...session, choices }
  expect(reviewedLayers(later)).toEqual(before)
  const reviews = [first, review([1], 0, 1)]
  const muted = reviewedLayers({ ...later, reviews })
  const contrast = (curve: Curve) => curve.reduce((sum, db, i) => sum + db * direction[i], 0)
  expect(contrast(muted.compensation)).toBeCloseTo(contrast(before.correction), 8)
  expect(contrast(muted.compensation)).not.toBeCloseTo(contrast(correction(flat(), marks)), 2)
  reviews.push(review([0, 1], 1, 1))
  expect(reviewedLayers({ ...later, reviews })).toEqual({ correction: correction(flat(), marks), compensation: flat() })
})

test('a later interior choice anchors to the earlier bounded compensation as well as the sweep', () => {
  const marks = [mark(2400, 5, 14), mark(2450, 1, 10)]
  const direction = Array.from(correction(flat(), marks.slice(0, 1)), db => db / 2)
  const choices = [{ direction, value: 0.8 }, { direction, value: 0 }]
  const reviews = [review([0], 0.5, 1)]
  const session: Session = { ...fresh(), sweepMode: 'full', marks, choices, reviews }
  const before = heard(session)
  reviews.push(review([1], 0, 2))
  const after = heard(session)
  const mean = direction.reduce((sum, db) => sum + db, 0) / direction.length
  expect(after.reduce((sum, db, i) => sum + (db - before[i]) * (direction[i] - mean), 0)).toBeCloseTo(0, 8)
})

test('every group setting blends rendered endpoints even with overlapping clipping, travel limits and save/load', () => {
  const marks = [mark(4100, 12, 16), mark(4250, -17, 18), mark(4220, 14, 14), mark(8500, -2, 18)]
  const direction = Array.from(correction(flat(), marks.slice(0, 3)), db => db / 3)
  const choices = [{ direction, value: 0.85 }]
  const session = { ...fresh(), base: focusDirection('low', 1), upperHz: 8650, marks, choices }
  const earlier = [review([0, 1, 2], 0.3, 1), review([1, 3], 0.6, 1)]
  const state = (strength: number) => ({ ...session, reviews: [...earlier, review([0, 1, 2], strength, 1)] })
  const off = heard(state(0)), on = heard(state(1))
  expect(peak(reviewedLayers(state(0)).compensation)).toBeGreaterThan(0.01)
  for (const t of [1e-8, 0.23, 0.5, 0.91, 1 - 1e-8]) {
    const saved = decodeSession(JSON.parse(JSON.stringify(state(t))))
    expect(peak(heard(saved).map((db, i) => db - (off[i] + t * (on[i] - off[i]))))).toBeLessThan(1e-10)
  }
  const retraced = state(0.23)
  retraced.reviews.push(review([0, 1, 2], 0, 1), review([0, 1, 2], 0.23, 1))
  expect(reviewedLayers(retraced)).toEqual(reviewedLayers(state(0.23)))
})

test('restoring an unrelated mark brings back the prior saturated mix, not a fresh projection', () => {
  const marks = [mark(2400, 5, 14), mark(5300, -3, 10)]
  const direction = Array.from(correction(flat(), marks.slice(0, 1)), db => db / 2)
  const choices = [{ direction, value: 0.8 }]
  const session: Session = { ...fresh(), sweepMode: 'full', marks, choices, reviews: [review([0], 0.5, 1)] }
  const current = reviewedLayers(session)
  const next = (strength: number) => reviewedLayers({ ...session, reviews: [...session.reviews, review([1], strength, 1)] })
  expect(next(1)).toEqual(current)
  const muted = next(0), part = next(0.7)
  expect(peak(part.compensation.map((db, i) => db - (0.3 * muted.compensation[i] + 0.7 * current.compensation[i])))).toBeLessThan(1e-10)
  session.reviews.push(review([1], 0, 1))
  expect(next(1)).toEqual(current)
})

test('long overlapping review histories remain absolute and restore cleanly', () => {
  const marks = Array.from({ length: 42 }, (_, i) => mark(hz(75 + 18 * i), i % 2 ? -4 : 4, 12))
  const choices = [{ direction: focusDirection('high', 0), value: 0.8 }]
  const reviews = marks.map((_, i) => review([i], 0.35, 1))
  const session = { ...fresh(), marks, choices, reviews }
  const part = reviewedLayers(session)
  const full = correction(flat(), marks)
  expect(peak(part.correction.map((db, i) => db - 0.35 * full[i]))).toBeLessThan(1e-10)
  expect(peak(part.compensation)).toBeLessThanOrEqual(3.000001)
  reviews.push(review(marks.map((_, i) => i), 1, 1))
  expect(reviewedLayers(session)).toEqual({ correction: full, compensation: flat() })
})

test('muting one sign of repeated clipped innovations cannot bypass the sweep limits', () => {
  const marks = Array.from({ length: 16 }, (_, i) => mark(4000, i % 2 ? -24 : 24))
  const session = { ...fresh(), marks }
  for (const sign of [-1, 1]) {
    const indices = marks.flatMap((m, i) => Math.sign(m.db) === sign ? [i] : [])
    const layer = reviewedLayers({ ...session, reviews: [review(indices, 0)] }).correction
    expect(Math.max(...layer)).toBeLessThanOrEqual(6.000001)
    expect(Math.min(...layer)).toBeGreaterThanOrEqual(-12.000001)
  }
})

test('energy beyond the upper EQ limit cannot steer compensation or trigger a comparison', () => {
  const choices = [{ direction: focusDirection('high', 0), value: 0 }]
  const session = { ...fresh(), upperHz: 8000, marks: [mark(18500, 6, 8)], choices }
  expect(reviewCandidates(session)).toEqual([])
  const muted = { ...session, reviews: [review([0], 0, 1)] }
  expect(peak(reviewedLayers(muted).compensation)).toBeLessThan(1e-10)
  expect(peak(reviewedLayers({ ...muted, upperHz: undefined }).compensation)).toBeGreaterThan(0.1)
})

test('focus matches the actual muted-minus-current mix including the fade and earlier reviews', () => {
  const session = { ...fresh(), upperHz: 9000, base: focusDirection('mid', 1),
    marks: [mark(8800, 6, 15), mark(3000, -5), mark(1400, 3)], reviews: [review([0, 1], 0.7, 1), review([2], 0, 1)],
    choices: [{ direction: focusDirection('high', 0), value: 0.6 }] }
  const current = heard(session), candidates = reviewCandidates(session)
  expect(candidates.map(c => c.indices)).toContainEqual([0])
  expect(candidates.map(c => c.indices)).toContainEqual([1])
  for (const { indices, focus } of candidates) {
    expect(indices).not.toContain(2)
    const muted = heard({ ...session, reviews: [...session.reviews, { ...review(indices, 0, 1), local: 'scale' }] })
    expect(peak(focus.map((db, i) => db - (muted[i] - current[i])))).toBeLessThan(1e-10)
    expect(at(focus, 9000)).toBe(0)
  }
})

test('cancelled, protected and negligible corrections do not create review questions', () => {
  const marks = [mark(4700, 2), { ...mark(4700, -2), pass: 2 }, mark(2200, 5),
    { ...mark(2200, 0, 45), excluded: true }, mark(8400, -0.1)]
  expect(reviewCandidates({ ...fresh(), marks })).toEqual([])
})

test('one question never bundles unrelated spots, even when both are boosts', () => {
  const marks = [mark(3200, 5), mark(3200, -2), mark(6200, 2), mark(800, 1), mark(800, -5)]
  const candidates = reviewCandidates({ ...fresh(), marks })
  const groups = candidates.map(c => c.indices)
  expect(groups).toHaveLength(3)
  expect(groups).toContainEqual([2])
  expect(groups).toContainEqual([3, 4])
  expect(groups).toContainEqual([0, 1])
  for (const { priority, score, focus } of candidates) {
    const mean = focus.reduce((sum, db) => sum + db, 0) / focus.length
    expect(priority * peak(focus.map(db => db - mean))).toBeCloseTo(score, 9)
  }
})

test('a consequential narrow boost outranks many cuts and repeated passes stay together', () => {
  const cuts = Array.from({ length: 20 }, (_, i) => mark(hz(50 + 30 * i), -3))
  const marks = [mark(7000, 3), ...cuts, { ...mark(7000, 2), pass: 2 }]
  const candidates = reviewCandidates({ ...fresh(), sweepMode: 'full', marks })
  expect(candidates[0].indices).toEqual([0, marks.length - 1])
  expect(candidates.every(c => c.indices.length <= 2)).toBe(true)
  for (let i = 1; i < candidates.length; i++) expect(candidates[i].score).toBeLessThanOrEqual(candidates[i - 1].score)
})
