import { expect, test } from 'bun:test'
import { parseBaseline } from '../src/baseline'
import { at } from '../src/grid'
import { focusDirection, guidedCount, preference, rangeDirection } from '../src/inference'
import { correction, decodeSession, fresh, load, validRange } from '../src/session'

test('a model with no starting EQ stays uncorrected on resume, without losing the previous curve', () => {
  const name = 'Studio headphones'
  const originalEQ = { name, base: focusDirection('mid', 3), startingTarget: 'Diamond' }
  const saved = JSON.stringify({ ...fresh(), name, resume: 'Compare', originalEQ, startingTarget: 'Diamond' })
  const restored = load({ getItem: () => saved })
  expect(restored.name).toBe(name)
  expect(restored.resume).toBe('Compare')
  expect(restored.base).toEqual([])
  expect(restored.startingTarget).toBeUndefined()
  expect(restored.originalEQ).toEqual(originalEQ)
})

test('old AutoEq, Diamond and custom calibrations resume with the exact starting sound', () => {
  const base = focusDirection('low', 1)
  for (const startingTarget of ['AutoEq', 'Diamond', undefined]) {
    const name = startingTarget ? 'Studio headphones' : 'custom.txt'
    const saved = JSON.stringify({ ...fresh(), name, base, startingTarget, resume: 'Export' })
    const restored = load({ getItem: () => saved })
    expect(restored.resume).toBe('Export')
    expect(restored.name).toBe(name)
    expect(restored.base).toEqual(base)
    expect(restored.startingTarget).toBe(startingTarget)
  }
})

test('an older calibration resumes its manual adjustments without counting them as guided rounds', () => {
  const range = { lowHz: 100, highHz: 300 }
  const choices = [
    { direction: focusDirection('high', 5), value: -0.5 },
    { direction: rangeDirection(100, 300, 6), value: 0.6, range },
    { direction: focusDirection('mid', 7), value: 0.25 },
  ]
  const saved = JSON.stringify({ ...fresh(), version: undefined, resume: 'Balance', choices, balanceEnd: 1 })
  const restored = load({ getItem: name => name === 'overtone.session.v1' ? saved : null })
  expect(restored.resume).toBe('Fine tune')
  expect(guidedCount(restored.choices)).toBe(1)
  expect(restored.choices[1].range).toEqual(range)
  expect(preference(restored.choices)).toEqual(preference(choices))
})

test('old automatic finishes survive migration but do not finish resumed rounds again', () => {
  const direction = focusDirection('low', 1)
  for (const choices of [Array(2).fill({ direction, value: null }), Array(8).fill({ direction, value: 0.5 })]) {
    const saved = JSON.stringify({ ...fresh(), version: undefined, choices })
    const restored = load({ getItem: () => saved })
    expect(restored.balanceEnd).toBe(choices.length)
    const resumed = JSON.stringify({ ...restored, balanceEnd: undefined })
    expect(load({ getItem: () => resumed }).balanceEnd).toBeUndefined()
  }
})

test('undo after returning to Balance keeps earlier manual choices separate', () => {
  const choices = [
    { direction: focusDirection('mid', 4), value: 0.1, fineTune: true },
    { direction: focusDirection('high', 8), value: -0.4 },
  ]
  const saved = JSON.stringify({ ...fresh(), choices, resume: 'Balance', balanceEnd: 2 })
  const restored = load({ getItem: () => saved })
  expect(guidedCount(restored.choices)).toBe(1)
  expect(guidedCount(restored.choices.slice(0, -1))).toBe(0)
})

test('old fit settings keep the selected mode and rate, including Super Compact versus Precision', () => {
  for (const [legacy, mode] of [
    [{ tolerance: 0.15, superCompact: true }, 'superCompact'],
    [{ tolerance: 0.15 }, 'precision'],
    [{ tolerance: 0.15, superCompact: 'false' }, 'precision'],
    [{ tolerance: 0.25 }, 'balanced'],
    [{ tolerance: 0.5 }, 'compact'],
  ] as const) {
    const saved = JSON.stringify({ ...fresh(), fit: { rate: 96000, ...legacy }, resume: 'Export' })
    expect(load({ getItem: () => saved }).fit).toStrictEqual({ rate: 96000, mode })
  }
})

