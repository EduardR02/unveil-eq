import { expect, test } from 'bun:test'
import { add, at, flat, hz, N, OCT } from '../src/grid'
import type { Curve, Filter } from '../src/grid'
import { audition, focusDirection, preference, propose, rangeDirection, type Choice } from '../src/inference'
import { musicProfile } from '../src/musicProfile'
import { compile, emptyLayer, exportPlan, fit, fitLayer, format, preamp, presetFor, response, sameShape, withoutSweepGain } from '../src/peq'
import type { Compiled, ExportFit, ExportPlan, Scope } from '../src/peq'
import { limitEQ } from '../src/upperEQ'
import { correction, fresh, load } from '../src/session'
import { reviewedLayers } from '../src/sweepReview'
import { reviewCurve, reviewPair, strengthAt, withReview } from '../src/reviewRound'

// Independent check against the unnormalized RBJ coefficients on the unit circle.
function reference({ type, freq, gain, q }: Filter, rate: number, f: number) {
  const a = 10 ** (gain / 40), w = 2 * Math.PI * freq / rate
  const c = Math.cos(w), alpha = Math.sin(w) / (2 * q)
  const angle = 2 * Math.PI * f / rate
  function power(b0: number, b1: number, b2: number) {
    return ((b0 + b2) * Math.cos(angle) + b1) ** 2 + ((b0 - b2) * Math.sin(angle)) ** 2
  }
  if (type === 'PK') {
    return 10 * Math.log10(power(1 + alpha * a, -2 * c, 1 - alpha * a) /
      power(1 + alpha / a, -2 * c, 1 - alpha / a))
  }
  const s = type === 'LSC' ? -1 : 1, plus = a + 1, minus = a - 1
  const h = plus + s * minus * c, l = plus - s * minus * c, k = 2 * Math.sqrt(a) * alpha
  return 10 * Math.log10(a * a * power(h + k, -2 * (s * minus + plus * c), h - k) /
    power(l + k, 2 * (s * minus - plus * c), l - k))
}

function checkFit(target: Curve, rate: number, tolerance: number) {
  const filters = fit(target, rate, tolerance)
  const actual = response(filters, rate)
  let energy = 0, peak = 0
  for (let i = 0; i < N; i++) {
    const e = Math.abs(actual[i] - target[i])
    energy += e * e
    peak = Math.max(peak, e)
  }
  expect(Math.sqrt(energy / N)).toBeLessThanOrEqual(tolerance)
  expect(peak).toBeLessThanOrEqual(3 * tolerance)
  return filters
}

test('matches digital biquads, including resonant shelves and both sample-rate extremes', () => {
  const filters: Filter[] = [
    { type: 'LSC', freq: 150, gain: 8, q: 1.3 },
    { type: 'PK', freq: 20, gain: -11, q: 38 },
    { type: 'HSC', freq: 18700, gain: -5, q: 0.55 },
  ]
  for (const rate of [44100, 192000]) {
    const curve = response(filters, rate)
    for (const i of [0, 1, 200, 320, 600, 900, N - 1]) {
      const expected = filters.reduce((sum, filter) => sum + reference(filter, rate, hz(i)), 0)
      expect(curve[i]).toBeCloseTo(expected, 6)
    }
  }
})

test('headroom includes DC, Nyquist, and combined off-grid maxima, not the sum of boosts', () => {
  for (const type of ['LSC', 'HSC'] as const) {
    const f = { type, freq: type === 'LSC' ? 23 : 20400, gain: 7, q: 0.5 }
    expect(preamp([f], 44100)).toBe(-7)
  }
  const filters: Filter[] = [
    { type: 'PK', freq: 8027, gain: 7.5, q: 38 },
    { type: 'PK', freq: 8107, gain: 4.5, q: 28 },
    { type: 'LSC', freq: 13100, gain: -3, q: 1.4 },
  ]
  let peak = 0
  for (let f = 8000; f <= 8150; f += 0.1) {
    peak = Math.max(peak, filters.reduce((v, band) => v + reference(band, 48000, f), 0))
  }
  const db = preamp(filters, 48000)
  expect(peak + db).toBeLessThanOrEqual(1e-8)
  expect(peak + db).toBeGreaterThan(-0.013)
})

