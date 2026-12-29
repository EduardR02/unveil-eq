import { clamp, N, type Curve } from './grid'
import { commonPeak, maxMusicTrimDb, musicTrimDb, type LoopPower, type Spectrum } from './playback-dsp'

export type MatchMode = 'adaptive' | 'full' | 'off' | 'manual'
export type Setting = { curve: Curve; right?: Curve }
export type Comparison = {
  mode: MatchMode; center: Setting; a: Setting; b: Setting
  corners?: Setting[] // Remaining extrema of a two-axis adjustment.
  adjustment?: symbol // Same manual edit, even as the comparison endpoints move.
  manualDb?: number // B relative to A; positive attenuates A.
  position?: number // Manual blend: -1 is A, +1 is B; Compare uses the actual profile.
}
type Power = Spectrum | LoopPower
export type Match = {
  power: Power; comparison: Comparison; offsetDb: number; anchorDb: number; limitDb: number
  peakDb?: number // Off and Manual: highest band gain across the whole comparison.
}
// Up to here the ceiling in audio.ts leaves samples alone.
export const linearPeak = 0.8

type Playing = { match: Match; active: Setting & { trimDb: number } }

// One vote per log-frequency sample and ear, independent of the music.
// A centered slider direction moves even the untouched bins by a constant.
// Average the middle fifth rather than letting one bin decide a split shelf.
const stereo = new Float64Array(2 * N), mono = stereo.subarray(0, N)
function differences(from: Setting, curve: Curve, right?: Curve) {
  const values = from.right || right ? stereo : mono
  for (let i = 0; i < N; i++) values[i] = curve[i] - from.curve[i]
  if (values === stereo) {
    const l = from.right ?? from.curve, r = right ?? curve
    for (let i = 0; i < N; i++) values[N + i] = r[i] - l[i]
  }
  return values.sort()
}

function commonDb(values: Float64Array) {
  const skip = Math.floor(values.length * 0.4)
  let sum = 0
  for (let i = skip; i < values.length - skip; i++) sum += values[i]
  return sum / (values.length - 2 * skip)
}

// Put back the peak the convolver removed, less only the common preamp.
function alignedPeak(center: Setting, curve: Curve, right?: Curve) {
  const peak = commonPeak(curve, right)
  if (center.curve === curve && center.right === right) return peak
  return peak - commonDb(differences(center, curve, right))
}

// Effective fraction of the grid that moves: (mean |change|)^2 / mean(change^2).
// For a rectangular boost this is its width. Fix the tolerance for the entire
// slider so crossing the center or changing strength can't switch policy.
function allowance(a: Setting, b: Setting) {
  if (a.curve === b.curve && a.right === b.right) return 0
  const delta = differences(a, b.curve, b.right), offset = commonDb(delta)
  let sum = 0, squares = 0
  for (const value of delta) {
    const change = value - offset
    sum += Math.abs(change)
    squares += change * change
  }
  const width = squares ? sum * sum / (delta.length * squares) : 0
  // At most ±0.1 dB for local edits; taper to Full over 1–3 octaves.
  return 0.1 * clamp(1.5 - 5 * width, 0, 1)
}

export function usesMusicMatch(mode: MatchMode) {
  return mode === 'adaptive' || mode === 'full'
}

function adaptiveAnchor(power: Power, { center, a, b }: Comparison) {
  const peak = commonPeak(center.curve, center.right)
  const base = musicTrimDb(power, center.curve, center.right) - peak
  // Sliders pivot on the saved EQ. Compare's center is one endpoint:
  // split the residual equally so reversing the pair changes neither gain.
  const other = center.curve === a.curve && center.right === a.right ? b
    : center.curve === b.curve && center.right === b.right ? a : null
  return other ? (base + musicTrimDb(power, other.curve, other.right)
    - alignedPeak(center, other.curve, other.right)) / 2 : base
}

// Use the first audible passage to put the saved EQ near Adaptive and limit
// the loudness increase there. It cannot predict which bands will play next.
const maxLoudnessDb = 6
function offAnchor(power: Power, comparison: Comparison) {
  const { center, a, b, corners = [] } = comparison
  const peak = Math.max(...[center, a, b, ...corners].map(({ curve, right }) => alignedPeak(center, curve, right)))
  if (!power.reference) return { anchorDb: -peak, peakDb: 0 }
  const anchorDb = Math.min(adaptiveAnchor(power, comparison), maxLoudnessDb - loudest(power, comparison), maxMusicTrimDb - peak)
  return { anchorDb, peakDb: peak + anchorDb }
}