test('saved export modes round-trip without numeric limits or inherited mode names', () => {
  for (const mode of ['precision', 'balanced', 'compact', 'superCompact', 'editable']) {
    const fit = { rate: 44100, mode }
    const saved = JSON.stringify({ ...fresh(), fit, resume: 'Export' })
    expect(load({ getItem: () => saved }).fit).toStrictEqual(fit)
  }
  for (const mode of ['constructor', '__proto__', ['precision'], null]) {
    expect(decodeSession({ ...fresh(), fit: { rate: 96000, mode } }).fit).toStrictEqual({ rate: 96000, mode: 'balanced' })
  }
  expect(decodeSession({ ...fresh(), fit: { rate: 0, mode: 'compact' } }).fit).toEqual(fresh().fit)
})

test('Custom remembers a valid maximum across reloads and mode changes, never accepting unsafe limits', () => {
  for (const customLimit of [1, 13, 64]) {
    for (const mode of ['custom', 'precision']) {
      const fit = { rate: 88200, mode, customLimit }
      const saved = JSON.stringify({ ...fresh(), fit })
      expect(load({ getItem: () => saved }).fit).toStrictEqual(fit)
    }
  }
  for (const customLimit of [undefined, null, 0, -1, 65, 12.5, '8', Infinity, NaN]) {
    const fit = { rate: 88200, mode: 'custom', customLimit }
    expect(decodeSession({ ...fresh(), fit }).fit).toStrictEqual({ rate: 88200, mode: 'balanced' })
  }
})

test('manual filters resume Fine tune in order, at export precision, without limiting explicit frequencies', () => {
  const manual = [
    { type: 'LSC', freq: 20, gain: 18, q: 0.1, enabled: true },
    { type: 'PK', freq: 9234.56789, gain: -3.1234, q: 2.71828, enabled: false, note: 'bypassed' },
    { type: 'HSC', freq: 20000, gain: -18, q: 20, enabled: true },
  ]
  const saved = { ...fresh(), upperHz: 8000, manual }
  const restored = load({ getItem: () => JSON.stringify(saved) })
  expect(restored.manual).toStrictEqual([
    manual[0], { type: 'PK', freq: 9234.568, gain: -3.123, q: 2.7183, enabled: false }, manual[2],
  ])
  expect(restored.resume).toBe('Fine tune')
  expect(restored.choices).toEqual([])
  expect(decodeSession({ ...saved, resume: 'Compare' }).resume).toBe('Compare')
  expect(decodeSession({ ...saved, manual: [] }).resume).toBeUndefined()
  expect(decodeSession(fresh()).manual).toBeUndefined()
})

test('invalid manual filters reject the session even if bypassed, rather than silently changing the tuning', () => {
  const filter = { type: 'PK', freq: 1200, gain: -2, q: 1.4, enabled: false }
  const session = fresh()
  const atLimit = Array(24).fill(filter)
  expect(decodeSession({ ...session, manual: atLimit }).manual).toEqual(atLimit)
  for (const manual of [null, filter, [null], [...atLimit, filter]]) {
    expect(() => decodeSession({ ...session, manual })).toThrow()
  }
  for (const bad of [
    { type: 'HP' }, { enabled: undefined }, { enabled: 'false' }, { freq: '1200' },
    { freq: 19.9999 }, { freq: 20000.001 }, { gain: -18.001 }, { gain: 18.001 },
    { q: 0.09999 }, { q: 20.001 }, { gain: NaN }, { q: Infinity },
  ]) {
    expect(() => decodeSession({ ...session, manual: [filter, { ...filter, ...bad }] })).toThrow()
  }
})

