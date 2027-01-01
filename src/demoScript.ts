import { clamp } from './grid'

// The recorded demo on Sweep: what it shows at each moment. Everything only depends on the time, so it is the same on
// every replay, and a still picture of any moment is just that moment. Places run from 0 to 1 along the wave.

/** Seconds from the first frame to the last. */
export const length = 18.8
/** The jump, and so the marked spot. */
export const spot = { lo: 0.6, hi: 0.75 }

/**
 * One sentence at a time. Each comes with one change, and then the picture waits until it has been read. `still` is the
 * moment that shows it best without movement.
 */
export const lines = [
  { from: 0, still: 2.2, text: 'The tone rises in pitch.' },
  { from: 2.6, still: 4, text: 'The volume suddenly jumps here.' },
  { from: 4.9, still: 6.8, text: 'Hold “Mark\u00a0spot” until the jump ends.' },
  { from: 7.3, still: 8.1, text: 'Let go to hear the spot again.' },
  { from: 9.6, still: 11, text: 'Choose “Louder” if it sounded louder.' },
  { from: 11.8, still: 13.5, text: 'Unveil EQ turns that spot down.' },
  { from: 14.4, still: 17.5, text: 'Still too loud? Press “Stronger”.' },
]

export type Control = 'mark' | 'louder' | 'stronger'
const press: { from: number; to: number; on: Control }[] = [
  { from: 5.7, to: 7.2, on: 'mark' }, { from: 11.2, to: 11.45, on: 'louder' },
  { from: 15.7, to: 15.9, on: 'stronger' }, { from: 16.4, to: 16.6, on: 'stronger' },
]
const smooth = (x: number) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t) }
const ramp = (t: number, from: number, to: number) => smooth((t - from) / (to - from))

// At the jump it almost stands still, so there is time to read.
const path = [[0.4, 0], [2.2, 0.5], [2.9, 0.625], [5.7, 0.645], [7.2, spot.hi + 0.015], [7.4, spot.hi + 0.02]]
const slope = path.map((_, i) => {
  if (!i || i === path.length - 1) return i ? 0 : 0.15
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

const period = 1.6
export function moment(t: number) {
  const looping = t >= 7.3, since = (t - 7.3) % period / period, line = lines.findLastIndex(({ from }) => t >= from)
  return {
    line, looping, held: press.find(({ from, to }) => t >= from && t < to)?.on,
    /** Louder is the answer to a question, so it stays chosen. */
    answered: t >= 11.2,
    /** Where the tone is, and how far it has drawn the loudness. */
    x: looping ? spot.lo - 0.02 + since * (spot.hi - spot.lo + 0.04) : pass(t),
    /** The band starts where the jump did, a little before the press, as it does in the real sweep. */
    marked: t < 5.7 ? 0 : Math.min(looping ? spot.hi : pass(t), spot.hi),
    jump: 1 - 0.5 * ramp(t, 12, 13) - 0.28 * ramp(t, 15.75, 16.15) - 0.22 * ramp(t, 16.45, 16.85),
    even: t > 16.75,
    /** The buttons come with the sentence about them. The answer stays while the spot is turned down because of it. */
    controls: line === 2 ? 'mark' as const : line === 4 || line === 5 ? 'answer' as const : line === 6 ? 'strength' as const : '' as const,
    /** What the pointer is on its way to, and how far it has come. */
    aim: line < 2 ? null : line < 4 ? { to: 'mark' as const, go: ramp(t, 4.9, 5.55) } : line < 6 ? { to: 'louder' as const, go: ramp(t, 10.3, 11) } : { to: 'stronger' as const, go: ramp(t, 14.9, 15.5) },
    shown: Math.min(ramp(t, 0, 0.35), 1 - ramp(t, length - 0.35, length)),
  }
}
