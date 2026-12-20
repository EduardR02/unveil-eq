import { Band, warp } from './biquad'
import { flat, hz, N, type Curve, type Filter } from './grid'
import { emptyLayer, type Layer } from './peq'

export type ManualFilter = Filter & { enabled: boolean }
export const maxManualFilters = 24
export const manualLimits = {
  freq: { min: 20, max: 20000 },
  gain: { min: -18, max: 18 },
  q: { min: 0.1, max: 20 },
} as const

// A drag replaces just the edited filter. Keep the others' responses on
// this rate's grid, but sum in file order just like peq.response.
export function createManualLayer(rate: number) {
  const curves = new WeakMap<ManualFilter, Curve>()
  let grid: Curve | undefined
  function vector(filter: ManualFilter) {
    const cached = curves.get(filter)
    if (cached) return cached
    if (!grid) {
      grid = flat()
      for (let i = 0; i < N; i++) grid[i] = warp(hz(i), rate)
    }
    const band = new Band(filter, rate), curve = flat()
    for (let i = 0; i < N; i++) curve[i] = band.db(grid[i])
    curves.set(filter, curve)
    return curve
  }

  return (all: ManualFilter[]): Layer => {
    if (!all.length) return emptyLayer
    const filters = all.filter(f => f.enabled && f.gain !== 0)
    if (!filters.length) return emptyLayer
    const first = vector(filters[0])
    if (filters.length === 1) return { filters, gain: first }
    const gain = first.slice()
    for (let n = 1; n < filters.length; n++) {
      const curve = vector(filters[n])
      for (let i = 0; i < N; i++) gain[i] += curve[i]
    }
    return { filters, gain }
  }
}

function inRange(value: number, { min, max }: { min: number; max: number }) {
  return Number.isFinite(value) && value >= min && value <= max
}

export function decodeManual(filters: ManualFilter[]): ManualFilter[] {
  if (!Array.isArray(filters) || filters.length > maxManualFilters) throw new Error('Invalid manual filters')
  const clean: ManualFilter[] = []
  for (const filter of filters) {
    if (!filter || (filter.type !== 'PK' && filter.type !== 'LSC' && filter.type !== 'HSC')
      || typeof filter.enabled !== 'boolean' || !inRange(filter.freq, manualLimits.freq)
      || !inRange(filter.gain, manualLimits.gain) || !inRange(filter.q, manualLimits.q)) {
      throw new Error('Invalid manual filter')
    }
    const { type, freq, gain, q, enabled } = filter
    clean.push({ type, freq: +freq.toFixed(3), gain: +gain.toFixed(3), q: +q.toFixed(4), enabled })
  }
  return clean
}
