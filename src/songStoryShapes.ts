// The lines in SongStory. Low notes are at the left, high notes at the right, and up is louder.
// They are drawn to be read at a glance, not measured. One unit is the height of the picture.

/** When things happen, in seconds. */
export const songStoryTimes = { listener: 0.5, headphones: 4, move: 7.4, first: 10.9, second: 14.2, all: 17.5, rest: 21 }

export const ease = (t: number, a: number, b: number) => { const x = Math.min(1, Math.max(0, (t - a) / (b - a))); return x * x * x * (x * (6 * x - 15) + 10) }
export const mix = (a: number, b: number, p: number) => a + (b - a) * p

export const steps = 150
export type Shape = Float32Array
const bump = (x: number, middle: number, width: number) => Math.exp(-0.5 * ((x - middle) / width) ** 2)
// All of them leave the headphones at the same point.
const shape = (up: (x: number) => number): Shape => Float32Array.from({ length: steps + 1 }, (_, i) => up(i / steps) * ease(i / steps, 0, 0.12))

/** What the two listeners like. The second one turns into `you`. */
export const moreBass = shape(x => 0.5 * bump(x, 0.17, 0.08) + 0.04 * bump(x, 0.6, 0.1))
export const lessBass = shape(x => -0.2 * bump(x, 0.17, 0.08) + 0.04 * bump(x, 0.6, 0.1))
export const you = shape(x => 0.07 * bump(x, 0.16, 0.08) + 0.25 * bump(x, 0.5, 0.11) + 0.05 * bump(x, 0.76, 0.05) - 0.16 * ease(x, 0.55, 1))
/** What these headphones add to the sound you like. */
export const sharp = shape(x => 0.34 * bump(x, 0.76, 0.075) + 0.12 * bump(x, 0.93, 0.05))
/** What each song adds: hardly any high notes, a lot of bass, a harsh recording. One thing each, so they can lie on top of each other. */
export const songs = [
  shape(x => 0.05 * bump(x, 0.18, 0.08) - 0.26 * ease(x, 0.52, 0.8)),
  shape(x => 0.24 * bump(x, 0.17, 0.075)),
  shape(x => 0.42 * bump(x, 0.77, 0.03) + 0.16 * bump(x, 0.88, 0.022)),
]
