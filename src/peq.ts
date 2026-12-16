import { N, add, flat, hz } from './grid'
import type { Curve, Filter } from './grid'
import { fitBands } from './peq-fit'
import { Band, warp } from './biquad'

export function response(filters: Filter[], rate: number): Curve {
  const out = flat()
  if (!filters.length) return out
  const bands = filters.map(f => new Band(f, rate))
  for (let i = 0; i < N; i++) {
    const x = warp(hz(i), rate)
    for (const band of bands) out[i] += band.db(x)
  }
  return out
}

// Split at *every individual extremum*. Within each interval each section
// is monotone, so the sum of endpoint maxima bounds even an off-grid peak
// made by overlapping sections. Refine only where that bound matters.
export function preamp(filters: Filter[], rate: number): number {
  if (!filters.length) return 0
  const bands = filters.map(f => new Band(f, rate))
  const edges = [0, 1]
  for (const band of bands) band.turningPoints(edges)
  edges.sort((a, b) => a - b)
  let peak = 0, ceiling = 0
  function visit(lo: number, hi: number) {
    const mid = (lo + hi) / 2
    let left = 0, right = 0, bound = 0
    for (const band of bands) {
      const a = band.db(lo / (1 - lo)), b = band.db(hi / (1 - hi))
      left += a
      right += b
      bound += Math.max(a, b)
    }
    peak = Math.max(peak, left, right)
    if (bound <= peak + 0.002 || mid === lo || mid === hi) {
      ceiling = Math.max(ceiling, bound)
      return
    }
    visit(lo, mid)
    visit(mid, hi)
  }
  for (let i = 1; i < edges.length; i++) visit(edges[i - 1], edges[i])
  return ceiling > 0 ? -Math.ceil(100 * ceiling) / 100 : 0
}

function quantize(f: Filter): Filter {
  return { type: f.type, freq: +f.freq.toFixed(3), gain: +f.gain.toFixed(3), q: +f.q.toFixed(4) }
}

export function fit(curve: Curve, rate: number, tolerance: number, upperHz?: number): Filter[] {
  return fitBands(curve, rate, tolerance, upperHz).map(quantize).sort((a, b) => a.freq - b.freq)
}

// Both the response and headroom use the rounded coefficients that APO reads.
function file(correction: Filter[], preference: Filter[], rate: number, title?: string) {
  const filters = !correction.length ? preference : !preference.length ? correction : correction.concat(preference)
  const headroom = preamp(filters, rate)
  const cleanTitle = title?.replace(/[\r\n]+/g, ' ').trim()
  const lines = [`# Unveil EQ - ${rate} Hz`, ...(cleanTitle ? [`# ${cleanTitle}`] : []), `Preamp: ${headroom.toFixed(2)} dB`]
  for (let i = 0; i < filters.length; i++) {
    if (i === 0 && correction.length) lines.push('', '# Correction')
    if (i === correction.length) lines.push('', '# Preference')
    const f = filters[i]
    lines.push(`Filter ${i + 1}: ON ${f.type} Fc ${f.freq} Hz Gain ${f.gain} dB Q ${f.q}`)
  }
  return { text: lines.join('\r\n') + '\r\n', headroom }
}

export function format(correction: Filter[], preference: Filter[], rate: number, title?: string): string {
  return file(correction.map(quantize), preference.map(quantize), rate, title).text
}

export const scopes = { both: 'Full preset', correction: 'Correction only', preference: 'Preference only' }
export type Scope = keyof typeof scopes
export type FitRequest = { target: Curve; tolerance: number; rate: number; upperHz?: number }
export type Layer = { filters: Filter[]; gain: Curve | null }
export type Compiled = {
  rate: number; title?: string; correction: Layer; preference: Layer
  both: { gain: Curve | null; text: string; headroom: number }
}

// Fit each target in isolation. Never fit a preference to a correction's residual.
export function fitLayer({ target, rate, tolerance, upperHz }: FitRequest): Layer {
  const filters = fit(target, rate, tolerance, upperHz)
  return { filters, gain: filters.length ? response(filters, rate) : null }
}

export function compile(correction: Layer, preference: Layer, rate: number, title?: string): Compiled {
  const gain = correction.gain && preference.gain ? add(correction.gain, preference.gain) : correction.gain ?? preference.gain
  // The peak of the combined filters need not be at either layer's own peak.
  return { rate, title, correction, preference, both: { gain, ...file(correction.filters, preference.filters, rate, title) } }
}

export function presetFor(compiled: Compiled, scope: Scope) {
  const gain = compiled[scope].gain
  if (!gain) return null
  const correction = scope === 'preference' ? [] : compiled.correction.filters
  const preference = scope === 'correction' ? [] : compiled.preference.filters
  const { text, headroom } = scope === 'both' || !compiled.preference.gain || !compiled.correction.gain
    ? compiled.both : file(correction, preference, compiled.rate, compiled.title)
  return { correction, preference, gain, text, headroom }
}
