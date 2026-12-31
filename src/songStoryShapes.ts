// The lines in SongStory. Low notes are at the left, high notes at the right, and up is louder.
// They are drawn to be read at a glance, not measured. One unit is the height of the picture.

/** When things happen, in seconds. */
export const songStoryTimes = { listener: 1.1, headphones: 3.7, move: 5.6, first: 7.1, second: 9.1, all: 11.1, rest: 12.4 }

export const ease = (t: number, a: number, b: number) => { const x = Math.min(1, Math.max(0, (t - a) / (b - a))); return x * x * x * (x * (6 * x - 15) + 10) }
export const mix = (a: number, b: number, p: number) => a + (b - a) * p

export const steps = 150
export type Shape = Float32Array
const bump = (x: number, middle: number, width: number) => Math.exp(-0.5 * ((x - middle) / width) ** 2)
// All of them leave the headphones at the same point.
const shape = (up: (x: number) => number): Shape => Float32Array.from({ length: steps + 1 }, (_, i) => up(i / steps) * ease(i / steps, 0, 0.12))

/** What the two listeners like: more bass, and softer high notes. The second one turns into `you`. */
export const bassy = shape(x => 0.5 * bump(x, 0.16, 0.075) + 0.03 * bump(x, 0.6, 0.1))
export const softer = shape(x => 0.04 * bump(x, 0.4, 0.12) - 0.34 * ease(x, 0.5, 0.92))
export const you = shape(x => 0.07 * bump(x, 0.16, 0.08) + 0.25 * bump(x, 0.5, 0.11) + 0.05 * bump(x, 0.76, 0.05) - 0.16 * ease(x, 0.55, 1))
/** What these headphones add to the sound you like. */
export const sharp = shape(x => 0.34 * bump(x, 0.76, 0.075) + 0.12 * bump(x, 0.93, 0.05))
/** What each song adds: hardly any high notes, a bit of everything, a harsh recording. */
export const songs = [
  shape(x => 0.13 * bump(x, 0.18, 0.09) - 0.06 * bump(x, 0.45, 0.07) - 0.24 * ease(x, 0.52, 0.8)),
  shape(x => -0.1 * bump(x, 0.18, 0.09) + 0.13 * bump(x, 0.36, 0.07) - 0.08 * bump(x, 0.62, 0.05) + 0.08 * bump(x, 0.9, 0.05)),
  shape(x => 0.05 * bump(x, 0.26, 0.07) - 0.04 * bump(x, 0.6, 0.05) + 0.42 * bump(x, 0.77, 0.03) + 0.16 * bump(x, 0.88, 0.022)),
]
