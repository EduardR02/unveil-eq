import { diamondReference } from './diamond-reference'
import { clamp } from './grid'

// The recorded demo on Sweep: what it shows at each moment. Everything only depends on the time, so it is the same on
// every replay, and a still picture of any moment is just that moment. Places run from 0 to 1 along the wave.

/** Seconds from the first frame to the last. */
export const length = 21.6
/** The jump, and so the marked spot. It is narrow, and stands on the raised part after the gradual rise. */
export const spot = { lo: 0.62, hi: 0.71 }

/**
 * One sentence at a time. Each comes with one change, and then the picture waits until it has been read. `still` is the
 * moment that shows it best without movement.
 */
export const lines = [
  { from: 0, still: 1.6, text: 'The tone rises in pitch.' },
  { from: 2.3, still: 4.6, text: 'A gradual rise is normal.\nDon’t mark it.' },
  { from: 5.3, still: 6.6, text: 'The volume suddenly jumps here.' },
  { from: 7.5, still: 9.3, text: 'Hold “Mark\u00a0spot” until the jump ends.' },
  { from: 9.7, still: 10.5, text: 'Let go to hear the spot again.' },
  { from: 11.9, still: 13.3, text: 'Choose “Louder” if it sounded louder.' },
  { from: 13.9, still: 15.6, text: 'Unveil EQ turns that spot down.' },
  { from: 16.3, still: 19.3, text: 'Still too loud? Press “Stronger”.' },
]

export type Control = 'mark' | 'louder' | 'stronger'
const press: { from: number; to: number; on: Control }[] = [
  { from: 8.3, to: 9.6, on: 'mark' }, { from: 13.4, to: 13.65, on: 'louder' },
  { from: 17.5, to: 17.7, on: 'stronger' }, { from: 18.1, to: 18.3, on: 'stronger' },
]
export const smooth = (x: number) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t) }
export const ramp = (t: number, from: number, to: number) => smooth((t - from) / (to - from))

// It takes its time over the gradual rise and almost stands still at the jump, so there is time to read.
const path = [[0.3, 0], [2.3, 0.2], [4.6, 0.44], [5.2, 0.55], [5.6, 0.645], [8.3, 0.655], [9.6, spot.hi + 0.015], [9.8, spot.hi + 0.02]]
const slope = path.map((_, i) => {
  if (!i || i === path.length - 1) return i ? 0 : 0.1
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

/**
 * How loud the tone is at `x`, from 1 to 20 kHz. Good headphones rise towards 3 kHz and stay up for a while, as the
 * target does here. The slight wobble is normal too. Only the jump, at its present size, is not.
 */
export function loudness(x: number, jump: number) {
  const edge = 0.012, inside = smooth((x - spot.lo + edge) / edge / 2) * smooth((spot.hi + edge - x) / edge / 2)
  const normal = 0.1 + 0.0203 * (diamondReference(1000 * 20 ** x) - diamondReference(1000)) + 0.005 * (Math.sin(43 * x + 3) + 0.6 * Math.sin(79 * x + 1))
  return normal + 0.43 * jump * inside
}

const period = 1.5, loop = 9.7
export function moment(t: number) {
  const looping = t >= loop, since = (t - loop) % period / period, line = lines.findLastIndex(({ from }) => t >= from)
  return {
    line, looping, held: press.find(({ from, to }) => t >= from && t < to)?.on,
    /** Louder is the answer to a question, so it stays chosen. */
    answered: t >= 13.4,
    /** How far the loudness is drawn. Once the spot is even, the rest of the line shows that only the spot has changed. */
    drawn: looping ? spot.hi + 0.02 + (0.98 - spot.hi) * ramp(t, 18.5, 19.4) : pass(t),
    /** Where the tone is. */
    x: looping ? spot.lo - 0.02 + since * (spot.hi - spot.lo + 0.04) : pass(t),
    /** The band starts where the jump did, a little before the press, as it does in the real sweep. */
    marked: t < 8.3 ? 0 : Math.min(looping ? spot.hi : pass(t), spot.hi),
    jump: 1 - 0.5 * ramp(t, 14.1, 15.1) - 0.28 * ramp(t, 17.55, 17.95) - 0.22 * ramp(t, 18.15, 18.55),
    even: t >= 18.4,
    /** The buttons come with the sentence about them. The answer stays while the spot is turned down because of it. */
    controls: line === 3 ? 'mark' as const : line === 5 || line === 6 ? 'answer' as const : line === 7 ? 'strength' as const : '' as const,
    /** What the pointer is on its way to, and how far it has come. */
    aim: line < 3 ? null : line < 5 ? { to: 'mark' as const, go: ramp(t, 7.5, 8.15) } : line < 7 ? { to: 'louder' as const, go: ramp(t, 12.5, 13.2) } : { to: 'stronger' as const, go: ramp(t, 16.7, 17.3) },
    shown: Math.min(ramp(t, 0, 0.35), 1 - ramp(t, length - 0.7, length)),
  }
}
