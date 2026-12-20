import { N, add, flat, hz } from './grid'
import type { Curve, Filter } from './grid'
import { fitBands } from './peq-fit'
 import { Band, quantize, warp } from './biquad'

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

function byFrequency(a: Filter, b: Filter) { return a.freq - b.freq }

export function fit(curve: Curve, rate: number, tolerance: number, upperHz?: number, maxFilters?: number,
  prefixes?: Filter[][]): Filter[] {
  return fitBands(curve, rate, tolerance, upperHz, maxFilters, prefixes && ((budget, best) => {
    // A failed insertion can retry this length without overlap. Only
    // the first visit matches a cold fit that never tried the next slot.
    if (budget <= maxCustomFilters) prefixes[budget] ??= best
  })).sort(byFrequency)
}

// Both the response and headroom use the coefficients that APO reads.
function file(first: Filter[], preference: Filter[], manual: Filter[], rate: number, title?: string, firstLabel = 'Correction') {
  const manualStart = first.length + preference.length
  const count = manualStart + manual.length
  const filters = count === first.length ? first : count === preference.length ? preference
    : count === manual.length ? manual : first.concat(preference, manual)
  const headroom = preamp(filters, rate)
  const cleanTitle = title?.replace(/[\r\n]+/g, ' ').trim()
  const lines = [`# Unveil EQ - ${rate} Hz`, ...(cleanTitle ? [`# ${cleanTitle}`] : []), `Preamp: ${headroom.toFixed(2)} dB`]
  for (let i = 0; i < filters.length; i++) {
    if (i === 0 && first.length) lines.push('', `# ${firstLabel}`)
    if (i === first.length && preference.length) lines.push('', '# Preference')
    if (i === manualStart) lines.push('', '# Manual filters')
    const f = filters[i]
    lines.push(`Filter ${i + 1}: ON ${f.type} Fc ${f.freq} Hz Gain ${f.gain} dB Q ${f.q}`)
  }
  return { text: lines.join('\r\n') + '\r\n', headroom }
}

export function format(correction: Filter[], preference: Filter[], rate: number, title?: string, manual: Filter[] = []): string {
  return file(correction.map(quantize), preference.map(quantize), manual.map(quantize), rate, title).text
}

export const scopes = { both: 'Full preset', correction: 'Correction only', preference: 'Preference only', manual: 'Manual only' }
export type Scope = keyof typeof scopes
export type FitRequest = { target: Curve; tolerance: number; rate: number; upperHz?: number; maxFilters?: number }
export type Layer = { filters: Filter[]; gain: Curve | null }
export const emptyLayer: Layer = { filters: [], gain: null }
export type Compiled = {
  rate: number; title?: string; correction: Layer; preference: Layer; manual: Layer; combined?: Filter[]
  both: { gain: Curve | null; text: string; headroom: number }
}

function layerFor(filters: Filter[], rate: number): Layer {
  return { filters, gain: filters.length ? response(filters, rate) : null }
}

export function fitLayer({ target, rate, tolerance, upperHz, maxFilters }: FitRequest, prefixes?: Filter[][]): Layer {
  return layerFor(fit(target, rate, tolerance, upperHz, maxFilters, prefixes), rate)
}

export type FitResult = Layer & { prefixes?: Filter[][] }
export type FitLookup = (request: FitRequest) => Layer | undefined

export function rememberFit(source: FitRequest, { prefixes, ...layer }: FitResult): FitLookup {
  const limit = source.maxFilters ?? Infinity
  const layers = new Map<Filter[], Layer>()
  return ({ target, rate, tolerance, upperHz, maxFilters = Infinity }) => {
    // Older cached workers return just the requested layer.
    if (maxFilters !== limit && (!prefixes || maxFilters > limit || maxFilters > maxCustomFilters)) return
    if (rate !== source.rate || tolerance !== source.tolerance || upperHz !== source.upperHz) return
    // Undo and merged exports can recreate identical immutable curves.
    if (target !== source.target && (target.length !== source.target.length ||
      !target.every((v, i) => v === source.target[i]))) return

    // A fit stopping early already covers every remaining budget. Only
    // evaluate a smaller bank's sorted APO response when it's requested.
    const filters = prefixes?.[maxFilters]
    if (!filters || filters === layer.filters) return layer
    let cached = layers.get(filters)
    if (!cached) {
      cached = layerFor(filters.sort(byFrequency), rate)
      layers.set(filters, cached)
    }
    return cached
  }
}

export function combinedGain(a: Curve | null, b: Curve | null, c: Curve | null) {
  if (a && b && c) return a.map((gain, i) => gain + b[i] + c[i])
  if (a && b) return add(a, b)
  if (a && c) return add(a, c)
  if (b && c) return add(b, c)
  return a ?? b ?? c
}

