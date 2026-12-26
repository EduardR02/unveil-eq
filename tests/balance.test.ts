import { describe, expect, test } from 'bun:test'
import { at, hz, N, OCT, type Curve } from '../src/grid'
import { audition, focusDirection, guidedCount, preference, propose, roundFocus, roundLimit, type Choice } from '../src/inference'
import { bassOnly, center, contour, present } from '../src/directions'

const balance = { version: 3 } as const
const peak = (xs: ArrayLike<number>) => Math.max(...Array.from(xs, Math.abs))
const curve = (db: (f: number) => number): Curve => new Float64Array(N).map((_, i) => db(hz(i)))
const tone = (bass: number, treble: number, middle = 0) => curve(f =>
  bass / (1 + (f / 140) ** 3) + treble / (1 + (4000 / f) ** 4) + middle * Math.exp(-(Math.log2(f / 700) ** 2)))

// RMS error and the worst third of an octave, both regardless of volume.
function miss(target: Curve, current: Curve) {
  const error = target.map((x, i) => x - current[i])
  const mean = error.reduce((s, x) => s + x) / N
  const width = OCT / 3
  let worst = 0, sum = 0
  for (let i = 0; i < N; i++) {
    sum += error[i] - mean
    if (i >= width) sum -= error[i - width] - mean
    if (i >= width - 1) worst = Math.max(worst, Math.abs(sum) / width)
  }
  return { rms: Math.sqrt(error.reduce((s, x) => s + (x - mean) ** 2, 0) / N), worst }
}

function best(target: Curve, current: Curve, direction: number[]) {
  const projection = direction.reduce((s, d, i) => s + d * (target[i] - current[i]), 0)
  return Math.max(-1, Math.min(1, projection / direction.reduce((s, d) => s + d * d, 0)))
}

// Continue a session with a listener who always finds the best spot on the slider.
function listen(target: Curve, start: Choice[] = [], limit = roundLimit) {
  const history = [...start]
  while (guidedCount(history) < limit) {
    const { direction, done } = propose(history, 100)
    if (done) break
    history.push({ direction, value: best(target, preference(history), direction), balance })
  }
  return history
}

describe('overall balance first', () => {
  test('opens with bass alone, then treble alone, and asks for bass again by the fourth question', () => {
    for (const upperHz of [undefined, 12000, 7000]) for (const seed of [0, 1, 100]) for (const value of [0, 0.6, -0.6]) {
      const history: Choice[] = []
      for (let i = 0; i < 4; i++) {
        const { direction, done } = propose(history, seed, upperHz)
        expect(done).toBe(false)
        history.push({ direction, value: i ? 0 : value, balance: { ...balance, upperHz } })
      }
      const [bass, treble, ...later] = history.map(choice => new Float64Array(choice.direction))
      expect(bassOnly(bass, upperHz)).toBe(true)
      expect(Math.abs(at(bass, 40) - at(bass, 1000))).toBeGreaterThan(5)
      expect(Math.abs(at(treble, 40) - at(treble, 400))).toBeLessThan(0.5)
      expect(Math.abs(at(treble, 6500) - at(treble, 400))).toBeGreaterThan(2)
      expect(later.some(direction => bassOnly(direction, upperHz))).toBe(true)
    }
  })

  test.each([
    ['bright and thin', tone(7, -6)], ['dark and boomy', tone(-6, 5)], ['too much of both', tone(-5, -5)], ['hollow', tone(-4, -4, 4)],
  ])('four answers bring a %s start into range', (_, target) => {
    const start = miss(target, preference([])), after = miss(target, preference(listen(target, [], 4)))
    expect(after.rms).toBeLessThan(0.4 * start.rms)
    expect(after.worst).toBeLessThan(3)
  })
})

describe('one wrong answer', () => {
  const target = tone(7, -3)
  test.each([0, 0.25, -0.5])('a first answer of %d times the right one is made up for within five', scale => {
    const { direction } = propose([], 100)
    const history = listen(target, [{ direction, value: scale * best(target, preference([]), direction), balance }])
    expect(miss(target, preference(history.slice(0, 5))).rms).toBeLessThan(1)
    expect(miss(target, preference(history)).rms).toBeLessThan(0.35)
    expect(history.length).toBeLessThan(11)
  })

  test.each([1, 2, 3])('a wrong answer number %i + 1 is made up for as well', at => {
    const history = listen(target, [], at), { direction } = propose(history, 100)
    history.push({ direction, value: 0.6, balance })
    expect(miss(target, preference(listen(target, history))).rms).toBeLessThan(0.5)
  })

  test('leaving the slider in the center never finishes early, least of all in the first rounds', () => {
    const history: Choice[] = []
    for (let i = 0; i < 4; i++) {
      const { direction, done } = propose(history, 100)
      expect(done).toBe(false)
      history.push({ direction, value: 0, balance })
    }
    // Not being able to tell at first doesn't keep the rest from being found.
    expect(miss(target, preference(listen(target, history.slice(0, 1)))).rms).toBeLessThan(0.35)
  })
})

