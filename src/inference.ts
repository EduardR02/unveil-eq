import { clamp, flat, hz, index, N, OCT } from './grid'
import type { Curve } from './grid'

export type Stimulus = 'tone' | 'noise'
export type Mark = { lo: number; hi: number; db: number; excluded: boolean; pass: number; stimulus?: Stimulus
  slope?: [number, number] // Low and high side, from -1 (gentlest) to 1 (steepest). Omitted when both are 0.
}
export type ChoiceRange = { lowHz: number; highHz: number }
export type Choice = { direction: number[]; value: number | null; range?: ChoiceRange; fineTune?: boolean }

// Solve (diag(precision) + stiffness D'D) x = rhs for first differences D.
// Free ends: a shelf reaching the end of the grid needn't return to zero there.
// Thomas elimination, in place; precision becomes the inverse pivots.
// Stiffness can differ below and above the `split` bin.
function smooth(rhs: Curve, precision: Curve, below: number, above = below, split = 0) {
  let pivot = 0, prior = 0
  for (let i = 0; i < N; i++) {
    const next = i === N - 1 ? 0 : i < split ? below : above
    pivot = 1 / (precision[i] + next + prior * (1 - prior * pivot))
    precision[i] = pivot
    rhs[i] = (rhs[i] + (i ? prior * rhs[i - 1] : 0)) * pivot
    prior = next
  }
  for (let i = N - 2; i >= 0; i--) rhs[i] += (i < split ? below : above) * precision[i] * rhs[i + 1]
}

export const minMarkRadius = 3 // grid bins on either side of the center
// The falloff's exponent, how many radii it reaches, and how much to smooth it. Gentler has longer
// tails. Steeper needs less smoothing to show on a narrow mark, and stops where export filters add up.
function side(slope = 0) {
  const power = 2 ** (1 + (slope < 0 ? 2.25 : 1.7) * slope)
  return { power, reach: Math.max(2.5, 2.67 ** (1 / power)), stiffness: 3 ** (1 - Math.max(0, slope)) }
}

const falloff = (r: number, power: number) => 24 ** (1 - (power === 2 ? r * r : Math.abs(r) ** power))
// A gentle slope comes to a point. Average over the neighboring bins there, or its depth
// changes with where the point falls between them.
function tip(bins: number, radius: number, power: number) {
  let total = 0
  for (let k = -7; k <= 7; k++) total += (8 - Math.abs(k)) * falloff((bins + k / 8) / radius, power)
  return total / 64
}