// Loudness matching removes a constant offset shared by both ears.
export function sameShape(a: Curve, b: Curve | null, rightA?: Curve, rightB?: Curve) {
  if (a === b && rightA === rightB) return true
  const offset = a[0] - (b?.[0] ?? 0)
  for (let i = 0; i < a.length; i++) {
    const db = b?.[i] ?? 0
    if (Math.abs(a[i] - db - offset) >= 1e-6) return false
    if ((rightA || rightB) && Math.abs((rightA?.[i] ?? a[i]) - (rightB?.[i] ?? db) - offset) >= 1e-6) return false
  }
  return true
}

// Replace only the heard correction. Saved review compensation stays in preference.
export function withoutSweepGain(correction: Curve, preference: Curve, baseline: Curve | null, manual: Curve | null): Curve | null {
  return sameShape(correction, baseline) ? null : combinedGain(baseline, preference, manual)
}

export function compile(correction: Layer, preference: Layer, rate: number, title?: string, manual: Layer = emptyLayer): Compiled {
  const gain = combinedGain(correction.gain, preference.gain, manual.gain)
  // The combined peak need not be at any layer's own peak.
  const both = { gain, ...file(correction.filters, preference.filters, manual.filters, rate, title) }
  return { rate, title, correction, preference, manual, both }
}

export const exportModes = {
  precision: { label: 'Precision', limit: Infinity },
  balanced: { label: 'Balanced', limit: 20 },
  compact: { label: 'Compact', limit: 15 },
  superCompact: { label: 'Super Compact', limit: 10 },
  custom: { label: 'Custom', limit: undefined },
  editable: { label: 'Separate layers', limit: undefined },
}
export type ExportFit = { rate: number; mode: keyof typeof exportModes; customLimit?: number }
export const maxCustomFilters = 64
export function validFilterLimit(limit?: number): limit is number {
  return limit !== undefined && Number.isInteger(limit) && limit >= 1 && limit <= maxCustomFilters
}
export function filterLimit({ mode, customLimit }: ExportFit) {
  return mode === 'custom' ? customLimit ?? exportModes.balanced.limit : exportModes[mode].limit
}
export type ExportPlan = {
  first: FitRequest | null
  second: FitRequest | null
  finish: (first: Layer, second: Layer, title?: string) => Compiled | null
}
export const combinedLabel = 'Correction + Preference'

// Reserve manual filters first. Only separate layers need two independent fits.
export function exportPlan(correction: Curve, preference: Curve, manual: Layer, scope: Scope,
  fit: ExportFit, upperHz?: number): ExportPlan | null {
  const { rate, mode } = fit
  const exact = scope === 'both' || scope === 'manual' ? manual : emptyLayer
  const limit = filterLimit(fit)
  const maxFilters = limit === undefined ? undefined : limit - exact.filters.length
  if (maxFilters !== undefined && maxFilters < 0) return null
  const correct = (scope === 'both' || scope === 'correction') && correction.some(Boolean)
  const prefer = (scope === 'both' || scope === 'preference') && preference.some(Boolean)
  const merged = correct && prefer && mode !== 'editable'
  const target = merged ? add(correction, preference) : correction
  const request = (target: Curve): FitRequest => ({ target, rate, tolerance: 0.15, upperHz, maxFilters })
  const first = correct && (!merged || target.some(Boolean)) ? request(target) : null
  const second = prefer && !merged ? request(preference) : null
  if (maxFilters === 0 && (first || second)) return null

  function finish(first: Layer, second: Layer, title?: string): Compiled | null {
    if (maxFilters !== undefined && first.filters.length + second.filters.length > maxFilters) return null
    if (!merged) return compile(first, second, rate, title, exact)
    const gain = combinedGain(first.gain, null, exact.gain)
    const both = { gain, ...file(first.filters, [], exact.filters, rate, title, combinedLabel) }
    return { rate, title, correction: emptyLayer, preference: emptyLayer, combined: first.filters, manual: exact, both }
  }
  return { first, second, finish }
}

export function presetFor(compiled: Compiled, scope: Scope) {
  const gain = compiled[scope].gain
  if (!gain) return null
  const combined = scope === 'both' && compiled.combined ? compiled.combined : []
  const correction = scope === 'both' || scope === 'correction' ? compiled.correction.filters : []
  const preference = scope === 'both' || scope === 'preference' ? compiled.preference.filters : []
  const manual = scope === 'both' || scope === 'manual' ? compiled.manual.filters : []
  // A single active layer shares its gain curve and file with the full preset.
  const { text, headroom } = gain === compiled.both.gain
    ? compiled.both : file(correction, preference, manual, compiled.rate, compiled.title)
  return { combined, correction, preference, manual, gain, text, headroom }
}
