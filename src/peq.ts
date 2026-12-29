import { N, add, flat, hz } from './grid'
import type { Curve, Filter } from './grid'
import { fitBands, type FitCheckpoint, type FitProgress } from './peq-fit'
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
  prefixes?: Filter[][], progress?: FitProgress): Filter[] {
  return fitBands(curve, rate, tolerance, upperHz, maxFilters, prefixes && ((budget, best) => {
    // A failed insertion can retry this length without overlap. Only
    // the first visit matches a cold fit that never tried the next slot.
    if (budget <= maxCustomFilters) prefixes[budget] ??= best
  }), progress).sort(byFrequency)
}

// Combined presets fit the mean and carry only the locked channel difference.
// A separate starting EQ keeps the whole import out of the parametric fit.
type Graphic = { base?: Curve; stereo?: Curve }

function graphicEQ({ base, stereo }: Graphic) {
  let peak = 0
  function line(sign: number) {
    const value = (i: number) => (base?.[i] ?? 0) + sign * (stereo?.[i] ?? 0)
    const points: string[] = []
    for (let i = 0; i < N; i++) {
      const gain = value(i)
      // Interior points on a straight segment add nothing to log-Hz interpolation.
      if (i && i < N - 1 && Math.abs(value(i - 1) + value(i + 1) - 2 * gain) < 1e-13) continue
      const freq = +hz(i).toFixed(2)
      const db = +gain.toFixed(3) || 0
      peak = Math.max(peak, db)
      points.push(`${freq} ${db}`)
    }
    return `GraphicEQ: ${points.join('; ')}`
  }
  const lines = stereo ? ['Channel: L', line(1), 'Channel: R', line(-1), 'Channel: all'] : [line(0)]
  return { lines, peak }
}

// Both the response and headroom use the coefficients that APO reads.
function file(first: Filter[], preference: Filter[], manual: Filter[], rate: number, title?: string,
  firstLabel = 'Correction', graphic?: Graphic) {
  const manualStart = first.length + preference.length
  const count = manualStart + manual.length
  const filters = count === first.length ? first : count === preference.length ? preference
    : count === manual.length ? manual : first.concat(preference, manual)
  const fixed = graphic && graphicEQ(graphic)
  // Reserve the two peaks independently: even removing either section is safe.
  const headroom = preamp(filters, rate) - (fixed ? Math.ceil(fixed.peak * 100) / 100 : 0)
  const cleanTitle = title?.replace(/[\r\n]+/g, ' ').trim()
  const lines = [`# Unveil EQ - ${rate} Hz`, ...(cleanTitle ? [`# ${cleanTitle}`] : []), `Preamp: ${headroom.toFixed(2)} dB`]
  if (fixed) {
    if (graphic?.base) {
      lines.push('# Keep the preamp if you remove either section.', '', '# Starting EQ', ...fixed.lines,
        '# End starting EQ', '', '# Added adjustments')
      if (!count) lines.push('# None')
    } else lines.push('', '# Left/right difference', ...fixed.lines)
  }
  for (let i = 0; i < filters.length; i++) {
    if (i === 0 && first.length && !graphic?.base) lines.push('', `# ${firstLabel}`)
    if (i === first.length && preference.length) lines.push('', '# Preference')
    if (i === manualStart) lines.push('', '# Manual filters')
    const f = filters[i]
    lines.push(`Filter ${i + 1}: ON ${f.type} Fc ${f.freq} Hz Gain ${f.gain} dB Q ${f.q}`)
  }
  if (graphic?.base) lines.push('# End added adjustments')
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
  rate: number; title?: string; correction: Layer; preference: Layer; manual: Layer; combined?: Filter[]; graphic?: Graphic
  both: { gain: Curve | null; text: string; headroom: number }
}

function layerFor(filters: Filter[], rate: number): Layer {
  return { filters, gain: filters.length ? response(filters, rate) : null }
}