// For review, retain the actual clipped innovation of each accepted mark,
// in listening order. Live Sweep needs only one reusable workspace.
export function correct(marks: Mark[], innovations?: Curve[]): Curve {
  const field = flat()
  if (!marks.length) return field
  const information = flat(), precision = flat(), work = innovations ? undefined : flat()
  const boosts = innovations ? flat() : undefined
  for (const { lo, hi, db, excluded, slope } of marks) {
    if (excluded) continue
    const a = index(lo), b = index(hi), center = (a + b) / 2
    const radius = Math.max(minMarkRadius, (b - a) / 2)
    const below = side(slope?.[0]), above = side(slope?.[1])
    const left = Math.max(0, Math.floor(center - below.reach * radius))
    const right = Math.min(N - 1, Math.ceil(center + above.reach * radius))

    // The listener heard `field`, not flat. Solve for the *innovation* about it.
    // Prior: small, smooth changes, stiffer where other observations agree on
    // the field. Cap accumulated precision: a fresh replay can always revise it.
    // Likelihood: confident at the center, equal to baseline at the two edges.
    const change = work ? work.fill(0) : flat()
    for (let i = 0; i < N; i++) precision[i] = 1 + 2 * information[i] / (2 + information[i])
    for (let i = left; i <= right; i++) {
      const r = (i - center) / radius
      const { power } = r < 0 ? below : above
      const evidence = power < 2 && Math.abs(i - center) < 4 ? tip(i - center, radius, power) : falloff(r, power)
      const weight = evidence * Math.sqrt(precision[i])
      information[i] += evidence
      precision[i] += weight
      change[i] = weight * db
    }
    smooth(change, precision, below.stiffness, above.stiffness, center)
    for (let i = 0; i < N; i++) {
      const next = clamp(field[i] + change[i], -12, 6)
      if (boosts) {
        change[i] = next - field[i]
        if (change[i] > 0) boosts[i] += change[i]
      }
      field[i] = next
    }
    innovations?.push(change)
  }

  // An alternating series can have more than 6 dB of boosts or 12 dB
  // of cuts. Cancel the minimum equal amounts within each sign so even
  // muting every opposing report is safe, without changing their sum.
  if (boosts && innovations) for (let i = 0; i < N; i++) {
    const up = boosts[i], down = up - field[i]
    const excess = Math.max(up - 6, down - 12)
    if (excess <= 0) continue
    const positive = 1 - excess / up, negative = 1 - excess / down
    for (const change of innovations) change[i] *= change[i] > 0 ? positive : negative
  }

  // Deliberate holes override even later observations. Include both samples
  // bracketing the interval so linear interpolation is silent all the way in.
  for (const { lo, hi, excluded } of marks) {
    if (!excluded) continue
    const a = Math.floor(index(lo)), b = Math.ceil(index(hi)), fade = OCT / 16
    for (let i = Math.max(0, a - fade); i <= Math.min(N - 1, b + fade); i++) {
      const t = Math.max(0, a - i, i - b) / fade
      const gain = t * t * (3 - 2 * t)
      field[i] *= gain
      if (innovations) for (const change of innovations) change[i] *= gain
    }
  }
  return field
}

// Uniform log-frequency measure. Work in the quotient by common gain: two
// curves that differ only by a volume adjustment are the very same preference.
function center(x: Curve) {
  let total = 0
  for (let i = 0; i < N; i++) total += x[i]
  const mean = total / N
  for (let i = 0; i < N; i++) x[i] -= mean
}

function dot(a: Curve, b: Curve) {
  let sum = 0
  for (let i = 0; i < N; i++) sum += a[i] * b[i]
  return sum / N
}

function normalize(x: Curve) {
  const rms = Math.sqrt(dot(x, x))
  if (rms > 0) for (let i = 0; i < N; i++) x[i] /= rms
  return rms
}

function peak(x: ArrayLike<number>) {
  let p = 0
  for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i]))
  return p
}

// Only compress travel *toward* a limit. Scaling a symmetric proposal by
// remaining headroom would also remove the ability to back out of a boost.
function move(curve: Curve, direction: number[], value: number) {
  let total = 0
  for (let i = 0; i < N; i++) total += direction[i]
  const offset = total / N
  for (let i = 0; i < N; i++) {
    const step = value * (direction[i] - offset)
    const sign = Math.sign(step)
    const room = 12 - sign * curve[i]
    const excess = Math.abs(step) - 0.75 * room
    if (excess <= 0) curve[i] += step
    else {
      // Rational soft knee with unit slope at entry, asymptotic to the bound.
      const tail = 0.25 * room
      curve[i] = sign * (12 - tail * tail / (tail + excess))
    }
  }
  center(curve)
  const p = peak(curve)
  if (p > 12) for (let i = 0; i < N; i++) curve[i] *= 12 / p
}

export function audition(current: Curve, direction: number[], value: number): Curve {
  const curve = current.slice()
  if (value) move(curve, direction, value)
  return curve
}

export function preference(history: Choice[]): Curve {
  const curve = flat()
  for (const { direction, value } of history) {
    if (value) move(curve, direction, value)
  }
  return curve
}

// A fatigue ceiling, not the expected number of questions.
export const roundLimit = 12

export function guidedCount(history: Choice[]) {
  let count = 0
  for (const choice of history) if (!choice.fineTune) count++
  return count
}