test('a cut-only resonant shelf can still need headroom', () => {
  const shelf: Filter = { type: 'HSC', freq: 19000, gain: -9, q: 1.45 }
  const gain = Math.max(...response([shelf], 44100))
  expect(gain).toBeGreaterThan(0.5)
  expect(preamp([shelf], 44100) + gain).toBeLessThanOrEqual(0)
})

test('no sections for flat, one section for a broad shelf or an isolated narrow miss below RMS', () => {
  expect(fit(flat(), 48000, 0.25)).toEqual([])
  const shelf = response([{ type: 'LSC', freq: 116, gain: 5.3, q: 0.62 }], 192000)
  expect(checkFit(shelf, 192000, 0.15).map(f => f.type)).toEqual(['LSC'])
  const notch = response([{ type: 'PK', freq: 13540, gain: -2.4, q: 21 }], 44100)
  expect(checkFit(notch, 44100, 0.25)).toHaveLength(1)
})

test('a modest asymmetric bump does not require large opposing controls', () => {
  const shape = response([
    { type: 'PK', freq: 2211, gain: 13.2, q: 0.99 },
    { type: 'PK', freq: 2443, gain: -11.85, q: 1.01 },
  ], 48000)
  const filters = checkFit(shape, 48000, 0.25)
  expect(Math.max(...filters.map(f => Math.abs(f.gain)))).toBeLessThan(6)
  // Two real, neighboring high-contrast features must still survive.
  const deep = response([
    { type: 'PK', freq: 8110, gain: -13.2, q: 14 },
    { type: 'PK', freq: 8740, gain: 8.6, q: 17 },
  ], 48000)
  checkFit(deep, 48000, 0.15)
})

test('jointly fits a smooth preference plus overlapping non-biquad corrections', () => {
  const target = flat().map((_, i) => {
    const x = i / OCT
    return 2.4 * Math.cos(1.13 * x) + 1.2 * Math.sin(2.4 * x)
      - 5 * Math.exp(-(((x - 8.44) / 0.09) ** 2)) + 3 * Math.exp(-(((x - 8.56) / 0.12) ** 2))
  })
  checkFit(target, 48000, 0.25)
})

test('Precision needs no extra sections for two overlapping cuts and boosts on a broad rise', () => {
  const rate = 48000, tolerance = 0.15
  const source: Filter[] = [
    { type: 'PK', freq: 7500, gain: 2, q: 1.5 },
    { type: 'PK', freq: 9000, gain: -2, q: 6 },
    { type: 'PK', freq: 9700, gain: -1.4, q: 8 },
    { type: 'PK', freq: 10500, gain: 2, q: 9 },
    { type: 'PK', freq: 11300, gain: 1.6, q: 6 },
  ]
  const filters = fit(response(source, rate), rate, tolerance)
  expect(filters.length).toBeLessThanOrEqual(source.length)
  // The source gives an exact reference even halfway between fitted samples.
  let peak = 0
  for (let i = 0; i <= N - 1; i += 0.5) {
    const f = hz(i)
    let error = 0
    for (const band of source) error += reference(band, rate, f)
    for (const band of filters) error -= reference(band, rate, f)
    peak = Math.max(peak, Math.abs(error))
  }
  expect(peak).toBeLessThanOrEqual(tolerance)
})

// A loose timeout guards against runaway model growth on a real-sized fit.
test('fits twelve interacting treble resonances without a fixed band budget', () => {
  const source = Array.from({ length: 12 }, (_, i): Filter => ({
    type: 'PK', freq: 4060 * 2 ** (i / 6), gain: i % 2 ? 3.5 : -5, q: 10 + i % 5,
  }))
  const filters = checkFit(response(source, 44100), 44100, 0.15)
  expect(filters.length).toBeLessThanOrEqual(14)
}, 3000)

