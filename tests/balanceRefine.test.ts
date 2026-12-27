import { describe, expect, test } from 'bun:test'
import { refinedCurve, refinementPlan } from '../src/balanceRefine'
import { dot, peak } from '../src/directions'
import { at, hz, N, type Curve } from '../src/grid'
import { audition, focusDirection, preference, type Choice } from '../src/inference'

const balance = { version: 3 } as const
const low = focusDirection('low', 0), high = focusDirection('high', 0), mid = focusDirection('mid', 1)
const survey: Choice[] = [
  { direction: low, value: 0.6, balance }, { direction: high, value: -0.5, balance },
  { direction: mid, value: 0.2, balance }, { direction: focusDirection('low', 1), value: 0.1, balance },
]
const difference = (a: Curve, b: Curve) => peak(a.map((x, i) => x - b[i]))

describe('planning extra comparisons', () => {
  test('plans an audible, bounded contrast and reconsiders it after an answer', () => {
    const history = structuredClone(survey)
    const first = refinementPlan(history, 7, 8000)!
    expect(first.remaining).toBeGreaterThan(0)
    expect(first.remaining).toBeLessThanOrEqual(4)
    const line = new Float64Array(first.direction)
    expect(peak(line)).toBeLessThanOrEqual(6.000001)
    expect(Math.sqrt(dot(line, line))).toBeGreaterThan(0.5)
    expect(line.reduce((s, d) => s + d, 0) / N).toBeCloseTo(0, 10)
    expect(line.every((x, i) => hz(i) < 8000 || x === 0)).toBe(true)
    expect(history).toEqual(survey)
    history.push({ direction: first.direction, value: 0.45, balance: { ...balance, refine: 'step', upperHz: 8000 } })
    const later = refinementPlan(history, 7, 8000)!
    expect(later.remaining).toBeLessThanOrEqual(3)
    expect(later.direction).not.toEqual(first.direction)
    expect(refinementPlan(structuredClone(history), 7, 8000)).toEqual(later)
  })

  test('forecasts the stop before the cap when centered answers resolve uncertainty', () => {
    // Little is known outside the bass. With no displacement, each forecast
    // is exactly the next observation and the predicted count should hold.
    const history: Choice[] = Array.from({ length: 4 }, () => ({ direction: low, value: 0, balance }))
    const first = refinementPlan(history, 7, 8000)!
    expect(first.remaining).toBeGreaterThan(0)
    expect(first.remaining).toBeLessThan(4)
    // An unexpected stop instead of the projected center changes the scale
    // of the fit. Do not just decrement the original estimate.
    const stop: Choice = { direction: first.direction, value: 1, balance: { ...balance, upperHz: 8000, refine: 'step' } }
    expect(refinementPlan([...history, stop], 7, 8000)!.remaining).toBeGreaterThan(first.remaining - 1)
    for (let left = first.remaining; left; left--) {
      const next = refinementPlan(history, 7, 8000)!
      expect(next.remaining).toBe(left)
      history.push({ direction: next.direction, value: 0, balance: { ...balance, upperHz: 8000, refine: 'step' } })
    }
    expect(refinementPlan(history, 7, 8000)).toBeUndefined()
  })

  test('counts the upcoming question and honors both ceilings and a saved finish', () => {
    const step: Choice = { ...survey[0], balance: { ...balance, refine: 'step' } }
    const history = [...survey, step, step, step]
    expect(refinementPlan(history, 1)?.remaining).toBe(1)
    expect(refinementPlan([...history, step], 1)).toBeUndefined()
    const long = [...survey, ...survey, ...survey.slice(0, 3)]
    expect(refinementPlan(long, 1)?.remaining).toBe(1)
    expect(refinementPlan([...long, step], 1)).toBeUndefined()
    expect(refinementPlan([...survey, { ...step, balance: { ...balance, refine: 'end' } }], 1)).toBeUndefined()
  })

  test('cannot infer a comparison from volume alone, missing measurements or old edits', () => {
    expect(refinementPlan([], 1)).toBeUndefined()
    for (const bad of [{ direction: Array(N).fill(3), value: 1, balance }, { direction: high, value: null, balance },
      { direction: high, value: 1 }, { direction: low, value: 0.2, fineTune: true }]) {
      expect(refinementPlan([...survey, bad], 1)).toBeUndefined()
    }
    expect(peak(refinedCurve([{ direction: Array(N).fill(3), value: 1, balance }]))).toBe(0)
  })
})