// The two shoulders of a shelf move together. Its derivative instead changes
// the body around the corner, without changing either plateau.
function contour(frequency: number, kind: 'low' | 'high' | 'bell', steepness = 3.5) {
  const axis = flat(), corner = index(frequency)
  const slope = steepness / OCT
  for (let i = 0; i < N; i++) {
    const low = 1 / (1 + 2 ** (slope * (i - corner)))
    axis[i] = kind === 'low' ? low : kind === 'high' ? 1 - low : 4 * low * (1 - low)
  }
  center(axis)
  return axis
}

function present(axis: Curve, gain: number, seed: number) {
  const scale = seed & 1 ? -gain : gain
  return Array.from(axis, x => x * scale)
}

function scramble(seed: number) {
  const state = Math.imul(seed, 0x9e3779b9)
  return state ^ (state >>> 16)
}

export type Focus = 'low' | 'mid' | 'high'

// Consecutive seeds cycle through distinct questions within one region.
// Vary the corner and width too, so another pass isn't the same three pairs.
export function focusDirection(kind: Focus, seed: number): number[] {
  const variant = (seed % 3 + 3) % 3
  const state = scramble(seed), offset = state / 2147483648
  if (kind === 'mid') {
    // Voice body, middle register, then presence.
    const frequency = 340 * 2 ** (1.43 * variant + 0.31 * offset)
    return present(contour(frequency, 'bell', 2.3 + 0.4 * offset), 4.8, state)
  }
  if (kind === 'low') {
    if (variant === 1) return present(contour(105 * 2 ** (0.32 * offset), 'bell', 3.2 + 0.5 * offset), 6, state)
    const corner = variant === 0 ? 137 * 2 ** (0.1 * offset) : 73 * 2 ** (0.18 * offset)
    return present(contour(corner, 'low', 3.9 - 0.35 * offset), 6.5, state)
  }
  if (variant === 2) return present(contour(5250 * 2 ** (0.23 * offset), 'bell', 2.8 + 0.4 * offset), 4.8, state)
  const corner = variant === 0 ? 3950 * 2 ** (0.2 * offset) : 7200 * 2 ** (0.12 * offset)
  return present(contour(corner, 'high', 3.3 + 0.4 * offset), 5.5, state)
}

// A drag specifies the half-height points on the log grid. Keep the first
// (seed 0) centered; another pair can favor a slightly different part of it.
export function rangeDirection(lo: number, hi: number, seed: number): number[] {
  const end = N - 1
  const left = clamp(index(Math.min(lo, hi)), 0, end)
  const right = clamp(index(Math.max(lo, hi)), 0, end)
  const width = (right - left) / OCT
  const state = scramble(seed), offset = state / 2147483648
  const low = left === 0, high = right >= index(20000)
  const middle = (left + right) / 2

  // Don't roll off the end of the selected band. When both ends are
  // selected, a full-width boost would only change volume, so offer tilt.
  if (low && high) {
    return present(contour(hz(middle + offset * OCT), 'low', 0.8), 6.5, state)
  }
  if (low || high) {
    const shift = Math.min(0.35, 0.16 * width) * offset * OCT
    const corner = clamp((low ? right : left) + shift, OCT / 4, end - OCT / 4)
    return present(contour(hz(corner), low ? 'low' : 'high', 4.5 + offset), 6.5, state)
  }

  // Compact cosine shoulders: the selected edges are at half gain, and
  // widening the band never extends its tails beyond another quarter octave.
  // Alternate pairs move one edge inward rather than leaking into a new band.
  const span = Math.max(1 / 6, width)
  const trim = Math.min(0.5, 0.22 * width, span - 1 / 6) * offset
  const a = middle - (span / 2 - Math.max(0, trim)) * OCT
  const b = middle + (span / 2 + Math.min(0, trim)) * OCT
  const shoulder = Math.min(OCT / 4, (b - a) / 2)
  const axis = flat()
  for (let i = Math.max(0, Math.ceil(a - shoulder)); i <= Math.min(end, b + shoulder); i++) {
    const distance = Math.max(a - i, i - b)
    axis[i] = distance <= -shoulder ? 1 : 0.5 - 0.5 * Math.sin(Math.PI * distance / (2 * shoulder))
  }
  center(axis)
  return present(axis, 6, state)
}

