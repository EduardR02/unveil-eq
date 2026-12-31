import { expect, test } from 'bun:test'
import { add, flat, type Curve, type Filter } from '../src/grid'
import { createManualLayer, type ManualFilter } from '../src/manual'
import { emptyLayer, exportPlan, fitLayer, format, presetFor, response, scopes, type ExportFit, type Scope } from '../src/peq'
import { correction, idCurve } from '../src/session'

// Equalizer APO 1.4.2, BiQuadFilterFactory.cpp: getFreq, with the expressions and replacements around it.
function getFreq(freqString: string) {
  const s = freqString.replaceAll('\u00A0', '')
  const matched = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(s)
  if (!matched) return -1
  let result = Number(matched[0])
  if (s.length >= 5 && !/[eE]/.test(s)) {
    // Interpret as thousands separator because of Room EQ Wizard
    if (s[s.length - 4] === '.') result *= 1000
  }
  return result
}

function readAPO(text: string) {
  const filters: { type: string; written: number; freq: number; gain: number; q: number }[] = []
  for (const line of text.split('\r\n')) {
    if (!line.startsWith('Filter')) continue
    const parameters = line.slice(line.indexOf(':') + 1).replaceAll(',', '.')
    const type = /^\s*ON\s+([A-Za-z]+)/.exec(parameters)![1]
    const freq = /\s+Fc\s*([-+0-9.eE\u00A0]+)\s*H\s*z/.exec(parameters)![1]
    const gain = /\s+Gain\s*([-+0-9.eE]+)\s*dB/.exec(parameters)![1]
    const q = /\s+Q\s*([-+0-9.eE]+)/.exec(parameters)![1]
    filters.push({ type, written: Number(freq), freq: getFreq(freq), gain: Number(gain), q: Number(q) })
  }
  return filters
}

// The poles of an RBJ section, as APO computes it.
function stable({ type, freq, gain, q }: Pick<ReturnType<typeof readAPO>[number], 'type' | 'freq' | 'gain' | 'q'>, rate: number) {
  const a = 10 ** (gain / 40), w = 2 * Math.PI * freq / rate
  const alpha = Math.sin(w) / (2 * q), cos = Math.cos(w), beta = 2 * Math.sqrt(a) * alpha
  const side = type === 'LSC' ? 1 : -1
  const [a0, a1, a2] = type === 'PK' ? [1 + alpha / a, -2 * cos, 1 - alpha / a]
    : [a + 1 + side * (a - 1) * cos + beta, -2 * side * (a - 1 + side * (a + 1) * cos), a + 1 + side * (a - 1) * cos - beta]
  return Math.abs(a2 / a0) < 1 && Math.abs(a1 / a0) < 1 + a2 / a0
}

function check(text: string, expected: Filter[], rate: number) {
  const read = readAPO(text)
  expect(read.map(({ type, freq, gain, q }) => ({ type, freq, gain, q }))).toEqual(
    expected.map(({ type, freq, gain, q }) => ({ type, freq, gain, q })))
  for (const filter of read) {
    expect(filter.freq).toBe(filter.written)
    expect(filter.freq).toBeLessThan(rate / 2)
    expect(stable(filter, rate)).toBe(true)
  }
  return read.length
}

function random(seed: number) {
  return (lo: number, hi: number) => {
    seed = Math.imul(seed, 48271) % 0x7fffffff
    if (seed < 0) seed += 0x7fffffff
    return lo + (hi - lo) * seed / 0x7fffffff
  }
}
const modes: ExportFit['mode'][] = ['precision', 'balanced', 'compact', 'superCompact', 'custom', 'editable', 'split']

test('the reader copies what APO does with three decimals', () => {
  expect(getFreq('105.734')).toBe(105734)
  expect(getFreq('1.000')).toBe(1000)
  expect(getFreq('105.73')).toBe(105.73)
  expect(getFreq('21.5')).toBe(21.5)
  expect(getFreq('16000')).toBe(16000)
  expect(getFreq('6\u00A0300')).toBe(6300)
  const filter = { type: 'PK', gain: 4, q: 1 }
  expect(stable({ ...filter, freq: 105.73 }, 48000)).toBe(true)
  expect(stable({ ...filter, freq: getFreq('30.123') }, 48000)).toBe(false)
})

test('APO reads every frequency in every export as written, and every filter is stable', () => {
  let filters = 0
  for (let seed = 1; seed <= 4; seed++) {
    const pick = random(seed * 7919), log = (lo: number, hi: number) => lo * 2 ** pick(0, Math.log2(hi / lo))
    const rate = [44100, 48000, 96000, 192000][seed % 4]
    const curve = (count: number, size: number) => response(Array.from({ length: count }, (): Filter =>
      ({ type: (['PK', 'PK', 'LSC', 'HSC'] as const)[Math.floor(pick(0, 4))], freq: log(20, 16000), gain: pick(-size, size), q: pick(0.4, 3) })), rate)
    const marks = Array.from({ length: 5 }, () => {
      const lo = log(100, 12000)
      return { lo, hi: lo * 2 ** pick(0.05, 0.6), db: pick(-8, 4), excluded: false, pass: 1 }
    })
    const manual = createManualLayer(rate)(Array.from({ length: 6 }, (): ManualFilter =>
      ({ type: (['PK', 'LSC', 'HSC'] as const)[Math.floor(pick(0, 3))], freq: +log(20, 20000).toFixed(3), gain: +pick(-9, 9).toFixed(3), q: +pick(0.3, 6).toFixed(4), enabled: true })))
    const base = curve(4, 4), preference = curve(3, 5), stereo: Curve | undefined = seed % 3 ? undefined : curve(2, 2)
    for (const imported of [undefined, { base, stereo }]) {
      const corrected = add(correction(idCurve, marks), imported ? base : flat())
      for (const mode of modes) {
        const scope = (Object.keys(scopes) as Scope[])[(seed + modes.indexOf(mode)) % 4]
        for (const part of new Set<Scope>(seed > 2 ? ['both', scope] : ['both'])) {
          const plan = exportPlan(corrected, preference, manual, part, { rate, mode, customLimit: 9 }, seed % 2 ? 15000 : undefined, imported)!
          const compiled = plan.finish(plan.first ? fitLayer(plan.first) : emptyLayer, plan.second ? fitLayer(plan.second) : emptyLayer)!
          const preset = presetFor(compiled, part)
          if (!preset) continue
          filters += check(preset.text, preset.combined.concat(preset.correction, preset.preference, preset.manual), rate)
        }
      }
    }
  }
  expect(filters).toBeGreaterThan(800)
}, 15_000)

test('the text built straight from filters is read back the same way', () => {
  const pick = random(5), filters = Array.from({ length: 200 }, (): Filter =>
    ({ type: 'PK', freq: 20 * 2 ** pick(0, 9.9), gain: pick(-9, 9), q: pick(0.3, 9) }))
  const rounded = filters.map(({ type, freq, gain, q }) => ({ type, freq: +freq.toFixed(2), gain: +gain.toFixed(3), q: +q.toFixed(4) }))
  expect(check(format(filters, [], 48000), rounded, 48000)).toBe(200)
})