export function fitLayer({ target, rate, tolerance, upperHz, maxFilters }: FitRequest, prefixes?: Filter[][]): Layer {
  return layerFor(fit(target, rate, tolerance, upperHz, maxFilters, prefixes), rate)
}

export type FitJob = FitRequest & { resume?: FitCheckpoint }
// null means the search stopped independently of the budget. Older workers
// omit next (and sometimes prefixes), so don't assume they converged.
export type FitResult = Layer & { prefixes?: Filter[][]; next?: FitCheckpoint | null }

export function runFit({ target, rate, tolerance, upperHz, maxFilters, resume }: FitJob): FitResult {
  const prefixes: Filter[][] = []
  const progress: FitProgress = { resume }
  const filters = fit(target, rate, tolerance, upperHz, maxFilters, prefixes, progress)
  return { ...layerFor(filters, rate), prefixes, next: progress.next ?? null }
}

function sameFit(source: FitRequest, { target, rate, tolerance, upperHz }: FitRequest) {
  // Undo and merged exports can recreate identical immutable curves.
  return rate === source.rate && tolerance === source.tolerance && upperHz === source.upperHz &&
    (target === source.target || (target.length === source.target.length && target.every((v, i) => v === source.target[i])))
}

export type FitLookup = ((request: FitRequest) => Layer | undefined) & {
  source: FitRequest; next?: FitCheckpoint | null; prefixes?: Filter[][]
  layers: WeakMap<Filter[], Layer>
}

export function rememberFit(source: FitRequest, { filters, gain, prefixes, next }: FitResult, previous?: FitLookup): FitLookup {
  const limit = source.maxFilters ?? Infinity
  const layers = previous?.layers ?? new WeakMap<Filter[], Layer>()
  if (previous?.next && prefixes) {
    // A resumed worker sends only the suffix. Its first bank is a clone
    // of our previous winner; keep the already evaluated layer's identity.
    const start = previous.next.filters.length
    for (let i = 0; i < start; i++) prefixes[i] = previous.prefixes![i]
    layers.set(prefixes[start], layers.get(previous.next.best)!)
  }
  const layer = layers.get(filters) ?? { filters, gain }
  layers.set(filters, layer)
  function lookup(request: FitRequest) {
    const { maxFilters = Infinity } = request
    if (maxFilters !== limit && (!prefixes || (maxFilters > limit ? next !== null : maxFilters > maxCustomFilters))) return
    if (!sameFit(source, request)) return

    // Only evaluate a smaller bank's sorted APO response when requested.
    const bank = prefixes?.[maxFilters]
    if (!bank) return layer
    let cached = layers.get(bank)
    if (!cached) {
      cached = layerFor(bank.sort(byFrequency), source.rate)
      layers.set(bank, cached)
    }
    return cached
  }
  return Object.assign(lookup, { source, next, prefixes, layers })
}

export function prepareFit(cache: FitLookup[], request: FitRequest) {
  const previous = cache.find(item => item.next && item.next.filters.length <= maxCustomFilters &&
    item.next.filters.length < (request.maxFilters ?? Infinity) && sameFit(item.source, request))
  const job: FitJob = previous ? { ...request, resume: previous.next! } : request
  function finish(result: FitResult) {
    const resumed = result.next !== undefined ? previous : undefined
    const recent = [rememberFit(request, result, resumed)]
    for (const item of cache) {
      if (item !== resumed) recent.push(item)
      if (recent.length === 4) break
    }
    return recent
  }
  return { job, finish }
}

export function combinedGain(a: Curve | null, b: Curve | null, c: Curve | null) {
  if (a && b && c) return a.map((gain, i) => gain + b[i] + c[i])
  if (a && b) return add(a, b)
  if (a && c) return add(a, c)
  if (b && c) return add(b, c)
  return a ?? b ?? c
}