describe('joint fit of actual slider selections', () => {
  test('a centered extra answer confirms the sound already playing, not the flat starting point', () => {
    const one = [survey[0]], before = preference(one)
    const again: Choice = { direction: low, value: 0, balance: { ...balance, refine: 'step' } }
    const kept = refinedCurve([...one, again, again, again])
    const undone = refinedCurve([...one, { ...again, value: -0.6 }])
    const span = (x: Curve) => at(x, 50) - at(x, 1000)
    expect(span(kept)).toBeGreaterThan(0.8 * span(before))
    expect(span(undone)).toBeLessThan(span(kept))
  })

  test('reversing A/B, adding common gain or editing a returned curve cannot change the fit', () => {
    const saved: Choice[] = [...survey, { direction: mid, value: 1, balance: { ...balance, refine: 'end' } }]
    const reversed = saved.map(x => ({ ...x, value: -x.value!, direction: x.direction.map(d => 0.3 - d) }))
    const expected = refinedCurve(saved)
    expect(difference(expected, refinedCurve(reversed))).toBeLessThan(1e-8)
    refinedCurve(saved).fill(12)
    expect(refinedCurve(saved)).toEqual(expected)
  })

  test('uses the cutoff at each answer without baking a fade into the raw result', () => {
    const limited = { ...balance, upperHz: 8000 }
    const last: Choice = { direction: high, value: 0.75, balance: { ...limited, refine: 'end' } }
    const earlier = { direction: low, value: 0.1, balance }
    const curve = refinedCurve([earlier, last])
    const beyond = high.map((x, i) => hz(i) > 10000 ? -x : x)
    expect(difference(curve, refinedCurve([earlier, { ...last, direction: beyond }]))).toBeLessThan(1e-8)
    expect(Math.abs(at(curve, 9000))).toBeGreaterThan(0.1)
    expect(difference(curve, refinedCurve([earlier, { ...last, balance: { ...balance, refine: 'end' } }]))).toBeGreaterThan(0.01)
  })

  test('models shared music and support, and treats a stop as a bound', () => {
    const first: Choice = { direction: low, value: 0.6, balance: { ...balance, tracks: [1, 'tab'] } }
    function listen(track: number, support: number) {
      return refinedCurve([first, { direction: low, value: -0.1, balance: { ...balance, tracks: [track], support } }])
    }
    expect(difference(listen(1, 1), listen(2, 1))).toBeGreaterThan(1e-6)
    expect(difference(listen(1, 0), listen(1, 1))).toBeGreaterThan(1e-4)
    const stop = refinedCurve([{ ...first, value: 1 }]), near = refinedCurve([{ ...first, value: 0.999 }])
    expect(dot(stop, new Float64Array(low))).toBeGreaterThan(dot(near, new Float64Array(low)))
  })

  test('saturated answers stay centered and within the listening limits', () => {
    const history: Choice[] = Array.from({ length: 7 }, () => ({ direction: low, value: 1, balance }))
    const before = preference(history)
    const selected = audition(before, high, -1)
    const result = refinedCurve([...history, { direction: high, value: -1, balance: { ...balance, refine: 'end' } }])
    expect(peak(result)).toBeLessThanOrEqual(12.000001)
    expect(difference(result, before)).toBeLessThanOrEqual(7.000001)
    expect(result.reduce((s, d) => s + d, 0) / N).toBeCloseTo(0, 10)
    expect(difference(result, selected)).toBeGreaterThan(0.01)
  })
})
