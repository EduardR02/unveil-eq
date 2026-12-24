import { add, clamp, flat, index, N, OCT, type Curve, type Filter } from './grid'
import { createManualLayer, decodeManual, maxManualFilters } from './manual'

// Shared by the browser and the server. A published EQ is everything except
// the sweep: starting EQ, Balance and Fine tune, and manual filters. They stay
// separate so how an EQ carries over can change without publishing it again.
export const nameLimit = 40, byLimit = 24
export const listMinimum = 20 // Published EQs needed before the list is shown.
const perOctave = 24, step = OCT / perOctave, samples = 10 * perOctave + 1
const graphStep = OCT / 6
export const graphPoints = 10 * 6 + 1

export type SharedStart = 'none' | 'Diamond'
export type SharedEQ = {
  model: string // AutoEq catalog name
  start: SharedStart
  base: number[] | null // hundredths of a dB, 24 per octave from 20 Hz
  preference: number[]
  manual: Filter[]
}
export type PublishRequest = { name: string; by: string; eq: SharedEQ }
export type SharedSummary = {
  id: string; name: string; by: string; model: string
  day: string // UTC date it was last published
  likes: number; liked: boolean; mine: boolean
  graph: number[] // full EQ, tenths of a dB, 6 per octave from 20 Hz
  bands: [bass: number, mids: number, treble: number] // changes to the starting EQ, tenths of a dB
}
export type SharedList = { total: number; eqs: SharedSummary[] }
export type SharedDetail = SharedSummary & { eq: SharedEQ }
export type PublishError = 'name' | 'by' | 'taken' | 'curve'

export function pack(curve: Curve): number[] {
  return Array.from({ length: samples }, (_, i) => Math.round(curve[i * step] * 100))
}

export function unpack(values: number[]): Curve {
  const curve = flat()
  for (let i = 0; i < N; i++) {
    const p = i / step, a = Math.floor(p), b = Math.min(samples - 1, a + 1)
    curve[i] = (values[a] + (p - a) * (values[b] - values[a])) / 100
  }
  return curve
}

const manualLayer = createManualLayer(48000)
const manualGain = (filters: Filter[]) =>
  manualLayer(filters.map(f => ({ ...f, enabled: true }))).gain ?? flat()

function mean(curve: Curve, from: number, to: number) {
  const a = Math.round(index(from)), b = Math.round(index(to))
  let sum = 0
  for (let i = a; i <= b; i++) sum += curve[i]
  return sum / (b - a + 1)
}

// One octave wide. Only the broad difference between two headphones carries over.
function broad(curve: Curve): Curve {
  const radius = OCT / 2, sums = new Float64Array(N + 1)
  for (let i = 0; i < N; i++) sums[i + 1] = sums[i] + curve[i]
  return curve.map((_, i) => {
    const a = Math.max(0, i - radius), b = Math.min(N, i + radius + 1)
    return (sums[b] - sums[a]) / (b - a)
  })
}

// The published EQ as its author heard it, without their sweep.
export function sharedCurve({ base, preference, manual }: SharedEQ): Curve {
  const own = add(unpack(preference), manualGain(manual))
  return base ? add(unpack(base), own) : own
}

// The same EQ for a listener's headphones. The listener's sweep goes on top.
// `from` and `to` are the Diamond EQs of the author's and listener's models.
export function carryOver(eq: SharedEQ, model: string, from: Curve | null, to: Curve | null): Curve {
  if (!model || model === eq.model) return sharedCurve(eq)
  const own = add(unpack(eq.preference), manualGain(eq.manual))
  if (eq.start === 'Diamond') return to ? add(to, own) : own
  return from && to ? add(own, broad(to.map((db, i) => db - from[i]))) : own
}

// Strangers will play these. Limits are relative to the mids because the
// player matches loudness, so an overall gain change is harmless. Hearing is most
// sensitive from 1 to 6 kHz. Real tunings reach about 18 dB above that.
export function safeCurve(curve: Curve) {
  const mids = mean(curve, 200, 2000)
  const from = index(1000), to = index(6000)
  let low = Infinity, high = -Infinity
  for (let i = 0; i < N; i++) {
    const db = curve[i] - mids
    if (!Number.isFinite(db)) return false
    if (db < -36 || db > (i >= from && i <= to ? 12 : 18)) return false
    low = Math.min(low, db)
    high = Math.max(high, db)
  }
  return high - low >= 0.5 // An empty EQ isn't worth publishing.
}

export function summarize(eq: SharedEQ): Pick<SharedSummary, 'graph' | 'bands'> {
  const total = sharedCurve(eq), own = add(unpack(eq.preference), manualGain(eq.manual))
  const level = mean(own, 20, 16000)
  const band = (from: number, to: number) => Math.round((mean(own, from, to) - level) * 10)
  return {
    graph: Array.from({ length: graphPoints }, (_, i) => Math.round(clamp(total[i * graphStep], -40, 40) * 10)),
    bands: [band(20, 150), band(300, 2000), band(4000, 16000)],
  }
}

function validSamples(values: unknown): values is number[] {
  return Array.isArray(values) && values.length === samples
    && values.every(v => Number.isInteger(v) && Math.abs(v) <= 4800)
}

// Returns a clean copy, or null for anything the app couldn't have sent.
export function decodeSharedEQ(value: unknown): SharedEQ | null {
  if (typeof value !== 'object' || value === null) return null
  const { model, start, base, preference, manual } = value as Record<string, unknown>
  if (typeof model !== 'string' || !model || model.length > 120) return null
  if (start !== 'none' && start !== 'Diamond') return null
  if (start === 'none' ? base !== null : !validSamples(base)) return null
  if (!validSamples(preference) || !Array.isArray(manual) || manual.length > maxManualFilters) return null
  try {
    const filters = decodeManual(manual.map(f => ({ ...f, enabled: true })))
    return { model, start, base: base as number[] | null, preference,
      manual: filters.map(({ type, freq, gain, q }) => ({ type, freq, gain, q })) }
  } catch { return null }
}

// Collapse whitespace and drop invisible characters. Null if it can't be used as is.
export function cleanName(value: unknown, limit: number): string | null {
  if (typeof value !== 'string' || value.length > 200) return null
  const name = value.normalize('NFKC').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu, '').replace(/\s+/g, ' ').trim()
  return [...name].length <= limit && !/https?:|www\.|\w\.(com|net|org|io|gg|dev|me)\b/i.test(name) ? name : null
}

// Names that differ only in case, spacing or punctuation count as the same.
export const nameKey = (name: string) => name.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()
