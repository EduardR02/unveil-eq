import type { Filter } from './grid'

export type ManualFilter = Filter & { enabled: boolean }
export const maxManualFilters = 24
export const manualLimits = {
  freq: { min: 20, max: 20000 },
  gain: { min: -18, max: 18 },
  q: { min: 0.1, max: 20 },
} as const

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