// Recover the focused question on Undo without adding metadata to saved
// choices. For a guided line, suggest the region with the strongest change.
// Shelf midpoints and bell peaks are invariant to widening and A/B reversal.
export function focusOf(direction: number[]): { kind: Focus; variant: number } {
  let i = 0
  for (let j = 1; j < N; j++) if (Math.abs(direction[j]) > Math.abs(direction[i])) i = j
  if (i === 0 || i === N - 1) {
    const mid = (direction[0] + direction[N - 1]) / 2
    const corner = direction[Math.round(index(i === 0 ? 100 : 5500))]
    const broad = (corner - mid) * direction[i] > 0
    return i === 0 ? { kind: 'low', variant: broad ? 0 : 2 } : { kind: 'high', variant: broad ? 0 : 1 }
  }
  if (i < index(190)) return { kind: 'low', variant: 1 }
  if (i > index(3700)) return { kind: 'high', variant: 2 }
  return { kind: 'mid', variant: i < index(550) ? 0 : i < index(1500) ? 1 : 2 }
}

function expansion(p: number) {
  return Math.min(7 / p, 1.6)
}

export function widen(direction: number[]): number[] {
  const p = peak(direction)
  if (!p || p >= 7 - 1e-6) return direction
  const gain = expansion(p)
  return direction.map(x => x * gain)
}

// Use full projection when counting independent lines, so widening or
// reversing counts once. Partial projection keeps previous answers revisable.
function removeHeard(axis: Curve, basis: Curve[], fraction = 1) {
  for (const line of basis) {
    const projection = fraction * dot(axis, line)
    for (let i = 0; i < N; i++) axis[i] -= projection * line[i]
  }
}

// Working scales in log-frequency RMS dB, not listener-specific thresholds.
const sliderNoise = 0.18, resolutionFloor = 0.36

type Posterior = {
  basis: Curve[]
  heard: Curve
  quiet: number
  ties: number
  levels: number[]
  mean: Curve
  covariance: (axis: Curve, out: Curve) => void
}

