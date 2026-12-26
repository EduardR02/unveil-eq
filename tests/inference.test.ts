import { describe, expect, test } from 'bun:test'
import { at, hz, N, OCT, type Curve } from '../src/grid'
import { audition, correct, focusDirection, focusOf, guidedCount, legacyCompleted, preference, propose, rangeDirection, roundLimit, widen } from '../src/inference'
import type { Choice, Mark } from '../src/inference'

function mark(i: number, db: number, radius = 5): Mark {
  return { lo: hz(i - radius), hi: hz(i + radius), db, excluded: false, pass: 1 }
}

const peak = (xs: ArrayLike<number>) => Math.max(...Array.from(xs, Math.abs))

describe('residual correction', () => {
  const i = 8 * OCT

  test('a second report is relative to the first, including across passes', () => {
    const first = mark(i, -3)
    const again = { ...first, pass: 2 }
    expect(correct([first, again])[i]).toBeLessThan(-5)
    expect(peak(correct([first, { ...again, db: 3 }]))).toBeLessThan(0.5)
    expect(correct([first, { ...again, db: 5 }])[i]).toBeGreaterThan(1)
  })

  test('nearby, overlapping opposite corrections stay local and distinct', () => {
    const curve = correct([mark(i, -4), mark(i + 8, 4)])
    expect(curve[i]).toBeLessThan(-3)
    expect(curve[i + 8]).toBeGreaterThan(3)
    expect(Math.abs(curve[i - OCT / 2])).toBeLessThan(0.01)
    expect(Math.abs(curve[i + OCT / 2])).toBeLessThan(0.01)
  })

  test('slope reshapes each side without moving the edges, and zero is exactly the default', () => {
    const plain = mark(i, -4, 16), normal = correct([plain])
    expect(correct([{ ...plain, slope: [0, 0] }])).toEqual(normal)
    for (const level of [-1, -.6, -.3, .3, .6, 1]) {
      const curve = correct([{ ...plain, slope: [level, level] }])
      for (const edge of [i - 16, i + 16]) {
        expect(curve[edge] / curve[i]).toBeGreaterThan(0.4)
        expect(curve[edge] / curve[i]).toBeLessThan(0.65)
      }
      // Gentler reaches further past the edge, steeper less far.
      expect(Math.sign(normal[i + 26] - curve[i + 26])).toBe(-Math.sign(level))
    }
  })

  test('a gentle peak keeps its depth wherever it falls between bins', () => {
    const depth = (offset: number) => peak(correct([{ ...mark(i + offset, -6, 4), slope: [-1, -1] }]))
    for (const offset of [0.1, 0.25, 0.5, 0.75]) expect(Math.abs(depth(offset) - depth(0))).toBeLessThan(0.15)
  })

  test('a slope on one side leaves the other alone', () => {
    const plain = mark(i, -4, 16), normal = correct([plain])
    for (const level of [-1, 1]) {
      const curve = correct([{ ...plain, slope: [level, 0] }])
      expect(peak(curve.slice(i + 8).map((x, j) => x - normal[i + 8 + j]))).toBeLessThan(0.05)
      expect(peak(curve.slice(0, i).map((x, j) => x - normal[j]))).toBeGreaterThan(0.3)
    }
  })

  test('excluded subinterval overrides broad marks on either side in time', () => {
    const hole = { ...mark(i + 0.4, 5, 2), excluded: true }
    const broad = mark(i, 5, 24)
    const curve = correct([broad, hole, broad])
    expect(Math.abs(at(curve, hole.lo))).toBe(0)
    expect(Math.abs(at(curve, hole.hi))).toBe(0)
    expect(Math.abs(curve[i])).toBe(0)
    expect(curve[i + 12]).toBeGreaterThan(4)
    expect(Math.max(...curve)).toBeLessThanOrEqual(6)
  })
})