test('sweep reviews keep their order and resolve only to the original unprotected marks', () => {
  const mark = { lo: 7400, hi: 7600, db: -3, pass: 1, excluded: false }
  const session = { ...fresh(), marks: [mark, { ...mark, pass: 2 }, { ...mark, excluded: true }],
    choices: [{ direction: focusDirection('low', 1), value: -0.5 }] }
  const first = { indices: [1, 0], strength: 0, after: 0, guided: true }
  const last = { indices: [1], strength: 1, after: 1, guided: false }
  const reviews = [first, last, { ...last, strength: null }]
  const restored = decodeSession({ ...session, reviews })
  expect(restored.reviews).toStrictEqual(reviews)
  first.indices.reverse()
  expect(restored.reviews![0].indices).toEqual([1, 0])
  for (const invalid of [null, first, [null], [first, first], [last, first],
    ...[[], [2], [-1], [3], [0.1], [0, 0], ['1']].map(indices => [{ ...last, indices }]),
    ...[-0.1, 1.1, NaN, '0', undefined].map(strength => [{ ...last, strength }]),
    ...[-1, 0.1, 2, '0'].map(after => [{ ...last, after }]), [{ ...last, guided: 1 }]]) {
    expect(() => decodeSession({ ...session, reviews: invalid })).toThrow()
  }
})

test('a two-axis check is one absolute, disjoint decision on unprotected marks', () => {
  const mark = { lo: 7400, hi: 7600, db: -3, pass: 1, excluded: false }
  const session = { ...fresh(), marks: [mark, mark, mark, { ...mark, excluded: true }] }
  const second = { indices: [2, 1], strength: 1 }
  const review = { indices: [0], strength: 0, after: 0, guided: false, local: 'set', second }
  const restored = decodeSession({ ...session, reviews: [review] })
  expect(restored.reviews).toStrictEqual([review])
  second.indices.reverse()
  second.strength = 0.75
  expect(restored.reviews![0].second).toStrictEqual({ indices: [2, 1], strength: 1 })

  for (const invalid of [
    { guided: true }, { local: 'scale' }, { local: undefined }, { strength: null }, { second: null },
    { indices: [] }, { indices: [0, 0] }, { indices: [0, 2] },
    ...[[], [2, 2], [0], [1, 3], [4], [-1], [1.1], ['2'], null].map(indices => ({ second: { ...second, indices } })),
    ...[null, undefined, -0.01, 1.01, NaN, Infinity, '0.5'].map(strength => ({ second: { ...second, strength } })),
  ]) {
    expect(() => decodeSession({ ...session, reviews: [{ ...review, ...invalid }] })).toThrow()
  }
})

test('saved linear passes retain the octave preference and older sessions stay logarithmic', () => {
  const session = fresh()
  const octave = { low: 50, high: 15000, pace: 8.5, delay: 310 }
  for (const settings of [octave, { ...octave, linearSeconds: 2 }, { ...octave, linearSeconds: 200 }]) {
    const saved = JSON.stringify({ ...session, settings })
    const restored = load({ getItem: () => saved })
    expect(restored.settings).toStrictEqual(settings)
  }
  for (const linearSeconds of [1.99, 201, NaN, null, '20']) {
    expect(() => decodeSession({ ...session, settings: { ...octave, linearSeconds } })).toThrow()
  }
})

test('sweep range allows the full audible band but rejects out-of-range or too narrow intervals', () => {
  expect(validRange(20, 20000)).toBe(true)
  expect(validRange(19, 20000)).toBe(false)
  expect(validRange(20, 20001)).toBe(false)
  expect(validRange(14142, 20000)).toBe(true)
  expect(validRange(14143, 20000)).toBe(false)
  expect(validRange(20000, 1000)).toBe(false)
  expect(validRange(1000, NaN)).toBe(false)
})

test('overlapping protection bridges the whole baseline notch regardless of mark order', () => {
  const base = parseBaseline('7500,0\n7700,-9\n7900,0')
  const a = { lo: 7450, hi: 7780, db: 5, excluded: true, pass: 1 }
  const b = { ...a, lo: 7650, hi: 7950, pass: 2 }
  const merged = correction(base, [{ ...a, hi: b.hi }])
  for (const marks of [[a, b], [b, a]]) {
    const result = correction(base, marks)
    expect(Math.abs(at(result, 7700))).toBeLessThan(0.1)
    expect(result).toEqual(merged)
  }
})