// Gaussian model of the *remaining* preferred change. Smoothness is a prior,
// not a basis restriction. Two correlation lengths give both broad tonal moves
// and local refinements. Apply covariance in linear space rather than storing
// an N by N matrix: two inverse Laplacian passes per scale, then the rank-one
// reductions contributed by earlier line searches.
function posterior(history: Choice[]): Posterior {
  const mean = flat(), temp = flat(), precision = flat()
  const reductions: Curve[] = []
  function covariance(x: Curve, out: Curve) {
    out.set(x)
    temp.set(x)
    for (let pass = 0; pass < 2; pass++) {
      smooth(out, precision.fill(1), (1.65 * OCT) ** 2)
      smooth(temp, precision.fill(1), (0.44 * OCT) ** 2)
    }
    for (let i = 0; i < N; i++) out[i] = 6.25 * out[i] + 0.55 * temp[i]
    for (const u of reductions) {
      const projection = dot(u, x)
      for (let i = 0; i < N; i++) out[i] -= projection * u[i]
    }
    center(out)
  }

  const heard = flat(), previous = flat(), basis: Curve[] = []
  let quiet = 0, ties = 0
  const levels: number[] = []
  for (const { direction, value, fineTune } of history) {
    // A manual adjustment shifts the listener's baseline; it isn't a vote
    // about a guided contrast, nor evidence that a previous vote was wrong.
    if (fineTune) continue
    ties = value === null ? ties + 1 : 0
    const axis = new Float64Array(direction)
    center(axis)
    const length = normalize(axis)
    if (length < 1e-8) continue
    // A tie covers a direction for the survey, but doesn't identify an
    // optimum. In particular a bass-free clip tells us little about bass.
    if (value === null) {
      levels.push(dot(axis, heard))
      removeHeard(axis, basis)
      if (normalize(axis) > 1e-6) basis.push(axis)
      continue
    }
    // For a locally quadratic preference, the optimum on this line tells us
    // one projection of the unknown target. An end stop is only a lower bound.
    // At a gain limit the audible change may depart from the proposed axis.
    // Learn the projection, but subtract the entire accepted change below.
    previous.set(heard)
    if (value) move(heard, direction, value)
    const level = dot(axis, heard)
    levels.push(level)
    const movement = level - dot(axis, previous)
    const edge = Math.abs(value) >= 0.98
    quiet = !edge && Math.abs(movement) < 0.35 ? quiet + 1 : 0
    const u = flat()
    covariance(axis, u)
    const variance = dot(axis, u) + sliderNoise ** 2
    const error = movement - dot(axis, mean)
    const gain = edge ? (error * movement > 0 ? error / variance : 0) : error / variance
    const certainty = Math.sqrt((edge ? 0.5 : 1) / variance)
    for (let i = 0; i < N; i++) {
      mean[i] += gain * u[i] - (heard[i] - previous[i])
      u[i] *= certainty
    }
    reductions.push(u)
    removeHeard(axis, basis)
    if (normalize(axis) > 1e-6) basis.push(axis)
  }
  return { mean, covariance, quiet, ties, levels, basis, heard }
}

// Only for upgrading unmarked saves. A completed balance must not reopen
// just because the next version would have asked another question.
export function legacyCompleted(history: Choice[]) {
  if (history.length >= 8 || history.at(-1)?.value === null && history.at(-2)?.value === null) return true
  if (history.length < 4) return false
  const { basis, quiet, mean } = posterior(history)
  return basis.length >= 4 && quiet >= 3 && Math.sqrt(dot(mean, mean)) < 0.45
}

// First reach both ends, then move the corners inward. Subtracting the
// previously heard shelves turns these into extension vs warmth and voice vs
// brilliance contrasts. A strong response calls for a closer look at that
// corner; a small one leaves more of the middle to explore.
function survey(basis: Curve[], heard: Curve, seed: number) {
  const high = basis.length % 2 === 1
  const edge = basis[basis.length - 2]
  const inward = edge ? 1.7 - Math.min(0.8, Math.abs(dot(heard, edge)) / 4) : 0
  const octaves = inward + 0.15 * seed / 2147483648
  const axis = high ? contour(4200 / 2 ** octaves, 'high') : contour(135 * 2 ** octaves, 'low')
  // Revisit each end with a different shape. Keep nearly half its original
  // component: a bass-heavy track may have biased the first shelf choice.
  removeHeard(axis, basis, edge ? 0.55 : 0.85)
  return axis
}

// Four independent lines needn't cover four regions (e.g. after changing
// pairs). Check how much of each broad contrast the heard span represents.
// Re-ask the missing component if over a quarter of its energy is still novel.
function missingBroad(basis: Curve[]) {
  for (const corner of [135, 4200, 340, 1700]) {
    const axis = contour(corner, corner < 1000 ? 'low' : 'high')
    const power = dot(axis, axis)
    removeHeard(axis, basis)
    if (dot(axis, axis) > power / 4) return axis
  }
}

// A later choice may have substantially changed the balance along an old
// line. Recheck that decision in the current mix, leaving newer decisions
// intact. Projecting out only NEWER lines also retires a check once answered.
// Measure drift in dB RMS, not slider signs (A/B order can flip each time).
function revisit(history: Choice[], { heard, levels }: Posterior) {
  const newer: Curve[] = []
  let best: Curve | undefined, score = 1, level = levels.length
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].fineTune) continue
    const axis = new Float64Array(history[i].direction)
    center(axis)
    if (normalize(axis) < 1e-8) continue
    const drift = Math.abs(dot(axis, heard) - levels[--level])
    removeHeard(axis, newer)
    const remaining = normalize(axis)
    if (remaining <= 1e-6) continue
    newer.push(axis)
    if (history[i].value === null) continue
    const signal = drift * remaining / sliderNoise
    if (signal > score) {
      best = axis
      score = signal
    }
  }
  return best
}

