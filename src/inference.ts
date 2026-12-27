import { clamp, flat, hz, index, N, OCT } from './grid'
import type { Curve } from './grid'
import { center, contour, dot, move, normalize, peak, present, scramble } from './directions'
import { balanceLimit, nextQuestion, replay } from './balance'
import { refinedCurve } from './balanceRefine'

export type Stimulus = 'tone' | 'noise'
export type Mark = { lo: number; hi: number; db: number; excluded: boolean; pass: number; stimulus?: Stimulus
  slope?: [number, number] // Low and high side, from -1 (gentlest) to 1 (steepest). Omitted when both are 0.
}
export type ChoiceRange = { lowHz: number; highHz: number }
export type Choice = {
  direction: number[]; value: number | null; range?: ChoiceRange; fineTune?: boolean
  // How the question was heard. Without it, the answer is exactly the movement that was played.
  // Versions 1 and 2 were never released.
  balance?: { version: 3; upperHz?: number; support?: number; tracks?: (number | 'tab')[]; refine?: 'step' | 'end' }
}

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

export function audition(current: Curve, direction: number[], value: number): Curve {
  const curve = current.slice()
  if (value) move(curve, direction, value)
  return curve
}

// The listener's EQ for the answers so far. Extra comparisons are fitted
// together, whether or not the listener has finished them.
export function preference(history: Choice[]): Curve {
  const end = history.findLastIndex(c => c.balance?.refine)
  if (end < 0) return replay(history).curve.slice()
  // The fit uses the raw, pre-refit slider centers and keeps earlier edits.
  // Those heard after the final comparison apply on top.
  const curve = refinedCurve(end + 1 === history.length ? history : history.slice(0, end + 1))
  for (let i = end + 1; i < history.length; i++) {
    const { direction, value } = history[i]
    if (value) move(curve, direction, value)
  }
  return curve
}

// A fatigue ceiling, not the expected number of questions.
export const roundLimit = balanceLimit

export function guidedCount(history: Choice[]) {
  let count = 0
  for (const choice of history) if (!choice.fineTune) count++
  return count
}

// History length right after the last guided answer.
export function guidedEnd(history: Choice[]) {
  return history.findLastIndex(choice => !choice.fineTune) + 1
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

// Rounds ask about any single shelf or bump, some of them cut off by the upper limit.
export function roundFocus(direction: number[]): ReturnType<typeof focusOf> {
  const focus = focusOf(direction)
  if (focus.kind !== 'high') return focus
  const half = peak(direction) / 2, at = direction.findIndex(db => Math.abs(db) > half)
  const end = direction.findLastIndex(db => Math.abs(db) > half)
  return { kind: 'high', variant: end - at > 1.5 * OCT ? 0 : (at + end) / 2 > index(8500) ? 1 : 2 }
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

// From here on, everything is for sessions with only untagged answers. They
// didn't save that they had finished, so work it out by their own rule.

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

// The broad contour that earlier lines explain least. Four distinct lines
// can cover them all; with fewer there is always one left to ask.
function missingBroad(basis: Curve[]) {
  let most = basis.length < 4 ? 0 : 1 / 4, missing: Curve | undefined
  for (const corner of [135, 4200, 340, 1700]) {
    const axis = contour(corner, corner < 1000 ? 'low' : 'high')
    const power = dot(axis, axis)
    removeHeard(axis, basis)
    const share = dot(axis, axis) / power
    if (share > most) { most = share; missing = axis }
  }
  return missing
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

// Untagged answers carry no measurement for the current method. Finish by
// the rule they were made under, or first ask what their survey left out.
function resumeOld(history: Choice[], state: number, upperHz?: number): Proposal | undefined {
  const model = posterior(history)
  const { basis, mean, quiet, ties, covariance } = model
  const last = history.at(-1)!
  function ask(axis: Curve, gain: number): Proposal | undefined {
    const power = dot(axis, axis)
    center(axis, upperHz)
    if (dot(axis, axis) > power / 4) return { direction: present(axis, gain / peak(axis), state), done: false }
  }

  // An end stop is a lower bound. Continue that line once.
  if (Math.abs(last.value ?? 0) >= 0.98 && basis.length === history.length) return ask(new Float64Array(last.direction), 7)
  const missing = missingBroad(basis)
  if (missing) return ask(missing, 5)
  if (ties >= 2) return { direction: [], done: true, reason: 'ties' }
  let axis = revisit(history, model)
  if (!axis) {
    axis = refine(model, state)
    const cov = flat()
    covariance(axis, cov)
    const power = dot(axis, mean) ** 2 + dot(axis, cov)
    const resolution = resolutionFloor + sliderNoise / 2 * Math.min(quiet, 3)
    if (power < resolution ** 2) return { direction: [], done: true, reason: 'stable' }
  }
  if (contrast(axis) * 5 / peak(axis) < 0.75) return { direction: [], done: true, reason: 'stable' }
}

export function propose(history: Choice[], seed: number, upperHz?: number, coverage?: (direction: number[]) => number): Proposal {
  const guided = history.filter(choice => !choice.fineTune), rounds = guided.length
  if (rounds >= roundLimit) return { direction: [], done: true, reason: 'limit' }
  if (guided.at(-1)?.balance?.refine) return { direction: [], done: true, reason: 'stable' }
  const old = rounds && !guided.some(choice => choice.balance) ? resumeOld(guided, scramble(seed + rounds), upperHz) : undefined
  return old ?? nextQuestion(guided, seed, upperHz, coverage)
}