test('a saved session replays to the same curve', () => {
  const answers: [number[], number][] = [[focusDirection('low', 0), 0.6], [focusDirection('high', 0), -0.4],
    [focusDirection('mid', 1), 0.2], [focusDirection('low', 2), -1], [focusDirection('mid', 2), 0], [focusDirection('low', 0), 0.3]]
  const curve = preference(answers.map(([direction, value], i) => ({ direction, value, balance: { ...balance, tracks: [i % 2 + 1], support: 0.8 } })))
  const before = [0.341723, 0.51451, 0.723265, 0.346059, 0.221668, 0.517247, 0.012592, -1.740025, -1.342376]
  for (const [i, gain] of before.entries()) expect(curve[i * 120]).toBeCloseTo(gain, 5)
})

test('the kept replay never answers for another history, or for a curve that was edited', () => {
  const answer = { direction: focusDirection('low', 0), value: 0.6, balance }, history: Choice[] = [answer]
  const one = preference(history), expected = one.slice()
  one.fill(0)
  expect(preference([...history])).toEqual(expected)
  history.push({ ...answer, value: -0.6 })
  expect(preference(history)).not.toEqual(expected)
  history[1] = { ...answer, value: 0 }
  const center = preference(history)
  history[1] = { ...answer, value: 0.5 }
  expect(preference(history)).not.toEqual(center)
  expect(preference([answer])).toEqual(expected)
})

describe('sessions that began with untagged answers', () => {
  const old: Choice[] = [
    { direction: focusDirection('low', 0), value: 0.6 }, { direction: focusDirection('mid', 1), value: -0.4 },
    { direction: focusDirection('high', 0), value: null }, { direction: focusDirection('mid', 2), value: 0.3 },
  ]
  const heard = preference(old)

  test('they keep sounding as before, and are not evidence for new answers', () => {
    let added: Curve = new Float64Array(N)
    for (const { direction, value } of old) added = audition(added, direction, value ?? 0)
    expect(heard).toEqual(added)
    // Staying at the center changes nothing, even on a line already answered.
    for (const { direction } of [...old, propose(old, 5)]) {
      const after = preference([...old, { direction, value: 0, balance }])
      expect(peak(after.map((x, i) => x - heard[i]))).toBeLessThan(1e-9)
    }
    // A new answer moves the sound exactly as far as it would without them.
    const next = [{ direction: focusDirection('low', 0), value: 0.3, balance }, { direction: focusDirection('high', 1), value: -0.5, balance }]
    const alone = preference(next), mixed = preference([...old, ...next])
    expect(peak(mixed.map((x, i) => x - heard[i] - alone[i]))).toBeLessThan(1e-9)
  })

  test.each([1, 2, 3])('after %i old answers, asks something new and still finds the target', count => {
    const target = tone(6, 2.5)
    const start: Choice[] = [focusDirection('low', 0), focusDirection('high', 0), focusDirection('mid', 0)].slice(0, count)
      .map((direction, i) => ({ direction, value: i ? 0.2 : -0.5 }))
    const { direction, done } = propose(start, 100)
    expect(done).toBe(false)
    const energy = (x: number[]) => Math.sqrt(x.reduce((s, d) => s + d * d, 0))
    for (const { direction: previous } of start) {
      const overlap = previous.reduce((s, d, i) => s + d * direction[i], 0) / energy(previous) / energy(direction)
      expect(Math.abs(overlap)).toBeLessThan(0.8)
    }
    const history = listen(target, start)
    expect(miss(target, preference(history)).rms).toBeLessThan(0.5)
    expect(propose(history, 100).done).toBe(true)
  })
})

test('the curve runs smoothly past the hearing limit, back toward the starting sound', () => {
  const history: Choice[] = []
  for (let i = 0; i < 3; i++) history.push({ direction: propose(history, 4, 8000).direction, value: 0.6, balance: { ...balance, upperHz: 8000 } })
  const earlier = preference(history), limit = at(earlier, 8000) - at(earlier, 700), top = at(earlier, 20000) - at(earlier, 700)
  expect(Math.abs(limit)).toBeGreaterThan(1)
  expect(top / limit).toBeGreaterThan(0)
  expect(top / limit).toBeLessThan(1)
  for (let i = 1; i < N; i++) if (hz(i) > 7000) expect(Math.abs(earlier[i] - earlier[i - 1])).toBeLessThan(0.1)
  // New answers can still change what was hidden before.
  const { direction } = propose(history, 4)
  const later = preference([...history, { direction, value: 0.3, balance }])
  expect(peak(later.map((db, i) => hz(i) < 8000 ? 0 : db - earlier[i]))).toBeGreaterThan(0.5)
})