// How much louder than the song the loudest setting would be at an anchor of 0.
function loudest(power: Power, { center, a, b, corners = [] }: Comparison) {
  return Math.max(...[center, a, b, ...corners].map(({ curve, right }) =>
    alignedPeak(center, curve, right) - musicTrimDb(power, curve, right)))
}

// The highest volume at which nothing in this comparison reaches the ceiling.
// It's the same for both sides, the whole slider and later passages. Peaks
// rise with loudness, in this passage or in the whole song, by up to 3.5 dB
// more, and by far more in a song mastered without any. Reserving the highest
// band gain instead would make Off much quieter than Adaptive for no reason.
export function volumeLimit({ power, comparison, anchorDb, peakDb }: Match, song: { power: Power; peak: number }) {
  if (peakDb === undefined) return Infinity
  const boost = Math.max(...[power, song.power].map(power => power.reference ? loudest(power, comparison) + anchorDb : 0))
  return linearPeak / (Math.max(0.25, song.peak) * 10 ** ((boost + 3.5) / 20))
}

// Only the playing voice owns this offset. The cached excerpt keeps the
// passage spectrum, never a gain inherited from before a pause or song change.
export function matchLoop(power: Power, comparison: Comparison, playing?: Playing): Match {
  const old = playing?.match
  const previous = old?.comparison === comparison ? old : undefined
  if (previous?.power === power) return previous // Seek within this loop.
  if (!usesMusicMatch(comparison.mode)) {
    const { center, a, b } = comparison
    // Keep the spectrum that established the level, even through a silent
    // break. Only a silent start needs to acquire a new anchor later.
    if (previous && (previous.power.reference || !power.reference)) return previous
    if (old?.power.reference && !usesMusicMatch(old.comparison.mode) &&
        old.comparison.center === center && old.comparison.a === a && old.comparison.b === b &&
        old.comparison.corners === comparison.corners) return { ...old, comparison }
    return { power, comparison, ...offAnchor(power, comparison), offsetDb: 0, limitDb: 0 }
  }
  const limitDb = previous?.limitDb ?? (comparison.mode === 'adaptive' ? allowance(comparison.a, comparison.b) : 0)
  const anchorDb = limitDb ? adaptiveAnchor(power, comparison) : 0
  const match = { power, comparison, limitDb, anchorDb, offsetDb: 0 }
  if (previous && playing) {
    // Pin the audible side while updating all relative gains, including
    // slider positions not yet heard. Never accumulate unbounded drift.
    const { curve, right, trimDb } = playing.active
    match.offsetDb = clamp(trimDb - playbackTrim(match, curve, right), -6, 6)
  }
  return match
}

export function playbackTrim(match: Match, curve: Curve, right?: Curve, bakedDb?: number,
  position: number | null = match.comparison.position ?? null) {
  const { power, comparison, anchorDb, limitDb } = match
  if (!usesMusicMatch(comparison.mode)) {
    // Even an outgoing filter from another comparison must fit the new
    // headroom while it fades. Manual only attenuates from this level.
    const trim = Math.min(match.peakDb!, alignedPeak(comparison.center, curve, right) + anchorDb)
    const { a, b, manualDb } = comparison
    if (comparison.mode !== 'manual' || !manualDb) return trim
    const t = position ?? (curve === a.curve && right === a.right ? -1
      : curve === b.curve && right === b.right ? 1 : null)
    return t === null ? trim : trim - (Math.abs(manualDb) - t * manualDb) / 2
  }
  let trim = bakedDb ?? musicTrimDb(power, curve, right)
  if (limitDb && power.reference) {
    // Difference in K-weighted level if we simply held untouched bands
    // fixed. Leave tiny changes intact, then approach the bound with a
    // continuous, monotone soft knee (unit slope at entry).
    const delta = alignedPeak(comparison.center, curve, right) + anchorDb - trim
    const excess = Math.abs(delta) - 0.75 * limitDb
    const tail = 0.25 * limitDb
    trim += excess <= 0 ? delta : Math.sign(delta) * (limitDb - tail * tail / (tail + excess))
  }
  return Math.min(maxMusicTrimDb, trim + match.offsetDb)
}