test('APO applies a single combined preamp and keeps independently editable layers', () => {
  const filter: Filter = { type: 'PK', freq: 1275, gain: 4.2, q: 2.5 }
  const text = format([filter], [{ ...filter, gain: -1.2 }], 48000, 'HD 600')
  expect(text).toContain(' - 48000 Hz\r\n# HD 600\r\n')
  const headroom = Number(text.match(/Preamp: ([-.\d]+) dB/)?.[1])
  expect(headroom).toBeLessThanOrEqual(-3)
  expect(headroom).toBeGreaterThan(-3.02)
  expect(text).toMatch(/# Correction\s+Filter 1: ON PK Fc 1275 Hz Gain 4.2 dB Q 2.5\s+# Preference\s+Filter 2: ON PK Fc 1275 Hz Gain -1.2 dB Q 2.5/)
  expect(musicProfile(text)).toEqual({ curve: response([filter, { ...filter, gain: -1.2 }], 48000) })
})

function maxError(a: Curve, b: Curve) {
  let peak = 0
  for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(a[i] - b[i]))
  return peak
}

function reopen(compiled: Compiled, scope: Scope) {
  const { text } = presetFor(compiled, scope)!
  const { curve } = musicProfile(text)
  // Compare must audition the actual downloaded filters for this scope.
  expect(maxError(curve, compiled[scope].gain!)).toBeLessThan(1e-10)
  return { text, curve }
}

function renderPlan(plan: ExportPlan) {
  const first = plan.first ? fitLayer(plan.first) : emptyLayer
  const second = plan.second ? fitLayer(plan.second) : emptyLayer
  return plan.finish(first, second)!
}

function trebleExport(features: [gain: number, center: number, sigma: number][], mode: ExportFit['mode']) {
  const rate = 48000, upperHz = 17000
  const target = limitEQ(flat().map((_, i) => {
    const f = hz(i)
    let db = 0
    for (const [gain, center, sigma] of features) {
      const x = Math.log2(f / center) / sigma
      db += gain * Math.exp(-0.5 * x * x)
    }
    return db
  }), upperHz)
  const compiled = renderPlan(exportPlan(target, flat(), emptyLayer, 'both', { rate, mode }, upperHz)!)
  const { curve } = reopen(compiled, 'both')
  expect(Math.abs(at(curve, upperHz))).toBeLessThanOrEqual(0.1)
  return { filters: compiled.correction.filters, peakError: maxError(curve, target), curve, target }
}

for (const mode of ['superCompact', 'compact', 'balanced', 'precision'] as const) {
  test(`${mode} keeps both shoulders of a small treble peak on a falling slope`, () => {
    const { curve, target } = trebleExport([
      [1.6, 9400, 0.28], [-1.1, 10700, 0.08], [0.75, 11200, 0.03],
      [-0.45, 11600, 0.05], [0.45, 12100, 0.04],
    ], mode)
    // A flat segment can meet the pointwise budget but lose the peak.
    // Keep at least half the requested rise from each neighboring trough.
    const tip = at(curve, 11200), expected = at(target, 11200)
    expect(Math.abs(tip - expected)).toBeLessThanOrEqual(0.15)
    for (const f of [10700, 11600]) {
      const shoulder = at(curve, f), wanted = at(target, f)
      expect(Math.abs(shoulder - wanted)).toBeLessThanOrEqual(0.15)
      expect(tip - shoulder).toBeGreaterThanOrEqual((expected - wanted) / 2)
    }
  })
}

test('Balanced exports a small isolated treble cut even when its overall RMS is low', () => {
  const { filters, peakError } = trebleExport([[-0.65, 12400, 0.027]], 'balanced')
  expect(filters).toHaveLength(1)
  expect(peakError).toBeLessThan(0.15)
})

for (const mode of ['balanced', 'precision'] as const) {
  test(`${mode} preserves closely spaced treble peaks and dips in the downloaded APO preset`, () => {
    const { filters, peakError } = trebleExport([
      [2, 11500, 0.13], [-1.5, 12100, 0.04], [1.2, 12600, 0.022],
      [-2, 13150, 0.026], [3.6, 14100, 0.05], [-1.1, 15400, 0.1],
    ], mode)
    expect(peakError).toBeLessThan(0.3)
    expect(filters.length).toBeLessThanOrEqual(12)
  })
}

