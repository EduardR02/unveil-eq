// The lines in SongStory. Low notes are at the left, high notes at the right, and up is louder.
// They are drawn to be read at a glance, not measured. One unit is the height of the picture.

/** When things happen, in seconds. */
export const songStoryTimes = { listener: 0.5, headphones: 3.7, move: 7.4, one: 11.1, any: 14.7, other: 19.7, more: 22.4, choose: 25.2, rest: 26.6 }
const T = songStoryTimes
/** From when to when anything but the sheets and records moves. */
export const moves = [[0, T.listener + 1.2], [T.headphones - 0.15, T.headphones + 1.5], [T.move, T.move + 2.4], [T.one - 0.2, T.one + 1.2],
  [T.any, T.any + 2.4], [T.other - 0.9, T.other + 1.2], [T.more, T.more + 1.2], [T.choose, T.choose + 0.9]] as const

export const ease = (t: number, a: number, b: number) => { const x = Math.min(1, Math.max(0, (t - a) / (b - a))); return x * x * x * (x * (6 * x - 15) + 10) }
export const mix = (a: number, b: number, p: number) => a + (b - a) * p

/** How much of the picture belongs to each of the two other headphones the harsh song is tried on. */
export function awayAt(t: number) {
  const first = ease(t, T.any, T.any + 0.6), second = ease(t, T.any + 1.8, T.any + 2.4), home = ease(t, T.other - 0.9, T.other - 0.3)
  return [first * (1 - second), second * (1 - home)]
}

export const steps = 150
export type Shape = Float32Array
const bump = (x: number, middle: number, width: number) => Math.exp(-0.5 * ((x - middle) / width) ** 2)
// All of them leave the headphones at the same point.
const shape = (up: (x: number) => number): Shape => Float32Array.from({ length: steps + 1 }, (_, i) => up(i / steps) * ease(i / steps, 0, 0.12))

/** What someone else likes. */
export const theirs = shape(x => 0.36 * bump(x, 0.16, 0.075) - 0.05 * bump(x, 0.47, 0.1) + 0.3 * bump(x, 0.8, 0.075))
/** What you like, and what your headphones sound like once they are set. */
export const you = shape(x => 0.07 * bump(x, 0.16, 0.08) + 0.25 * bump(x, 0.5, 0.11) + 0.05 * bump(x, 0.76, 0.05) - 0.16 * ease(x, 0.55, 1))
/** What these headphones add to the sound you like. */
export const sharp = shape(x => 0.34 * bump(x, 0.76, 0.075) + 0.12 * bump(x, 0.93, 0.05))
/** How two other headphones differ from yours. */
export const elsewhere = [
  shape(x => 0.12 * bump(x, 0.2, 0.08) - 0.1 * bump(x, 0.5, 0.09) + 0.06 * bump(x, 0.66, 0.04)),
  shape(x => -0.07 * bump(x, 0.18, 0.07) + 0.09 * bump(x, 0.36, 0.06) - 0.07 * bump(x, 0.6, 0.06) + 0.05 * bump(x, 0.9, 0.05)),
]
/** What each song adds: a harsh recording, a lot of bass, hardly any high notes. One thing each, so they can lie on top of each other. */
export const playlist = [
  { at: T.one, tone: 'pink', phase: 4, shape: shape(x => 0.42 * bump(x, 0.77, 0.03) + 0.16 * bump(x, 0.88, 0.022)) },
  { at: T.other, tone: 'balance', phase: 2, shape: shape(x => 0.24 * bump(x, 0.17, 0.075)) },
  { at: T.more, tone: 'balance', phase: 0, shape: shape(x => 0.05 * bump(x, 0.18, 0.08) - 0.26 * ease(x, 0.52, 0.8)) },
]

/** Earlier songs move up and get quieter. At the end all are alike. */
export function songsAt(t: number) {
  const all = ease(t, T.choose, T.choose + 0.9)
  return playlist.map(({ at }, i) => {
    let after = 0
    for (let j = i + 1; j < playlist.length; j++) after += ease(t, playlist[j].at, playlist[j].at + 0.8)
    return { after, level: mix(mix(1, 0.3, Math.min(1, after)), 0.8, all), amount: ease(t, at + 0.4, at + 1.2) }
  })
}
