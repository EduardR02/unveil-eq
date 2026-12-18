import { expect, test } from 'bun:test'
import { add, at, flat, hz } from '../src/grid'
import { focusDirection, preference, propose, roundLimit } from '../src/inference'
import { decodeSession, fresh, type Session } from '../src/session'
import { balanceRounds, reviewCurve, reviewPair, selectReview, strengthAt, withReview } from '../src/reviewRound'
import { reviewedLayers } from '../src/sweepReview'
import { limitEQ, previewEQ } from '../src/upperEQ'

function marked(): Session {
  const session = fresh()
  session.seed = 81
  session.marks = [
    { lo: 4290, hi: 5150, db: 5, pass: 1, excluded: false },
    { lo: 4850, hi: 5770, db: -3, pass: 2, excluded: false },
    { lo: 7900, hi: 8800, db: 5, pass: 1, excluded: true },
  ]
  return session
}

const round = { indices: [0], guided: true, flip: false }

test('no sweep question replaces survey coverage, a strong refinement, an early stop or music without useful signal', () => {
  const s = marked()
  const marginal = { direction: focusDirection('mid', 0), done: false, refinement: 1.1 }
  for (let i = 0; i < 4; i++) {
    const proposal = propose(s.choices, s.seed)
    expect(selectReview(s, proposal, () => 1)).toBeUndefined()
    s.choices.push({ direction: proposal.direction, value: 0.15 })
  }
  expect(selectReview(s, { ...marginal, refinement: 2 }, () => 1)).toBeUndefined()
  expect(selectReview(s, { ...marginal, done: true }, () => 1)).toBeUndefined()
  expect(selectReview(s, marginal, () => 0)).toBeUndefined()
  expect(selectReview({ ...s, marks: [] }, marginal, () => 1)).toBeUndefined()
  expect(selectReview(s, marginal, () => 1)).toContain(0)
  const done = withReview(s, round, null)
  expect(reviewedLayers(done)).toEqual(reviewedLayers(s))
  expect(balanceRounds(done)).toBe(5)
  expect(selectReview({ ...done, balanceEnd: undefined }, marginal, () => 1)).toBeUndefined()
  s.choices = Array(roundLimit).fill(s.choices[0])
  expect(selectReview(s, marginal, () => 1)).toBeUndefined()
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
    const heard = reviewCurve(s, reversed, t, raw, manual)
    const saved = decodeSession(JSON.parse(JSON.stringify(withReview(s, reversed, strengthAt(reversed, t)))))
    const { correction, compensation } = reviewedLayers(saved)
    const baseline = limitEQ(correction, saved.upperHz)
    expect(heard).toEqual(add(add(baseline, limitEQ(add(raw, compensation), saved.upperHz)), manual))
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