for (const [mode, limit] of [['superCompact', 10], ['compact', 15], ['balanced', 20]] as const) {
  test(`${mode} shares the file budget, preserving manual values and the actual preview`, () => {
    const rate = 48000
    const peak = (freq: number, gain: number): Filter => ({ type: 'PK', freq, gain, q: 4 })
    const correction = response([peak(220, 4), peak(4000, -6)], rate)
    const preference = response([peak(220, -4), peak(750, 3)], rate)
    const filters = Array.from({ length: limit - 2 }, (_, i) => peak(15000.125 + 250 * i, -0.123))
    const manual = { filters, gain: response(filters, rate) }
    const plan = exportPlan(correction, preference, manual, 'both', { rate, mode })!
    const fitted = fitLayer(plan.first!)
    const output = plan.finish(fitted, emptyLayer)!
    const { text, curve } = reopen(output, 'both')
    expect(text.match(/^Filter \d+:/gm)).toHaveLength(limit)
    expect(text).toContain('# Correction + Preference\r\nFilter 1:')
    expect(text).toContain('# Manual filters\r\nFilter 3: ON PK Fc 15000.125 Hz Gain -0.123 dB Q 4')
    expect(presetFor(output, 'both')!.manual).toEqual(filters)
    expect(maxError(curve, add(add(correction, preference), manual.gain))).toBeLessThan(0.3)
    expect(Math.max(...curve) + output.both.headroom).toBeLessThanOrEqual(0)
    expect(presetFor(output, 'correction')).toBeNull()
    expect(presetFor(output, 'preference')).toBeNull()

    // With only one slot left, a previous two-band result must not escape.
    const extra = [...filters, peak(19500, 0.5)]
    const tighter = exportPlan(correction, preference, { filters: extra, gain: response(extra, rate) }, 'both', { rate, mode })!
    expect(tighter.finish(fitted, emptyLayer)).toBeNull()
    const limited = reopen(renderPlan(tighter), 'both')
    expect(limited.text.match(/^Filter \d+:/gm)).toHaveLength(limit)
    expect(limited.text).toContain('# Manual filters\r\nFilter 2: ON PK Fc 15000.125 Hz Gain -0.123 dB Q 4')
  })

  test(`${mode} reserves manual slots only for scopes that include them`, () => {
    const rate = 48000
    const filters = Array.from({ length: limit + 1 }, (_, i): Filter => ({ type: 'PK', freq: 500 + i * 500, gain: 1, q: 3 }))
    const correction = response(filters.slice(0, 1), rate), preference = response(filters.slice(1, 2), rate)
    const manual = { filters, gain: response(filters, rate) }
    for (const scope of ['both', 'manual'] as const) expect(exportPlan(correction, preference, manual, scope, { rate, mode })).toBeNull()
    for (const scope of ['correction', 'preference'] as const) {
      const plan = exportPlan(correction, preference, manual, scope, { rate, mode })!
      const { text, curve } = reopen(renderPlan(plan), scope)
      expect(text).not.toContain('# Manual filters')
      expect(text).toContain(scope === 'correction' ? '# Correction\r\n' : '# Preference\r\n')
      expect(maxError(curve, scope === 'correction' ? correction : preference)).toBeLessThan(0.15)
    }
    const exact = filters.slice(0, limit), full = { filters: exact, gain: response(exact, rate) }
    expect(exportPlan(correction, preference, full, 'both', { rate, mode })).toBeNull()
    const only = renderPlan(exportPlan(correction, preference, full, 'manual', { rate, mode })!)
    const cancelled = renderPlan(exportPlan(correction, correction.map(v => -v), full, 'both', { rate, mode })!)
    expect(reopen(only, 'manual').text).toBe(reopen(cancelled, 'both').text)
    expect(presetFor(only, 'manual')!.manual).toEqual(exact)
  })
}