// Loudness matching removes a constant offset shared by both ears.
export function sameShape(a: Curve, b: Curve | null, rightA?: Curve, rightB?: Curve, tolerance = 1e-6) {
  if (a === b && rightA === rightB) return true
  const offset = a[0] - (b?.[0] ?? 0)
  for (let i = 0; i < a.length; i++) {
    const db = b?.[i] ?? 0
    if (Math.abs(a[i] - db - offset) >= tolerance) return false
    if ((rightA || rightB) && Math.abs((rightA?.[i] ?? a[i]) - (rightB?.[i] ?? db) - offset) >= tolerance) return false
  }
  return true
}

// Replace only the heard correction. Saved review compensation stays in preference.
export function withoutSweepGain(correction: Curve, preference: Curve, baseline: Curve | null, manual: Curve | null): Curve | null {
  return sameShape(correction, baseline) ? null : combinedGain(baseline, preference, manual)
}

export function compile(first: Layer, preference: Layer, rate: number, title?: string, manual: Layer = emptyLayer,
  graphic?: Graphic, merged = false): Compiled {
  // A stereo preset can have a flat mean and no shared filters at all.
  const mean = combinedGain(first.gain, graphic?.base ?? null, null) ?? (graphic ? flat() : null)
  const gain = combinedGain(mean, preference.gain, manual.gain)
  const both = { gain, ...file(first.filters, preference.filters, manual.filters, rate, title, merged ? combinedLabel : 'Correction', graphic) }
  const correction = merged ? emptyLayer : mean === first.gain ? first : { filters: first.filters, gain: mean }
  return { rate, title, correction, preference, manual, both, graphic, combined: merged ? first.filters : undefined }
}

export const exportModes = {
  precision: { label: 'Precision', limit: Infinity },
  balanced: { label: 'Balanced', limit: 20 },
  compact: { label: 'Compact', limit: 15 },
  superCompact: { label: 'Super Compact', limit: 10 },
  custom: { label: 'Custom', limit: undefined },
  editable: { label: 'Separate layers', limit: undefined },
  split: { label: 'Separate starting EQ', limit: undefined },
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
  fit: ExportFit, upperHz?: number, imported?: { base: Curve; stereo?: Curve }): ExportPlan | null {
  const { rate, mode } = fit
  const exact = scope === 'both' || scope === 'manual' ? manual : emptyLayer
  const limit = filterLimit(fit)
  const maxFilters = limit === undefined ? undefined : limit - exact.filters.length
  if (maxFilters !== undefined && maxFilters < 0) return null
  const include = scope === 'both' || scope === 'correction'
  const split = scope === 'both' && mode === 'split' && imported
  const graphic = split || (include && imported?.stereo ? { stereo: imported.stereo } : undefined)
  const correct = include && correction.some(Boolean)
  const prefer = (scope === 'both' || scope === 'preference') && preference.some(Boolean)
  const merged = !!split || (correct && prefer && mode !== 'editable')
  const target = split ? correction.map((v, i) => v - split.base[i] + preference[i])
    : merged ? add(correction, preference) : correction
  // The incoming adjustments already taper. A combined fit must still model
  // the imported response above the limit, not force it back to zero.
  const request = (target: Curve, upperHz?: number): FitRequest => ({ target, rate, tolerance: 0.15, upperHz, maxFilters })
  const first = (merged ? target.some(Boolean) : correct) ? request(target, imported && !split ? undefined : upperHz) : null
  const second = prefer && !merged ? request(preference, upperHz) : null
  if (maxFilters === 0 && (first || second)) return null

  function finish(first: Layer, second: Layer, title?: string): Compiled | null {
    if (maxFilters !== undefined && first.filters.length + second.filters.length > maxFilters) return null
    return compile(first, second, rate, title, exact, graphic, merged)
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
  const graphic = scope === 'both' || scope === 'correction' ? compiled.graphic : undefined
  // A single active layer shares its gain curve and file with the full preset.
  const { text, headroom } = gain === compiled.both.gain
    ? compiled.both : file(correction, preference, manual, compiled.rate, compiled.title, 'Correction', graphic)
  return { combined, correction, preference, manual, gain, graphic, text, headroom }
}