// Beyond broad coverage, use power iteration on covariance + mean mean',
// favoring new directions. Taper the outer octaves: large variation confined to
// the limits of hearing is a poor use of a music trial.
function refine({ mean, covariance, basis }: Posterior, state: number) {
  let axis = flat(), next = flat()
  const weight = flat()
  for (let i = 0; i < N; i++) {
    state = Math.imul(1664525, state) + 1013904223 | 0
    axis[i] = state / 2147483648
    const t = Math.min(1, Math.min(i, N - 1 - i) / (1.5 * OCT))
    weight[i] = t * t * (3 - 2 * t)
  }
  center(axis)
  removeHeard(axis, basis)
  for (let step = 0; step < 7; step++) {
    covariance(axis, next)
    const projected = dot(axis, mean)
    for (let i = 0; i < N; i++) next[i] = (next[i] + mean[i] * projected) * weight[i]
    center(next)
    removeHeard(next, basis, 0.85)
    normalize(next)
    ;[axis, next] = [next, axis]
  }
  return axis
}

// Scale by spectral contrast in the body of the music, not by confidence in
// the next change. The listener can still choose a very small slider movement.
function contrast(axis: Curve) {
  const lo = Math.ceil(index(50)), hi = Math.floor(index(10000))
  let sum = 0, squares = 0
  for (let i = lo; i <= hi; i++) {
    sum += axis[i]
    squares += axis[i] ** 2
  }
  const count = hi - lo + 1
  return Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2))
}

type Proposal = {
  direction: number[]; done: boolean; reason?: 'ties' | 'stable' | 'limit'
}

export function propose(history: Choice[], seed: number): Proposal {
  const rounds = guidedCount(history)
  if (!rounds) return { direction: present(contour(135, 'low'), 6.5, seed), done: false }
  if (rounds >= roundLimit) return { direction: [], done: true, reason: 'limit' }

  const model = posterior(history)
  const { basis, heard, mean, quiet, ties, covariance } = model
  const state = scramble(seed + rounds)
  const last = history.findLast(choice => !choice.fineTune)!

  // An endpoint is a lower bound. Budget one immediate continuation, even
  // when every answer is an endpoint, so it can't crowd out other regions.
  if (Math.abs(last.value ?? 0) >= 0.98 && basis.length === rounds) {
    const axis = new Float64Array(last.direction)
    center(axis)
    return { direction: present(axis, expansion(peak(axis)), state), done: false }
  }

  let axis = basis.length < 4 ? survey(basis, heard, state) : missingBroad(basis)
  const broad = !!axis
  if (!axis) {
    if (ties >= 2) return { direction: [], done: true, reason: 'ties' }
    axis = revisit(history, model)
    if (!axis) {
      axis = refine(model, state)
      // Expected squared change along this candidate: projected residual
      // squared plus model variance, not a calibrated confidence interval.
      // Small deliberate choices raise the bar for another listening round.
      const cov = flat()
      covariance(axis, cov)
      const power = dot(axis, mean) ** 2 + dot(axis, cov)
      const resolution = resolutionFloor + sliderNoise / 2 * Math.min(quiet, 3)
      if (power < resolution ** 2) return { direction: [], done: true, reason: 'stable' }
    }
  }
  const body = contrast(axis)
  const gain = Math.min(5 / peak(axis), (broad ? 2 : 1.65) / body)
  if (!broad && body * gain < 0.75) return { direction: [], done: true, reason: 'stable' }
  return { direction: present(axis, gain, state), done: false }
}