test('Custom spends only the slots left after manual filters and does not pad a simple fit', () => {
  const rate = 48000
  const settings = { rate, mode: 'custom' } as const
  const peak = (freq: number, gain: number): Filter => ({ type: 'PK', freq, gain, q: 4 })
  const correction = response([peak(220, 4)], rate), preference = response([peak(4000, -6)], rate)
  const filters = [peak(800, 1), peak(1400, -2)]
  const manual = { filters, gain: response(filters, rate) }
  for (const customLimit of [1, 2]) {
    expect(exportPlan(correction, preference, manual, 'both', { ...settings, customLimit })).toBeNull()
  }
  const single = renderPlan(exportPlan(correction, preference, manual, 'preference', { ...settings, customLimit: 1 })!)
  const solo = reopen(single, 'preference')
  expect(solo.text.match(/^Filter \d+:/gm)).toHaveLength(1)
  expect(maxError(solo.curve, preference)).toBeLessThan(0.15)
  const capped = renderPlan(exportPlan(correction, preference, manual, 'both', { ...settings, customLimit: 3 })!)
  expect(reopen(capped, 'both').text.match(/^Filter \d+:/gm)).toHaveLength(3)
  expect(presetFor(capped, 'both')!.manual).toEqual(filters)
  const roomy = renderPlan(exportPlan(correction, preference, manual, 'both', { ...settings, customLimit: 64 })!)
  const { text, curve } = reopen(roomy, 'both')
  expect(text.match(/^Filter \d+:/gm)).toHaveLength(4)
  expect(maxError(curve, add(add(correction, preference), manual.gain))).toBeLessThan(0.15)
})

test('Precision can keep more than 20 manual filters and still fit correction and preference together', () => {
  const rate = 96000
  const filters = Array.from({ length: 21 }, (_, i): Filter => ({ type: 'PK', freq: 500 + i * 500, gain: -1, q: 3 }))
  const manual = { filters, gain: response(filters, rate) }
  const correction = response([{ type: 'HSC', freq: 16000, gain: 5, q: 0.7 }], rate)
  const preference = response([{ type: 'PK', freq: 500, gain: -2, q: 4 }], rate)
  const output = renderPlan(exportPlan(correction, preference, manual, 'both', { rate, mode: 'precision' })!)
  const { text, curve } = reopen(output, 'both')
  expect(text).toContain('# Correction + Preference\r\nFilter 1:')
  expect(presetFor(output, 'both')!.manual).toEqual(filters)
  expect(maxError(curve, add(add(correction, preference), manual.gain))).toBeLessThan(0.3)
})

test('manual-only APO keeps the exact shelf and covers resonant overshoot for boosts and cuts', () => {
  const rate = 48000, empty = { filters: [], gain: null }
  for (const gain of [9, -9]) {
    const shelf: Filter = { type: 'LSC', freq: 70, gain, q: 1.5 }
    const manual = { filters: [shelf], gain: response([shelf], rate) }
    const compiled = compile(empty, empty, rate, 'Bass', manual)
    const full = presetFor(compiled, 'both')!
    expect(full.text).toStartWith('# Unveil EQ - 48000 Hz\r\n# Bass\r\nPreamp: ')
    expect(full.text).toEndWith(`\r\n\r\n# Manual filters\r\nFilter 1: ON LSC Fc 70 Hz Gain ${gain} dB Q 1.5\r\n`)
    expect(full.text).not.toContain('# Correction')
    expect(full.text).not.toContain('# Preference')
    expect(reopen(compiled, 'manual').text).toBe(full.text)
    expect(full.headroom).toBeLessThan(-Math.max(0, gain))
    expect(Math.max(...manual.gain) + full.headroom).toBeLessThanOrEqual(0)
  }
})