describe('continuous preference search', () => {
  const balance = { version: 3 } as const

  test('boosting both extremes is equivalent to cutting the middle', () => {
    const boost = Array.from({ length: N }, (_, i) => Math.abs(i - N / 2) > 2 * OCT ? 3 : 0)
    const cut = boost.map(x => x - 3)
    const a = [{ direction: boost, value: 0.7 }], b = [{ direction: cut, value: 0.7 }]
    const first = preference(a), second = preference(b)
    expect(peak(first.map((x, i) => x - second[i]))).toBeLessThan(1e-10)
    const next = propose(a, 42).direction, other = propose(b, 42).direction
    expect(peak(next.map((x, i) => x - other[i]))).toBeLessThan(1e-8)
  })

  test('an end stop extends the line and legacy choices still play exactly as previewed', () => {
    const history: Choice[] = []
    let last: number[] = []
    for (const [seed, value] of [1, -0.75, null, 0.25, 1, 1, 1, 1].entries()) {
      const { direction } = propose(history, seed)
      if (seed === 1) {
        expect(peak(direction)).toBeGreaterThan(peak(last))
        const ratio = direction[0] / last[0]
        expect(peak(direction.map((x, i) => x - ratio * last[i]))).toBeLessThan(1e-8)
      }
      const before = preference(history)
      const preview = audition(before, direction, value ?? 0)
      expect(peak(preview)).toBeLessThanOrEqual(12.000001)
      if (seed <= 1) expect(peak(preview.map((x, i) => x - before[i] - (value ?? 0) * direction[i]))).toBeLessThan(1e-10)
      history.push({ direction, value })
      expect(preference(history)).toEqual(preview)
      last = direction
    }
  })

  test('the dedicated shelf can add more bass after the guided rounds end', () => {
    const direction = focusDirection('low', 0)
    const history: Choice[] = [{ direction, value: 1 }]
    for (let i = 0; i < roundLimit; i++) {
      const next = propose(history, 2)
      if (next.done) break
      history.push({ direction: next.direction, value: null })
    }
    expect(propose(history, 2).done).toBe(true)
    const before = preference(history)
    const more = audition(before, direction, 0.65)
    expect(at(more, 50) - at(more, 1000)).toBeGreaterThan(10)
    expect(at(more, 50) - at(before, 50)).toBeGreaterThan(2)
    expect(preference([...history, { direction, value: 0.65 }])).toEqual(more)
  })

  test('widening keeps a real bass shelf on the same side and can reach +9 dB', () => {
    const bass = focusDirection('low', 42)
    const wide = widen(bass)
    expect(peak(wide)).toBeGreaterThan(peak(bass))
    expect(peak(wide)).toBeLessThanOrEqual(7.000001)
    expect(widen(wide)).toBe(wide)
    expect(Math.sign(wide[0])).toBe(Math.sign(bass[0]))
    const curve = preference([{ direction: wide, value: Math.sign(wide[0]) }])
    expect(at(curve, 40) - at(curve, 1000)).toBeGreaterThan(9)
    expect(Math.abs(at(curve, 30) - at(curve, 60))).toBeLessThan(0.6)
    expect(Math.abs(at(curve, 1000) - at(curve, 8000))).toBeLessThan(0.1)
  })

  for (const kind of ['low', 'mid', 'high'] as const) {
    test(`successive ${kind} comparisons ask different questions and Undo can recover the area`, () => {
      for (const start of [0, 27, 105, 2376]) {
        const lines: number[][] = []
        for (let variant = 0; variant < 3; variant++) {
          const direction = focusDirection(kind, start + variant)
          expect(focusOf(direction)).toEqual({ kind, variant })
          const stronger = widen(direction)
          expect(peak(stronger)).toBeLessThanOrEqual(7.000001)
          expect(focusOf(stronger.map(x => -x))).toEqual({ kind, variant })
          for (const previous of lines) {
            // Merely flipping A/B or changing the range isn't a new question.
            const projection = previous.reduce((s, d, i) => s + d * direction[i], 0)
            const scale = projection / previous.reduce((s, d) => s + d * d, 0)
            expect(peak(direction.map((x, i) => x - scale * previous[i]))).toBeGreaterThan(1)
          }
          lines.push(direction)
        }
      }
    })
  }

  test('a graph selection can fill or deepen a 1 kHz dip without reshaping the rest', () => {
    const direction = rangeDirection(800, 1250, 0)
    expect(rangeDirection(1250, 800, 0)).toEqual(direction)
    const boost = preference([{ direction, value: 1 }])
    const cut = preference([{ direction, value: -1 }])
    expect(at(boost, 1000) - at(boost, 300)).toBeGreaterThan(5.5)
    expect(at(cut, 1000) - at(cut, 300)).toBeLessThan(-5.5)
    expect(Math.abs(at(boost, 300) - at(boost, 4500))).toBeLessThan(0.01)
    expect(at(boost, 800) - at(boost, 300)).toBeCloseTo(3, 1)
    expect(at(boost, 1250) - at(boost, 300)).toBeCloseTo(3, 1)
    const next = new Float64Array(rangeDirection(800, 1250, 1))
    expect(Math.abs(at(next, 800) - at(next, 1250))).toBeGreaterThan(1)
    expect(Math.abs(at(next, 1000) - at(next, 300))).toBeGreaterThan(4)
  })

  test('100–300 Hz shapes kick and warmth without a shelf or a sub-bass tail', () => {
    for (const seed of [0, 1, 2, 19, 150]) {
      const curve = preference([{ direction: rangeDirection(100, 300, seed), value: 1, fineTune: true }])
      const outside = at(curve, 1000)
      for (const f of [20, 50, 80, 400, 8000]) expect(at(curve, f)).toBeCloseTo(outside, 8)
      expect(Math.abs(at(curve, 175) - outside)).toBeGreaterThan(5.5)
      if (!seed) {
        expect(at(curve, 100) - outside).toBeCloseTo(3, 1)
        expect(at(curve, 300) - outside).toBeCloseTo(3, 1)
      }
    }
  })

  test('a drag to an edge reaches that edge and a full sweep is not just volume', () => {
    const bass = new Float64Array(rangeDirection(20, 160, 0))
    expect(at(bass, 20) - at(bass, 1000)).toBeGreaterThan(6)
    expect(Math.abs(at(bass, 60) - at(bass, 20))).toBeLessThan(0.2)
    const treble = new Float64Array(rangeDirection(5000, 20000, 0))
    expect(at(treble, 19000) - at(treble, 1000)).toBeGreaterThan(6)
    expect(Math.abs(at(treble, 14000) - at(treble, 19000))).toBeLessThan(0.2)
    const tilt = new Float64Array(rangeDirection(20, 20000, 0))
    expect(Math.abs(at(tilt, 100) - at(tilt, 8000))).toBeGreaterThan(3)
  })

  test('short drags stay smooth, audible in width and reversible even near the grid ends', () => {
    for (const f of [20, 220, 1000, 10000, 20000]) {
      const direction = widen(rangeDirection(f, f + 1, 13))
      expect(peak(direction)).toBeLessThanOrEqual(7.000001)
      const curve = preference([{ direction, value: 1 }])
      const nearby = f > 10000 ? f / 1.03 : f * 1.03
      expect(Math.abs(at(curve, nearby))).toBeGreaterThan(3)
      expect(peak(preference([{ direction, value: 1 }, { direction, value: -1 }]))).toBeLessThan(1e-10)
    }
  })

  test.each([3, 23])('can reverse the bass after %i consecutive endpoints', count => {
    const direction = focusDirection('low', 2346), value = Math.sign(direction[0])
    const history: Choice[] = Array.from({ length: count }, () => ({ direction, value }))
    const atLimit = preference(history)
    expect(atLimit[0]).toBeGreaterThan(10)
    if (count > roundLimit) expect(propose(history, 2346).done).toBe(true)
    for (let i = 0; i < 2; i++) history.push({ direction, value: -value })
    const reversed = preference(history)
    expect(reversed[0]).toBeLessThan(atLimit[0] - 6)
    expect(peak(reversed)).toBeLessThanOrEqual(12.000001)
  })

  function coordinate(curve: Curve, direction: number[]) {
    return direction.reduce((s, d, i) => s + d * curve[i], 0) / direction.reduce((s, d) => s + d * d, 0)
  }

  test('a repeat confirms an answer, but more songs are not multiple votes', () => {
    const direction = propose([], 1).direction
    const first = { direction, value: 0.4, balance: { ...balance, tracks: [1] } }
    function repeat(tracks: number[]) {
      return coordinate(preference([first, { direction, value: 0.08, balance: { ...balance, tracks } }]), direction)
    }
    const before = coordinate(preference([first]), direction)
    expect(repeat([2])).toEqual(repeat([2, 3, 4]))
    expect(repeat([1])).toBeGreaterThan(before)
    expect(repeat([2])).toBeLessThan(before + 0.1)
  })

  test('a center choice constrains later answers', () => {
    const direction = propose([], 33).direction
    const later = { direction, value: 0.2, balance }
    const single = preference([later])
    const affirmed = preference([{ direction, value: 0, balance }, later])
    // Not by much: a first center answer can also mean "I can't tell".
    expect(coordinate(affirmed, direction)).toBeLessThan(coordinate(single, direction) * 0.9)
  })

  test('conflicting absolute readings do not stack or leave one outlier in control', () => {
    const direction = propose([], 45).direction
    const history: Choice[] = []
    for (const target of [0.42, -0.33, 0.44, 0.4]) {
      const value = target - coordinate(preference(history), direction)
      expect(Math.abs(value)).toBeLessThan(1)
      history.push({ direction, value, balance })
    }
    const settled = coordinate(preference(history), direction)
    // Keeps some of the outlier, but less than the plain average (0.23).
    expect(Math.abs(settled - 0.42)).toBeLessThan(0.13)
    expect(peak(preference(history))).toBeLessThan(3)
  })

  test('Fine tune remains an exact edit on top when pausing, resuming and undoing Balance', () => {
    const legacy = { direction: focusDirection('high', 10), value: -0.25 }
    const answer = { direction: propose([legacy], 20).direction, value: 0.5, balance }
    const guided = [legacy, answer]
    const before = preference(guided)
    const edit = { direction: rangeDirection(120, 450, 13), value: -0.5, fineTune: true }
    const after = preference([...guided, edit])
    expect(after).toEqual(audition(before, edit.direction, edit.value))
    const direction = propose(guided, 20).direction
    expect(propose([...guided, edit], 20).direction).toEqual(direction)
    const resumed = preference([...guided, edit, { direction, value: 0.2, balance }])
    const unedited = preference([...guided, { direction, value: 0.2, balance }])
    expect(peak(resumed.map((x, i) => x - unedited[i] - (after[i] - before[i])))).toBeLessThan(1e-8)
  })

  // Synthetic listener minimizing log-frequency squared distance, restricted
  // to the offered slider. Optionally force a mistaken first bass decision.
  function tune(target: number[], first?: number) {
    const offset = target.reduce((sum, x) => sum + x) / N
    const history: Choice[] = []
    for (let trial = 0; trial < roundLimit; trial++) {
      const { direction, done } = propose(history, 100)
      if (done) break
      const current = preference(history)
      const projection = direction.reduce((s, d, i) => s + d * (target[i] - current[i]), 0)
      const length2 = direction.reduce((s, d) => s + d * d, 0)
      const value = !trial && first !== undefined ? first * Math.sign(direction[0])
        : Math.max(-1, Math.min(1, projection / length2))
      history.push({ direction, value, balance })
    }
    const error = preference(history).reduce((s, x, i) => s + (x + offset - target[i]) ** 2, 0)
    return { history, rms: Math.sqrt(error / N) }
  }

  function listen(bass: number, treble: number, middle = 0, first?: number) {
    return tune(Array.from({ length: N }, (_, i) =>
      bass / (1 + (hz(i) / 140) ** 3) + treble / (1 + (4000 / hz(i)) ** 4)
      + middle * Math.exp(-(Math.log2(hz(i) / 700) ** 2))), first)
  }

  test('distinguishes opposing treble details and independent sub-bass, not just overall brightness', () => {
    const target = Array.from({ length: N }, (_, i) => {
      const bell = (center: number) => Math.exp(-((Math.log2(hz(i) / center) / 0.37) ** 2))
      return 4 / (1 + (hz(i) / 60) ** 5) + 3 * bell(4700) - 3 * bell(7800) + 2.5 * bell(12500)
    })
    const { history, rms } = tune(target)
    // One bump at a time, it stops before it has all of such alternating detail.
    expect(rms).toBeLessThan(0.8)
    const result = preference(history)
    expect(at(result, 40) - at(result, 200)).toBeGreaterThan(2)
    expect(at(result, 4700) - at(result, 7800)).toBeGreaterThan(2)
    expect(at(result, 12500) - at(result, 7800)).toBeGreaterThan(1)
  })

  test('can find a +6 or +9 dB bass and asymmetric treble target before stopping', () => {
    for (const bass of [6, 9]) expect(listen(bass, 2.5).rms).toBeLessThan(0.5)
  })

  test('a wrong-sign first choice can be corrected without losing the treble decision', () => {
    const { history, rms } = listen(3, 2, 0, -0.7)
    const first = preference(history.slice(0, 1))
    // It doesn't follow a first answer all the way.
    expect(at(first, 50) - at(first, 1000)).toBeLessThan(-2)
    expect(rms).toBeLessThan(0.25)
    expect(propose(history, 100).reason).toBe('stable')
    expect(propose(history.slice(0, -1), 100).direction).toEqual(history.at(-1)!.direction)
    expect(listen(3, 2, 0, 1).rms).toBeLessThan(0.25)
  })

  test('more complex preferences earn extra comparisons; simple ones settle earlier', () => {
    const simple = listen(3, 2)
    const strong = listen(9, 5, -4)
    expect(simple.rms).toBeLessThan(0.25)
    expect(strong.rms).toBeLessThan(0.4)
    expect(strong.history.length).toBeGreaterThan(simple.history.length)
    expect(strong.history.length).toBeLessThan(roundLimit)
    // An old auto-complete session stays complete even when this survey would continue.
    const old = strong.history.slice(0, 8)
    expect(legacyCompleted(old)).toBe(true)
    expect(propose(old, 100).done).toBe(false)
  })

  test('a later reversed comparison can revise a bass choice made on another track', () => {
    const first = propose([], 120).direction
    const history = [{ direction: first, value: 0.65, balance }]
    for (let i = 0; i < 3; i++) history.push({ direction: propose(history, 120).direction, value: 0, balance })
    const before = preference(history)
    const revised = preference([...history, { direction: first.map(x => -x), value: 0.5, balance: { ...balance, tracks: [2] } }])
    const bass = (curve: Curve) => at(curve, 40) - at(curve, 1000)
    expect((bass(before) - bass(revised)) * Math.sign(first[0])).toBeGreaterThan(1.5)
  })

  test('a stronger bass preference changes the follow-up shape, not just its gain', () => {
    function followUp(value: number) {
      const history = [{ direction: propose([], 37).direction, value, balance }]
      return propose(history, 37).direction
    }
    const mild = followUp(0), strong = followUp(0.9)
    const projection = mild.reduce((s, d, i) => s + d * strong[i], 0)
    const scale = projection / mild.reduce((s, d) => s + d * d, 0)
    expect(peak(strong.map((x, i) => x - scale * mild[i]))).toBeGreaterThan(0.5)
  })

  test('repeated endpoints still explore warmth, voice and treble, then stop', () => {
    const history: Choice[] = []
    const lines: Curve[] = []
    for (let i = 0; i < roundLimit; i++) {
      const { done, direction } = propose(history, 131)
      if (done) break
      expect(peak(direction)).toBeLessThanOrEqual(7.000001)
      const current = preference(history)
      const a = audition(current, direction, -1), b = audition(current, direction, 1)
      // Compare actual endpoints after the travel limit, ignoring common gain.
      const delta = b.map((x, j) => x - a[j])
      const avg = delta.reduce((s, x) => s + x, 0) / delta.length
      const variance = delta.reduce((s, x) => s + (x - avg) ** 2, 0) / delta.length
      expect(Math.sqrt(variance)).toBeGreaterThan(1.5)
      lines.push(new Float64Array(direction))
      history.push({ direction, value: 1, balance })
    }
    expect(propose(history, 131).reason).toBe('limit')
    const separation = (f: number, ref: number) =>
      Math.max(...lines.map(line => Math.abs(at(line, f) - at(line, ref))))
    expect(Math.abs(at(lines[0], 50) - at(lines[0], 1000))).toBeGreaterThan(5)
    expect(separation(230, 900)).toBeGreaterThan(2)
    expect(separation(2200, 900)).toBeGreaterThan(2)
    expect(separation(8000, 900)).toBeGreaterThan(3)
  })

  test('ties stop only after broad coverage, even if an old session would already have finished', () => {
    const history: Choice[] = []
    for (let i = 0; i < 4; i++) {
      const { direction, done } = propose(history, 37)
      expect(done).toBe(false)
      history.push({ direction, value: null })
      if (i === 1) expect(legacyCompleted(history)).toBe(true)
    }
    expect(propose(history, 37).reason).toBe('ties')
    const bassOnly = [0, 1, 2, 3].map(seed => ({ direction: focusDirection('low', seed), value: null }))
    const missing = propose(bassOnly, 37)
    expect(missing.done).toBe(false)
    const next = new Float64Array(missing.direction)
    expect(Math.abs(at(next, 8000) - at(next, 900))).toBeGreaterThan(3)
  })

  test('after coverage, two consecutive ties finish without undoing a choice', () => {
    const history: Choice[] = []
    for (const value of [null, 0.6, null, null]) {
      const { direction, done } = propose(history, 2)
      expect(done).toBe(false)
      history.push({ direction, value })
    }
    expect(propose(history, 2).done).toBe(true)
    expect(preference(history)).toEqual(preference(history.slice(0, 2)))
  })

  test('manual tuning never counts as coverage or changes the guided stopping decision', () => {
    const history: Choice[] = []
    const fineTune = { direction: rangeDirection(100, 300, 0), value: 0.6, fineTune: true }
    for (const value of [0.6, 0.25, null, null]) {
      const { direction } = propose(history, 13)
      history.push({ direction, value })
      const before = propose(history, 13)
      history.push(fineTune)
      expect(propose(history, 13)).toEqual(before)
    }
    expect(guidedCount(history)).toBe(4)
    expect(propose(history, 13).reason).toBe('ties')
    expect(propose(history.slice(0, -2), 13).done).toBe(false)
  })

  test('a hearing limit changes the questions and evidence, not just the exported curve', () => {
    const upperHz = 8000, history: Choice[] = []
    const inaudible = rangeDirection(12000, 17500, 0)
    expect(peak(preference([{ direction: inaudible, value: 1, balance: { ...balance, upperHz } }]))).toBe(0)
    for (let round = 0; round < roundLimit; round++) {
      const { direction, done } = propose(history, 21, upperHz)
      if (done) break
      const curve = new Float64Array(direction)
      expect(peak(curve.filter((_, i) => hz(i) >= upperHz))).toBe(0)
      expect(peak(curve)).toBeGreaterThan(2.999)
      // The second question is about treble.
      history.push({ direction, value: round === 1 ? 0.6 : 0, balance: { ...balance, upperHz } })
    }
    const result = preference(history)
    expect(Math.abs(at(result, 6000) - at(result, 50))).toBeGreaterThan(1)
    expect(peak(result.filter((_, i) => hz(i) >= upperHz))).toBeLessThan(1e-8)
    expect(history.length).toBeLessThan(roundLimit)
  })

  test('coverage ranks only a short list and cannot change the stopping decision', () => {
    const history: Choice[] = []
    for (let i = 0; i < 4; i++) history.push({ direction: propose(history, 0).direction, value: 0, balance })
    const first = propose(history, 0)
    let calls = 0
    const alternative = propose(history, 0, undefined, direction => {
      calls++
      return Math.abs(coordinate(new Float64Array(direction), first.direction)) > 0.95 ? 0 : 1
    })
    expect(calls).toBeLessThanOrEqual(3)
    expect(alternative.direction).not.toEqual(first.direction)
    while (history.length < roundLimit) {
      const next = propose(history, 0)
      expect(propose(history, 0, undefined, () => 0).done).toBe(next.done)
      if (next.done) break
      history.push({ direction: next.direction, value: 0, balance })
    }
    expect(history.length).toBeLessThan(roundLimit)
  })

  test('consistent center choices settle after broad coverage, before the cap', () => {
    const history: Choice[] = []
    while (history.length < roundLimit) {
      const { direction, done } = propose(history, 2)
      if (done) break
      history.push({ direction, value: 0, balance })
    }
    expect(history.length).toBeGreaterThanOrEqual(4)
    expect(history.length).toBeLessThan(roundLimit)
    expect(peak(preference(history))).toBe(0)
  })
})
