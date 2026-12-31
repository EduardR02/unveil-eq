import { clamp } from './grid'

// The recorded demo on Sweep: what it shows at each moment. Everything only depends on the time, so it is the same on
// every replay, and a still picture of any moment is just that moment. Places run from 0 to 1 along the wave.

/** Seconds from the first frame to the last. */
export const length = 12
/** The jump, and so the marked spot. */
export const spot = { lo: 0.51, hi: 0.66 }

/** One sentence at a time. `still` is the moment that shows it best without movement. */
export const lines = [
  { from: 0, still: 1.7, text: 'The tone goes from low to high.' },
  { from: 2.6, still: 3.4, text: 'Here it suddenly gets louder.' },
  { from: 3.8, still: 5.1, text: 'Hold Mark spot through the jump.' },
  { from: 5.8, still: 6.6, text: 'Let go. The spot repeats.' },
  { from: 7.8, still: 8.7, text: 'This spot is louder than both sides.' },
  { from: 9.4, still: 11.4, text: 'Adjust until the spot matches both sides.' },
]

export type Control = 'mark' | 'louder' | 'stronger'
const press: { from: number; to: number; on: Control }[] = [
  { from: 3.8, to: 5.8, on: 'mark' }, { from: 8.4, to: 8.6, on: 'louder' },
  { from: 9.9, to: 10.1, on: 'stronger' }, { from: 10.7, to: 10.9, on: 'stronger' },
]
const smooth = (x: number) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t) }
const ramp = (t: number, from: number, to: number) => smooth((t - from) / (to - from))

// It slows down at the jump, so there is time to read.
const path = [[0.4, 0], [2.8, spot.lo + 0.015], [3.8, 0.548], [5.8, spot.hi + 0.02]]
const slope = path.map((_, i) => {
  if (!i || i === path.length - 1) return i ? 0.055 : 0.12
  const [a, b, c] = path.slice(i - 1, i + 2), left = (b[1] - a[1]) / (b[0] - a[0]), right = (c[1] - b[1]) / (c[0] - b[0])
  return 2 * left * right / (left + right)
})
function pass(t: number) {
  if (t <= path[0][0]) return 0
  const i = path.findIndex(([end], n) => n && t < end)
  if (i < 0) return path[path.length - 1][1]
  const [[t0, x0], [t1, x1]] = [path[i - 1], path[i]], d = t1 - t0, q = (t - t0) / d, r = 1 - q
  return x0 * r*r*(1 + 2*q) + slope[i - 1] * d * q*r*r + x1 * q*q*(3 - 2*q) - slope[i] * d * q*q*r
}

/** How loud the tone is at `x`: a natural slow rise, and the jump at its present size. */
export function loudness(x: number, jump: number) {
  const edge = 0.014, inside = smooth((x - spot.lo + edge) / edge / 2) * smooth((spot.hi + edge - x) / edge / 2)
  return 0.2 + 0.09 * Math.exp(-(((x - 0.3) / 0.13) ** 2)) + 0.5 * jump * inside
}

const period = 1.05
export function moment(t: number) {
  const looping = t >= 5.8, since = (t - 5.8) % period / period
  const line = lines.findLastIndex(({ from }) => t >= from)
  const held = press.find(({ from, to }) => t >= from && t < to)?.on
  return {
    line: Math.max(0, line), held, looping,
    /** Louder stays chosen after its press. */
    answered: t >= 8.4,
    /** Where the tone is, and how far it has drawn the loudness. */
    x: looping ? spot.lo - 0.02 + since * (spot.hi - spot.lo + 0.04) : pass(t),
    /** The band starts where the jump did, a little before the press, as it does in the real sweep. */
    marked: t < 3.8 ? 0 : t < 5.8 ? Math.min(pass(t), spot.hi) : spot.hi,
    jump: 1 - 0.45 * ramp(t, 8.45, 8.85) - 0.3 * ramp(t, 9.95, 10.3) - 0.25 * ramp(t, 10.75, 11.1),
    even: ramp(t, 10.8, 11.2),
    controls: t < 6.2 ? 'mark' as const : t < 9.2 ? 'answer' as const : 'strength' as const,
    /** What the pointer is on its way to, and how far it has come. */
    aim: t < 6.2 ? { to: 'mark' as const, go: ramp(t, 2.7, 3.6) } : t < 9.2 ? { to: 'louder' as const, go: ramp(t, 7.5, 8.2) } : { to: 'stronger' as const, go: ramp(t, 9.3, 9.8) },
    shown: Math.min(ramp(t, 0, 0.35), 1 - ramp(t, length - 0.35, length)),
  }
}