test('manual sections preserve order, precision and the export rate above the fitted upper limit', () => {
  const rate = 44100
  const filters: Filter[] = [
    { type: 'HSC', freq: 19123.456, gain: -1.234, q: 1.2345 },
    { type: 'PK', freq: 350.125, gain: 2.345, q: 0.9876 },
  ]
  const correction = fitLayer({ target: flat(), upperHz: 16000, tolerance: 0.5, rate })
  const compiled = compile(correction, correction, rate, undefined, { filters, gain: response(filters, rate) })
  const { text, curve } = reopen(compiled, 'both')
  expect(text).toContain('Filter 1: ON HSC Fc 19123.456 Hz Gain -1.234 dB Q 1.2345\r\nFilter 2: ON PK Fc 350.125 Hz Gain 2.345 dB Q 0.9876')
  expect(at(curve, 20000)).toBeLessThan(-1)
})

test('full and single-layer exports number only selected filters and calculate their own preamp', () => {
  const rate = 48000
  function layer(gain: number) {
    const filters: Filter[] = [{ type: 'PK', freq: 1500, gain, q: 2 }]
    return { filters, gain: response(filters, rate) }
  }
  const empty = { filters: [], gain: null }
  const layers = { correction: layer(6), preference: layer(-2), manual: layer(3) }
  const headings = { correction: '# Correction', preference: '# Preference', manual: '# Manual filters' }
  const names = ['correction', 'preference', 'manual'] as const
  for (let mask = 0; mask < 8; mask++) {
    const compiled = compile(mask & 1 ? layers.correction : empty, mask & 2 ? layers.preference : empty,
      rate, undefined, mask & 4 ? layers.manual : empty)
    for (const scope of ['both', ...names] as const) {
      const active = names.filter((name, i) => (mask & (1 << i)) && (scope === 'both' || scope === name))
      const preset = presetFor(compiled, scope)
      if (!active.length) {
        expect(preset).toBeNull()
        continue
      }
      const { text, curve } = reopen(compiled, scope)
      const filters = active.flatMap(name => layers[name].filters)
      const peak = Math.max(0, filters.reduce((sum, f) => sum + f.gain, 0))
      expect(text.match(/^Preamp:/gm)).toHaveLength(1)
      expect(text).toContain(`Preamp: ${preset!.headroom.toFixed(2)} dB`)
      expect(preset!.headroom + peak).toBeLessThanOrEqual(0)
      expect(preset!.headroom + peak).toBeGreaterThan(-0.02)
      expect(maxError(curve, response(filters, rate))).toBeLessThan(1e-10)
      expect(text.match(/^# (?:Correction|Preference|Manual filters)/gm)).toEqual(active.map(name => headings[name]))
      expect(text.match(/^Filter \d+:/gm)).toEqual(active.map((_, i) => `Filter ${i + 1}:`))
      for (const name of names) expect(preset![name]).toEqual(active.includes(name) ? layers[name].filters : [])
    }
  }
})

test('repeated plot edits, bass shelf and undo stay in Preference across reloads and APO exports', () => {
  const fit = { rate: 96000, mode: 'editable' }
  const base = musicProfile('# Overtone - 96000 Hz\r\nPreamp: -3 dB\r\n\r\n# Correction\r\nFilter 1: ON PK Fc 17000 Hz Gain 3 dB Q 4\r\n\r\n# Preference\r\n').curve
  const marks = [{ lo: 4800, hi: 5600, db: -4, excluded: false, pass: 1 }]
  const guided = { direction: propose([], 0).direction, value: -0.3 }
  const region = { direction: focusDirection('mid', 1), value: 0.6, fineTune: true }
  const resumed = { direction: propose([guided, region], 0).direction, value: 0.35 }
  const range = { lowHz: 100, highHz: 300 }
  const graph = { direction: rangeDirection(100, 300, 0), range, value: 0.8, fineTune: true }
  const shelf = { direction: focusDirection('low', 0), value: 0.8, fineTune: true }
  const choices = [guided, region, resumed, graph, shelf, { ...graph, value: -0.25 }]
  const saved = JSON.stringify({ ...fresh(), base: Array.from(base), marks, choices, balanceEnd: 3, fit })
  const restored = load({ getItem: () => saved })
  function render(history: Choice[], sweep = restored.marks) {
    const corrected = correction(new Float64Array(restored.base), sweep)
    return renderPlan(exportPlan(corrected, preference(history), emptyLayer, 'both', restored.fit)!)
  }

  const before = render(choices.slice(0, 3))
  const after = render(restored.choices)
  const undo = render(restored.choices.slice(0, -1))
  const c = reopen(after, 'correction'), p = reopen(after, 'preference'), full = reopen(after, 'both')
  expect(c.text).not.toContain('# Preference')
  expect(p.text).not.toContain('# Correction')
  expect(c.text).toBe(reopen(before, 'correction').text)
  expect(c.text).toBe(reopen(undo, 'correction').text)
  expect(at(c.curve, 17000)).toBeGreaterThan(2.4)
  expect(at(c.curve, 5200)).toBeLessThan(-3)
  expect(maxError(c.curve, correction(base, marks))).toBeLessThan(0.5)
  expect(maxError(full.curve, add(c.curve, p.curve))).toBeLessThan(1e-10)

  const [first, second] = full.text.split('# Preference')
  expect(musicProfile(first).curve).toEqual(c.curve)
  expect(musicProfile(`${first.split('\r\n')[0]}\n${second}`).curve).toEqual(p.curve)

  const edited = reopen(undo, 'preference').curve
  const original = reopen(before, 'preference').curve
  const bass = (curve: Curve) => at(curve, 30) - at(curve, 2000)
  const body = (curve: Curve) => at(curve, 173) - at(curve, 2000)
  expect(bass(edited) - bass(original)).toBeGreaterThan(4)
  expect(body(edited) - body(original)).toBeGreaterThan(4)
  expect(body(edited) - body(p.curve)).toBeGreaterThan(0.8)
  expect(Math.abs(bass(edited) - bass(p.curve))).toBeLessThan(0.8)
  let heard = flat()
  for (const { direction, value } of choices) heard = audition(heard, direction, value)
  expect(maxError(p.curve, heard)).toBeLessThan(0.5)
  expect(reopen(render(restored.choices, []), 'preference').text).toBe(p.text)
})

for (const sweepMode of ['full', 'partial'] as const) test(`a blended ${sweepMode} sweep exports the EQ heard without changing preference`, () => {
  const session = {
    ...fresh(), sweepMode, marks: [{ lo: 4300, hi: 5250, db: 5, pass: 1, excluded: false }],
    choices: [{ direction: focusDirection('high', 0), value: 0.3 }],
  }
  const raw = preference(session.choices)
  const round = { indices: [0], guided: false, flip: sweepMode === 'full', restore: sweepMode === 'full' }
  const heard = reviewCurve(reviewPair(session, round, raw, null), 0.55)
  const saved = withReview(session, round, strengthAt(round, 0.55))
  const layers = reviewedLayers(load({ getItem: () => JSON.stringify(saved) }))
  const p = add(raw, layers.compensation)
  expect(p).toEqual(raw)
  const output = renderPlan(exportPlan(layers.correction, p, emptyLayer, 'both', { rate: session.fit.rate, mode: 'editable' })!)
  const cFile = reopen(output, 'correction'), pFile = reopen(output, 'preference')
  expect(maxError(cFile.curve, layers.correction)).toBeLessThan(0.45)
  expect(maxError(pFile.curve, p)).toBeLessThan(0.45)
  const full = reopen(output, 'both')
  expect(maxError(full.curve, add(cFile.curve, pFile.curve))).toBeLessThan(1e-10)
  expect(maxError(full.curve, heard)).toBeLessThan(0.9)
  const merged = renderPlan(exportPlan(layers.correction, p, emptyLayer, 'both', session.fit)!)
  expect(maxError(reopen(merged, 'both').curve, heard)).toBeLessThan(0.45)
})

test('Without Sweep leaves just the listening choices when starting from flat with estimated marks', () => {
  const session = fresh()
  session.choices = [{ direction: focusDirection('low', 1), value: 0.6 }]
  const preferred = preference(session.choices)
  expect(withoutSweepGain(reviewedLayers(session).correction, preferred, null, null)).toBeNull()
  session.marks = [{ lo: 1200, hi: 1500, db: 3, pass: 1, excluded: false }]
  expect(withoutSweepGain(reviewedLayers(session).correction, preferred, null, null)).toEqual(preferred)
})

test('Without Sweep retains starting EQ, review compensation, fine tuning and manual gain beyond the limit', () => {
  const session = fresh()
  session.upperHz = 9000
  session.base = focusDirection('high', 0)
  session.marks = [{ lo: 4300, hi: 5250, db: 5, pass: 1, excluded: false }]
  session.choices = [{ direction: focusDirection('high', 0), value: 0.3 },
    { direction: rangeDirection(100, 300, 0), value: -0.5, fineTune: true }]
  session.reviews = [{ indices: [0], strength: 0.35, after: 1, guided: false }]
  session.manual = [{ type: 'HSC', freq: 11000, gain: -4, q: 0.7, enabled: true }]
  const manual = response(session.manual, session.fit.rate)
  const baseline = limitEQ(new Float64Array(session.base), session.upperHz)
  const raw = preference(session.choices)
  const { correction, compensation } = reviewedLayers(session)
  expect(compensation).not.toEqual(flat())
  const preferred = limitEQ(add(raw, compensation), session.upperHz)
  const expected = add(add(baseline, preferred), manual)
  const result = withoutSweepGain(limitEQ(correction, session.upperHz), preferred, baseline, manual)
  expect(result).toEqual(expected)
  expect(at(result!, 16000)).toBeCloseTo(at(manual, 16000), 10)

  session.reviews[0].strength = 0
  const off = reviewedLayers(session)
  expect(withoutSweepGain(limitEQ(off.correction, session.upperHz), limitEQ(add(raw, off.compensation), session.upperHz),
    baseline, manual)).toBeNull()
})

test('Without Sweep restores a bridged starting EQ only when the exclusion survives the upper limit', () => {
  const session = fresh()
  const base = response([{ type: 'PK', freq: 12000, gain: 5, q: 4 }], session.fit.rate)
  session.base = [...base]
  session.marks = [{ lo: 11000, hi: 13000, db: 0, pass: 1, excluded: true }]
  const { correction } = reviewedLayers(session)
  const preferred = preference([{ direction: focusDirection('low', 0), value: 0.5 }])
  expect(withoutSweepGain(correction, preferred, base, null)).toEqual(add(base, preferred))
  expect(withoutSweepGain(limitEQ(correction, 9000), limitEQ(preferred, 9000), limitEQ(base, 9000), null)).toBeNull()
})

test('comparison ignores a shared volume offset but not a change in ear balance', () => {
  const left = flat().fill(3), right = flat().fill(2)
  expect(sameShape(left, null)).toBe(true)
  expect(sameShape(left, flat(), right, flat().fill(-1))).toBe(true)
  expect(sameShape(left, flat(), right)).toBe(false)
})

test('reusing a correction recalculates headroom for the current preference', () => {
  const rate = 48000
  function peak(gain: number) {
    const target = response([{ type: 'PK', freq: 2300, q: 4, gain }], rate)
    return fitLayer({ target, rate, tolerance: 0.15 })
  }
  const correction = peak(4)
  const boosted = compile(correction, peak(3), rate)
  const reduced = compile(correction, peak(-3), rate)
  expect(boosted.both.headroom).toBeCloseTo(-7, 1)
  expect(reduced.both.headroom).toBeCloseTo(-1, 1)
  expect(reopen(boosted, 'correction').text).toBe(reopen(reduced, 'correction').text)
})

test('an empty export layer cannot silently fall back to the other layer', () => {
  const settings = { rate: 44100, tolerance: 0.25 }
  const curve = preference([{ direction: focusDirection('low', 0), value: 0.7 }])
  const active = fitLayer({ target: curve, ...settings })
  const empty = fitLayer({ target: flat(), ...settings })
  for (const scope of ['correction', 'preference'] as const) {
    const other = scope === 'correction' ? 'preference' : 'correction'
    const result = scope === 'correction' ? compile(active, empty, settings.rate) : compile(empty, active, settings.rate)
    expect(presetFor(result, other)).toBeNull()
    expect(reopen(result, scope).text).toBe(reopen(result, 'both').text)
  }
})
