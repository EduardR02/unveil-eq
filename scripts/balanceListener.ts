// Synthetic listener shared by the Balance and three-square benchmarks.
import { dot } from '../src/directions'
import { clamp, type Curve } from '../src/grid'

export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t ^= t + Math.imul(t ^ t >>> 7, 61 | t)
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}
export const normal = (rand: () => number) => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand())
export const rms = (x: Curve) => Math.sqrt(dot(x, x))
export const sub = (a: Curve, b: Curve) => a.map((v, i) => v - b[i])
export const scale = (a: Curve, k: number) => a.map(v => k * v)

// All spectra are mean-centered dB relative to current Diamond. The listener
// can have a second, slightly inferior preferred sound. Score against the
// original ideal, never against a particular song's preferred balance.
export type Taste = { ideal: Curve; other?: Curve; correlation: number; low: Curve; high: Curve }
export function loss(t: Taste, x: Curve) {
  let first = 0, second = 0, l = 0, h = 0
  for (let i = 0; i < x.length; i++) {
    const d = x[i] - t.ideal[i]
    first += d * d
    if (t.correlation) { l += d * t.low[i]; h += d * t.high[i] }
    if (t.other) second += (x[i] - t.other[i]) ** 2
  }
  first = first / x.length + 2 * t.correlation * l * h / x.length ** 2
  return t.other ? Math.min(first, second / x.length + 0.2 ** 2) : first
}

export const standard = { judgment: 0.10, motor: 0.012, load: 1, song: 0.12, zoom: false, diagonal: true }
export type Conditions = typeof standard
export const probes = 12 // per coordinate, excluding the initial sound

// Estimate time after a choice without giving the search any extra information.
// Score nearby alternatives, not the distance dragged. An inaudible difference
// or a clear winner is quick. An audible near-tie invites repeated comparisons.
export function decisionTime(taste: Taste, pick: number[], render: (p: number[]) => Curve, c: Conditions) {
  const chosen = render(pick), cost = loss(taste, chosen)
  const sigma = c.judgment * (pick.length === 1 ? 1 : c.load)
  function difficulty(axis: number, step: number) {
    let hardest = 0
    for (const sign of [-1, 1]) {
      const p = pick.slice()
      p[axis] += sign * step
      if (p[axis] < 0 || p[axis] > 1) continue
      const other = render(p)
      let d2 = 0
      for (let i = 0; i < other.length; i++) d2 += (other[i] - chosen[i]) ** 2
      const d = Math.sqrt(d2 / other.length)
      // Assumed audibility ramp in log-frequency RMS dB; not a measured JND.
      const audible = clamp((d - 0.06) / 0.12, 0, 1)
      if (!audible) continue
      // Approximate repeat disagreement 4p(1-p) under explore's Gaussian
      // comparisons with a logistic CDF. Bounded even at an exact tie.
      const margin = Math.abs(loss(taste, other) - cost) / (2 * d)
      const uncertainty = sigma ? 1 / Math.cosh(0.85 * margin / sigma) ** 2 : Number(margin === 0)
      hardest = Math.max(hardest, audible * uncertainty)
    }
    return hardest
  }
  let coarse = 0, longest = 0, fine = 0
  for (let i = 0; i < pick.length; i++) {
    const initial = 5 + 4 * difficulty(i, 0.5) + 8 + 6 * difficulty(i, 0.25)
    coarse += initial
    longest = Math.max(longest, initial)
    fine += 6 + 24 * Math.max(difficulty(i, 0.1), difficulty(i, 0.05))
  }
  // A pad may share orientation and broad search. Charge all fine work per
  // coordinate and keep the possible overlap separate for sensitivity checks.
  return { separate: coarse + fine, shareable: coarse - longest }
}

// Compare changes, not two independent noisy absolute scores. For squared
// error, the loss difference divided by twice the move's RMS is the signed
// distance to the indifference boundary (dB). This keeps discrimination
// noise comparable for filter settings, curved paths and linear sliders.
export function explore(taste: Taste, start: number[], dimensions: number, render: (p: number[]) => Curve,
  seed: number, c: Conditions, budget = probes, reverse = false) {
  const rand = rng(seed), n = start.length
  const sigma = c.judgment * (dimensions === 1 ? 1 : c.load)
  const bound = (x: number) => reverse ? 1 - Math.abs(1 - Math.abs(x % 2)) : clamp(x, 0, 1)
  let best = start, curve = render(best), cost = loss(taste, curve), used = 0
  function tryMove(x: number[]) {
    const next = render(x), value = loss(taste, next)
    let distance = 0
    for (let i = 0; i < curve.length; i++) distance += (next[i] - curve[i]) ** 2
    const noise = sigma * normal(rand) * 2 * Math.sqrt(distance / curve.length)
    if (value + noise < cost) { best = x; cost = value; curve = next }
    used++
  }
  // One common search heuristic, not a model fitted to human navigation.
  // Squares can move diagonally; charge those visits to the same budget.
  if (c.diagonal && dimensions > 1) {
    for (let i = 0; i < n; i += dimensions) {
      const origin = best
      for (let mask = 0; mask < 1 << dimensions; mask++) {
        const x = origin.slice()
        for (let j = 0; j < dimensions; j++) x[i + j] = bound(x[i + j] + (mask & 1 << j ? 0.27 : -0.27))
        tryMove(x)
      }
    }
  }
  // Visit every control at coarse resolution before revisiting at finer scales.
  // Budget is even. Rotate the first axis to avoid privileging bass or gain.
  const first = Math.floor(rand() * n), pairs = (budget * n - used) / 2
  for (let k = 0; k < pairs; k++) {
    const i = (first + k) % n, origin = best, step = 0.36 * 0.5 ** Math.floor(k / n)
    const polarity = rand() < 0.5 ? -1 : 1
    for (const sign of [polarity, -polarity]) {
      const x = origin.slice()
      x[i] = bound(x[i] + sign * step)
      tryMove(x)
    }
  }
  // Motor SD as a fraction of full parameter travel. Fine movement changes
  // pointer sensitivity only, not the number of chances to hear improvements.
  const jitter = rng(seed ^ 0x5af38ce1)
  return best.map(x => bound(x + normal(jitter) * c.motor / (c.zoom ? 4 : 1)))
}