test('no answer moves the sound more than 7 dB or past 12 dB, and reading a history never changes it', () => {
  for (const pattern of [[1], [-1, 1], [1, 1, -1, 0.9]]) {
    const history: Choice[] = []
    let before = preference(history)
    while (history.length < roundLimit) {
      const { direction, done } = propose(history, 7)
      if (done) break
      expect(peak(direction)).toBeLessThanOrEqual(7)
      history.push({ direction, value: pattern[history.length % pattern.length], balance })
      const saved = structuredClone(history), after = preference(history)
      expect(peak(after)).toBeLessThanOrEqual(12.000001)
      expect(peak(after.map((x, i) => x - before[i]))).toBeLessThanOrEqual(7.000001)
      expect(preference(history)).toEqual(after)
      expect(history).toEqual(saved)
      before = after
    }
  }
})

test('a run asks about bass alone twice at most', () => {
  for (const upperHz of [undefined, 12000]) for (let seed = 0; seed < 8; seed++) {
    const history: Choice[] = []
    for (;;) {
      const { direction, done } = propose(history, seed, upperHz)
      if (done) break
      // Answers that contradict each other keep the bass uncertain.
      history.push({ direction, value: [0.7, -0.4, -0.8, 0.5][(history.length + seed) % 4], balance: { ...balance, upperHz, tracks: [history.length] } })
    }
    expect(history.filter(({ direction }) => bassOnly(direction, upperHz)).length).toBe(2)
  }
})

const limits = [undefined, 8000, 9000, 11000, 14000, 20000]
function line(hz: number, kind: 'low' | 'high' | 'bell', width: number, upperHz?: number, gain = 5) {
  const axis = contour(hz, kind, width)
  center(axis, upperHz)
  return present(axis, gain, 0)
}

test('Adaptive makes way for Off only when nothing but the bass changes', () => {
  for (const upperHz of limits) {
    // Bass and sub-bass, at either order, size and common gain.
    for (const [hz, width] of [[140, 3.2], [60, 4.8]]) {
      for (const gain of [-7, 3, 5.2]) {
        const shelf = line(hz, 'low', width, upperHz, gain)
        expect(bassOnly(shelf, upperHz)).toBe(true)
        expect(bassOnly(shelf.map(db => db + 2), upperHz)).toBe(true)
      }
    }
    // So are deep bass alone, and deep bass against kick drum.
    const kick = line(105, 'bell', 5, upperHz)
    expect(bassOnly(kick, upperHz)).toBe(true)
    expect(bassOnly(line(60, 'low', 4.8, upperHz).map((db, i) => db - kick[i]), upperHz)).toBe(true)
    // A higher shelf, bells and treble change something else as well.
    for (const other of [line(350, 'low', 3.2, upperHz), line(632, 'low', 0.8, upperHz),
      line(300, 'bell', 3.6, upperHz), line(2100, 'bell', 3, upperHz), line(4100, 'high', 4, upperHz), Array(961).fill(3)]) {
      expect(bassOnly(other, upperHz)).toBe(false)
    }
    const opposed = line(60, 'low', 4.8, upperHz).map((db, i) => db - line(4100, 'high', 4, upperHz)[i])
    expect(bassOnly(opposed, upperHz)).toBe(false)
  }
})

test('every round gets a listening tip for the range it changes', () => {
  const tip = (hz: number, kind: 'low' | 'high' | 'bell', width: number, upperHz?: number) => {
    const line = contour(hz, kind, width)
    center(line, upperHz)
    return [1, -1].map(sign => { const { kind, variant } = roundFocus(Array.from(line, db => 5 * sign * db)); return kind + variant })
  }
  for (const upperHz of [undefined, 14000]) {
    expect(tip(120, 'low', 3.5, upperHz)).toEqual(['low0', 'low0'])
    expect(tip(300, 'bell', 6, upperHz)).toEqual(['mid0', 'mid0'])
    expect(tip(1000, 'bell', 6, upperHz)).toEqual(['mid1', 'mid1'])
    expect(tip(2800, 'bell', 6, upperHz)).toEqual(['mid2', 'mid2'])
    expect(tip(3000, 'high', 3.5, upperHz)).toEqual(['high0', 'high0'])
    expect(tip(6000, 'bell', 6, upperHz)).toEqual(['high2', 'high2'])
    expect(tip(11000, 'bell', 6, upperHz)).toEqual(['high1', 'high1'])
  }
})
