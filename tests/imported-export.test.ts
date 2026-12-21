import { expect, test } from 'bun:test'
import { add, at, flat, type Curve, type Filter } from '../src/grid'
import { musicProfile } from '../src/musicProfile'
import { emptyLayer, exportPlan, fitLayer, presetFor, response, type ExportPlan, type Scope } from '../src/peq'
import { limitEQ } from '../src/upperEQ'

const rate = 44100
const manualFilters: Filter[] = [{ type: 'HSC', freq: 16900, gain: 2, q: 1.25 }]
const manual = { filters: manualFilters, gain: response(manualFilters, rate) }

function render(plan: ExportPlan, scope: Scope = 'both') {
  const first = plan.first ? fitLayer(plan.first) : emptyLayer
  const second = plan.second ? fitLayer(plan.second) : emptyLayer
  const compiled = plan.finish(first, second)!
  return presetFor(compiled, scope)!
}

function error(a: Curve, b: Curve) {
  return Math.max(...a.map((v, i) => Math.abs(v - b[i])))
}

test('mono imports fit together by default, including the original treble above the limit', () => {
  const base = response([{ type: 'HSC', freq: 15000, gain: 4, q: 0.7 }], rate)
  const preference = limitEQ(response([{ type: 'PK', freq: 300, gain: -3, q: 1 }], rate), 12000)
  const plan = exportPlan(base, preference, manual, 'both', { rate, mode: 'custom', customLimit: 3 }, 12000, { base })!
  const preset = render(plan)
  expect(preset.text).not.toContain('GraphicEQ:')
  expect(preset.text.match(/^Filter \d+:/gm)).toHaveLength(3)
  const { curve } = musicProfile(preset.text)
  expect(error(curve, add(add(base, preference), manual.gain))).toBeLessThan(0.15)
  expect(error(curve, preset.gain)).toBeLessThan(1e-10)
})

test('separate starting EQ can be removed without also losing the sweep, preference or manual filters', () => {
  const base = musicProfile('GraphicEQ: 20 -4; 560 2; 16500 5; 20000 1').curve
  const sweep = limitEQ(response([{ type: 'PK', freq: 500, gain: -2, q: 2 }], rate), 14000)
  const preference = limitEQ(response([{ type: 'LSC', freq: 90, gain: 4, q: 0.7 }], rate), 14000)
  const plan = exportPlan(add(base, sweep), preference, manual, 'both', { rate, mode: 'split' }, 14000, { base })!
  const { text, gain, headroom } = render(plan)
  const start = /# Starting EQ[\s\S]*?# End starting EQ/
  const changes = /# Added adjustments[\s\S]*?# End added adjustments/
  const original = musicProfile(text.replace(changes, '')).curve
  const added = musicProfile(text.replace(start, '')).curve
  const full = musicProfile(text).curve
  expect(error(original, base)).toBeLessThan(0.005)
  expect(error(added, add(add(sweep, preference), manual.gain))).toBeLessThan(0.15)
  expect(error(full, add(original, added))).toBeLessThan(1e-10)
  expect(error(full, gain)).toBeLessThan(0.005)
  expect(text.match(/^Preamp:/gm)).toHaveLength(1)
  expect(Math.max(...original, ...added, ...full) + headroom).toBeLessThanOrEqual(0)
  for (const [, line] of text.matchAll(/^GraphicEQ:\s*(.+)$/gm)) {
    for (const pair of line.split(';')) {
      const [freq, db] = pair.trim().split(' ')
      expect(freq).toMatch(/^\d+(?:\.\d{1,2})?$/)
      expect(db).toMatch(/^-?\d+(?:\.\d{1,3})?$/)
      expect(db).not.toBe('-0')
    }
  }
})

for (const mode of ['split', 'editable', 'custom'] as const) test(`${mode} keeps the imported stereo shape and preamp difference with shared adjustments`, () => {
  const input = musicProfile('Channel: L\nPreamp: -1 dB\nGraphicEQ: 20 2; 2000 -1; 20480 1\nChannel: R\nPreamp: -4 dB\nGraphicEQ: 20 -2; 2000 1; 20480 -1')
  const stereo = input.curve.map((v, i) => (v - input.right![i]) / 2)
  const base = response([{ type: 'PK', freq: 1800, gain: 2, q: 1.3 }], rate)
  const preference = response([{ type: 'PK', freq: 140, gain: -2, q: 2 }], rate)
  const fit = { rate, mode, customLimit: 3 }
  const plan = exportPlan(base, preference, manual, 'both', fit, undefined, { base, stereo })!
  const preset = render(plan)
  const { curve, right } = musicProfile(preset.text)
  expect(preset.text).toMatch(/Channel: L\s+GraphicEQ: .*\s+Channel: R\s+GraphicEQ: .*\s+Channel: all/)
  expect(error(curve, add(preset.gain, stereo))).toBeLessThan(0.005)
  expect(error(right!, preset.gain.map((v, i) => v - stereo[i]))).toBeLessThan(0.005)
  expect(error(preset.gain, add(add(base, preference), manual.gain))).toBeLessThan(0.3)
  expect(Math.max(...curve, ...right!) + preset.headroom).toBeLessThanOrEqual(0)
  if (mode === 'custom') expect(preset.text.match(/^Filter \d+:/gm)).toHaveLength(3)
  if (mode === 'split') {
    const original = musicProfile(preset.text.split('# Added adjustments')[0])
    expect(error(original.curve, add(base, stereo))).toBeLessThan(0.005)
    expect(error(original.right!, base.map((v, i) => v - stereo[i]))).toBeLessThan(0.005)
  }
})

test('split mode collapses an untouched ear to its endpoints', () => {
  const rightOnly = response([{ type: 'PK', freq: 1000, gain: 4, q: 2 }], rate)
  const base = rightOnly.map(v => v / 2)
  const stereo = rightOnly.map(v => -v / 2)
  const plan = exportPlan(base, flat(), emptyLayer, 'both', { rate, mode: 'split' }, undefined, { base, stereo })!
  const preset = render(plan)
  expect(preset.text).toContain('Channel: L\r\nGraphicEQ: 20 0; 20480 0\r\nChannel: R\r\n')
  const parsed = musicProfile(preset.text)
  expect(error(parsed.curve, flat())).toBe(0)
  expect(error(parsed.right!, rightOnly)).toBeLessThan(0.005)
})

test('pure channel balance needs no parametric slots and belongs only to full and correction exports', () => {
  const base = flat(), stereo = flat().fill(-3)
  const fit = { rate, mode: 'custom' as const, customLimit: 1 }
  const preference = response([{ type: 'PK', freq: 500, gain: 4, q: 1 }], rate)
  const plan = (scope: Scope) => exportPlan(base, preference, manual, scope, fit, undefined, { base, stereo })
  expect(plan('both')).toBeNull()
  const correction = render(plan('correction')!, 'correction')
  const { curve, right } = musicProfile(correction.text)
  expect(at(curve, 1000)).toBe(-3)
  expect(at(right!, 1000)).toBe(3)
  expect(correction.headroom).toBe(-3)
  const full = render(exportPlan(base, flat(), manual, 'both', fit, undefined, { base, stereo })!)
  expect(error(musicProfile(full.text).right!, manual.gain.map(v => v + 3))).toBeLessThan(1e-8)
  for (const scope of ['manual', 'preference'] as const) {
    const preset = render(plan(scope)!, scope)
    expect(musicProfile(preset.text).right).toBeUndefined()
    expect(preset.text).not.toContain('GraphicEQ:')
  }
})
