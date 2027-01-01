import { add, clamp, flat, index, N, OCT, type Curve, type Filter } from './grid'
import { createManualLayer, decodeManual, maxManualFilters } from './manual'

// Shared by the browser and the server. A published EQ is everything except
// the sweep and upper limit: starting EQ, Balance and Fine tune, and manual filters. They stay
// separate so how an EQ carries over can change without publishing it again.
export const nameLimit = 40, byLimit = 24
export const keepFor = 300 // seconds a browser may keep answers that are the same for everyone
const graphStep = OCT / 6
export const graphPoints = 10 * 6 + 1

type SharedStart = 'none' | 'Diamond'
export type SharedEQ = {
  model: string // AutoEq catalog name
  start: SharedStart
  base: number[] | null // thousandths of a dB at every point of the app's own grid
  preference: number[]
  manual: Filter[]
}
export type PublishRequest = { name: string; by: string; eq: SharedEQ }
export type SharedSummary = {
  id: string; name: string; by: string; model: string
  published: number // ms, when its curve last changed
  tries: number // browsers that played it for 3 seconds
  likes: number
  graph: number[] // full EQ, tenths of a dB, 6 per octave from 20 Hz
  diamond?: string // of its model, see packDiamond. Missing without a measurement.
}
export type SharedPage = { eqs: SharedSummary[]; next: string | null } // `next` continues the list.
// For one model, with its Diamond EQ. `others` counts the EQs for other models.
export type SharedList = SharedPage & { total: number; others: number; diamond?: string }
export type SharedDetail = SharedSummary & { eq: SharedEQ }
export type PublishError = 'name' | 'by' | 'taken' | 'curve' | 'copy'

// The curves you tuned, not the filters fitted to them for export.
export const pack = (curve: Curve): number[] => Array.from(curve, db => Math.round(db * 1000))
export const unpack = (values: number[]): Curve => Float64Array.from(values, v => v / 1000)

const manualLayer = createManualLayer(48000)
const manualGain = (filters: Filter[]) =>
  manualLayer(filters.map(f => ({ ...f, enabled: true }))).gain ?? flat()

function mean(curve: Curve, from: number, to: number) {
  const a = Math.round(index(from)), b = Math.round(index(to))
  let sum = 0
  for (let i = a; i <= b; i++) sum += curve[i]
  return sum / (b - a + 1)
}

// The published EQ on its author's headphones.
export function sharedCurve({ base, preference, manual }: SharedEQ): Curve {
  const own = add(unpack(preference), manualGain(manual))
  return base ? add(unpack(base), own) : own
}

// The same EQ for a listener's headphones. The listener's sweep goes on top.
// `from` and `to` are the Diamond EQs of the author's and listener's models. They
// set the same balance on both and already leave out narrow treble detail, so
// their difference is the one between the headphones. An EQ that started from
// Diamond gets the listener's instead, which comes to the same thing.
export function carryOver(eq: SharedEQ, model: string, from: Curve | null, to: Curve | null): Curve {
  if (!model || model === eq.model) return sharedCurve(eq)
  const own = add(unpack(eq.preference), manualGain(eq.manual))
  if (eq.start === 'Diamond') return to ? add(to, own) : own
  return from && to ? own.map((db, i) => db + to[i] - from[i]) : own
}

export const swing = (curve: Curve) => Math.max(...curve) - Math.min(...curve)
export const leastSwing = 0.5 // An EQ flatter than this isn't worth publishing.

// Strangers will play these. Limits are relative to the mids because the
// player matches loudness, so an overall gain change is harmless. Hearing is most
// sensitive from 1 to 6 kHz. Real tunings reach about 18 dB above that.
const lowest = -36
const highest = (i: number) => i >= index(1000) && i <= index(6000) ? 12 : 18
export function withinLimits(curve: Curve) {
  const mids = mean(curve, 200, 2000)
  return curve.every((db, i) => db - mids >= lowest && db - mids <= highest(i)) // false for NaN too
}
export const safeCurve = (curve: Curve) => withinLimits(curve) && swing(curve) >= leastSwing

// The curve with its mids at 0 dB and everything beyond the limits cut off.
export function limitCurve(curve: Curve): Curve {
  for (let round = 0; round < 50; round++) {
    const mids = mean(curve, 200, 2000)
    curve = curve.map((db, i) => clamp(db - mids, lowest, highest(i)))
    if (withinLimits(curve)) return curve // Cutting off the mids can move their average.
  }
  return flat()
}

export const toGraph = (curve: Curve): number[] =>
  Array.from({ length: graphPoints }, (_, i) => Math.round(clamp(curve[i * graphStep], -40, 40) * 10))
export const graphOf = (eq: SharedEQ) => toGraph(sharedCurve(eq))

// A model's Diamond EQ for a small graph: a letter for every third of an octave, half a dB apart.
// The difference between two models' is what carryOver adds, so a list needs no measurements.
export const packDiamond = (curve: Curve) =>
  String.fromCharCode(...Array.from({ length: (graphPoints + 1) / 2 }, (_, i) => 63 + Math.round(2 * curve[2 * i * graphStep])))
export function graphFor({ graph, diamond }: SharedSummary, listener?: string): number[] {
  if (!diamond || !listener) return graph
  const at = (letters: string, i: number) => 2.5 * (letters.charCodeAt(i >> 1) + letters.charCodeAt(i + 1 >> 1))
  return graph.map((tenths, i) => tenths + at(listener, i) - at(diamond, i))
}

function validSamples(values: unknown): values is number[] {
  return Array.isArray(values) && values.length === N
    && values.every(v => Number.isInteger(v) && Math.abs(v) <= 48000)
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

// The name from each of its words on, so a search for any of them finds it.
export function nameStarts(name: string) {
  const words = name.split(/[^\p{L}\p{N}\p{M}]+/u).map(nameKey).filter(Boolean)
  return words.map((_, i) => words.slice(i).join(''))
}
export const leastSearch = 2
