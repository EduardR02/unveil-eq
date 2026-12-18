import { expect, test } from 'bun:test'
import { add, at, flat, hz } from '../src/grid'
import { focusDirection, preference, propose, roundLimit } from '../src/inference'
import { decodeSession, fresh, type Session } from '../src/session'
import { balanceRounds, reviewCurve, reviewDue, reviewPair, selectReview, strengthAt, withReview } from '../src/reviewRound'
import { buildPassages, reviewSelector } from '../src/passage'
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

test('a broad stop on ties can still check an audible correction, once and within budget', () => {
  const s = marked()
  for (const value of [0.35, -0.15, null, null]) {
    const proposal = propose(s.choices, s.seed)
    expect(reviewDue(s, proposal.done)).toBe(false)
    s.choices.push({ direction: proposal.direction, value })
  }
  const stop = propose(s.choices, s.seed)
  expect(stop.reason).toBe('ties')
  expect(reviewDue(s, stop.done)).toBe(true)
  expect(reviewDue({ ...s, marks: [] }, true)).toBe(false)
  expect(reviewDue({ ...s, balanceEnd: s.choices.length }, true)).toBe(false)
  const done = withReview(s, round, null)
  expect(reviewedLayers(done)).toEqual(reviewedLayers(s))
  expect(balanceRounds(done)).toBe(5)
  expect(reviewDue({ ...done, balanceEnd: undefined }, true)).toBe(false)

  s.choices = Array(roundLimit - 1).fill(s.choices[0])
  expect(reviewDue(s, false)).toBe(true)
  s.choices.push(s.choices[0])
  expect(reviewDue(s, true)).toBe(false)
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
