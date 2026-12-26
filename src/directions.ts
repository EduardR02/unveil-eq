import { flat, index, N, OCT, type Curve } from './grid'

// Uniform log-frequency measure, modulo common gain. Close the curve
// smoothly in previewEQ's transition band and leave unheard bins unchanged
// by this decision, even if the hearing limit is raised later.
export function center(x: Curve, upperHz?: number) {
  const cutoff = upperHz === undefined ? N : index(upperHz)
  const end = Math.floor(cutoff)
  const start = upperHz === undefined ? N : Math.ceil(cutoff - OCT / 12) + 1
  let total = 0, count = start
  for (let i = 0; i < start; i++) total += x[i]
  for (let i = start; i < end; i++) {
    const t = (end - i) / (end - start + 1)
    const w = t * t * (3 - 2 * t)
    total += w * x[i]
    count += w
  }
  const mean = total / count
  for (let i = 0; i < start; i++) x[i] -= mean
  for (let i = start; i < end; i++) {
    const t = (end - i) / (end - start + 1)
    x[i] = (x[i] - mean) * t * t * (3 - 2 * t)
  }
  if (end < N) x.fill(0, end)
}

export function dot(a: Curve, b: Curve) {
  let sum = 0
  for (let i = 0; i < N; i++) sum += a[i] * b[i]
  return sum / N
}

export function normalize(x: Curve) {
  const rms = Math.sqrt(dot(x, x))
  if (rms > 0) for (let i = 0; i < N; i++) x[i] /= rms
  return rms
}

export function peak(x: ArrayLike<number>) {
  let p = 0
  for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i]))
  return p
}

// Only compress travel *toward* a limit. Scaling a symmetric proposal by
// remaining headroom would also remove the ability to back out of a boost.
export function move(curve: Curve, direction: ArrayLike<number>, value: number) {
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

// The two shoulders of a shelf move together. Its derivative instead changes
// the body around the corner, without changing either plateau.
export function contour(frequency: number, kind: 'low' | 'high' | 'bell', steepness = 3.5) {
  const axis = flat(), corner = index(frequency)
  const slope = steepness / OCT
  for (let i = 0; i < N; i++) {
    const low = 1 / (1 + 2 ** (slope * (i - corner)))
    axis[i] = kind === 'low' ? low : kind === 'high' ? 1 - low : 4 * low * (1 - low)
  }
  center(axis)
  return axis
}

// A pure bass question, of any shape: little changes above 400 Hz, up to
// the fade at the hearing limit. Common gain, travel and A/B order don't matter.
export function bassOnly(direction: ArrayLike<number>, upperHz?: number) {
  const rest = Math.ceil(index(400)), end = upperHz === undefined ? N : Math.ceil(index(upperHz) - OCT / 12)
  let top = -Infinity, bottom = Infinity, max = -Infinity, min = Infinity
  for (let i = 0; i < end; i++) {
    top = Math.max(top, direction[i])
    bottom = Math.min(bottom, direction[i])
    if (i < rest) continue
    max = Math.max(max, direction[i])
    min = Math.min(min, direction[i])
  }
  return max - min < 0.2 * (top - bottom)
}

export function present(axis: Curve, gain: number, seed: number) {
  const scale = seed & 1 ? -gain : gain
  return Array.from(axis, x => x * scale)
}

export function scramble(seed: number) {
  const state = Math.imul(seed, 0x9e3779b9)
  return state ^ (state >>> 16)
}
