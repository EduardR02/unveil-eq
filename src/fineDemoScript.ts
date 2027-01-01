import { clamp } from './grid'
import { ramp } from './demoScript'

// The recorded demo on Fine tune: what it shows at each moment. As in Sweep, everything only depends on the time.
// Places run from 0 to 1 across the graph, gains are in dB, and a mark's strength goes from 0 (off) to 1.

/** Everything the demo says, in order. The last three are about sweep marks, so someone without any only gets the first. */
const texts = {
  range: 'Drag across the graph\nto hear just that part.',
  marks: 'These are the spots\nyou marked in the sweep.',
  music: 'With real music, some\nmight be a bit too much.',
  strength: 'Turn down just one,\nor all of them at once.',
}
const lines = [
  { from: 0, still: 3.6, text: texts.range },
  { from: 5.7, still: 7.5, text: texts.marks },
  { from: 8.5, still: 10.6, text: texts.music },
  { from: 11.7, still: 17, text: texts.strength },
]

/** The range that is dragged, and the marks: one peak and three dips, two of them inside the range. */
export const drag = { lo: 0.655, hi: 0.865 }
export const marks = [{ x: 0.615, db: 2.9 }, { x: 0.71, db: -3.4 }, { x: 0.805, db: -5.6 }, { x: 0.91, db: -3.9 }]
/** What the whole EQ does besides them. */
export const base = (x: number) => 1.5 * (1 - ramp(x, 0.03, 0.27)) + 0.3 * Math.sin(9 * x + 3.4) * ramp(x, 0.1, 0.5) * (1 - ramp(x, 0.5, 0.6))
export const bell = (x: number, at: number) => Math.exp(-(((x - at) / 0.03) ** 4))

// One goes first, then all of them in a wave from left to right. Full is the most and off the least, as in the app.
const one = 2, settled = 0.65
function strength(t: number, i: number) {
  const start = 14.2 + 0.16 * i
  const alone = i === one ? 1 - 0.92 * ramp(t, 12.3, 13.1) + 0.57 * ramp(t, 13.1, 13.9) : 1
  const low = alone + (0.1 - alone) * ramp(t, start, start + 0.9)
  return low + (settled - low) * ramp(t, start + 0.9, start + 1.9)
}

const beat = 0.5
function at(t: number) {
  const pulse = Math.exp(-5 * (((t - 8.5) % beat + beat) % beat))
  return {
    line: lines.findLastIndex(({ from }) => t >= from), t,
    /** 0 shows the graph with a range, 1 the one with the sweep marks. */
    review: ramp(t, 5.65, 6.05),
    /** How far everything outside the range is gone. */
    solo: ramp(t, 1.55, 1.95) * (1 - ramp(t, 4.15, 4.55)),
    window: ramp(t, 1.5, 1.6) * (1 - ramp(t, 5.5, 5.8)),
    edge: drag.lo + 0.017 + (drag.hi - drag.lo - 0.017) * ramp(t, 1.7, 3.1),
    /** The music stops while the marks are explained, because they come from a tone. */
    music: 1 - ramp(t, 5.3, 5.8) + ramp(t, 8.4, 9),
    dots: marks.map((_, i) => ramp(t, 5.8 + 0.09 * i, 6.15 + 0.09 * i) * (1 + 0.28 * pulse * ramp(t, 8.45, 8.5) * (1 - ramp(t, 11.3, 11.7)))),
    strengths: marks.map((_, i) => strength(t, i)),
    picked: t < 11.9 ? 0 : t < 13.95 ? 1 : marks.length,
    /** What the dots stood at, for comparison. */
    before: ramp(t, 11.9, 12.3),
    button: t >= 4.6 && t < 6,
    held: t >= 1.5 && t < 4.1 || t >= 5.45 && t < 5.65,
    hand: t >= 6 ? null : t < 4.6 ? { from: 'rest' as const, to: 'range' as const, go: ramp(t, 0.5, 1.3) } : { from: 'range' as const, to: 'button' as const, go: ramp(t, 4.65, 5.35) },
  }
}
export const isPicked = (i: number, picked: number) => picked === marks.length || picked === 1 && i === one

/** How loud the drawn music is at `x`: a kick on every beat, something above it in between, and a voice in the middle. */
export function level(x: number, t: number) {
  const since = (shift: number, every: number) => ((t + shift) % every + every) % every
  const kick = Math.exp(-6 * since(0, beat)), hat = Math.exp(-9 * since(beat / 2, beat / 2)), snare = Math.exp(-7 * since(beat, 2 * beat))
  const hump = (at: number, wide: number) => Math.exp(-(((x - at) / wide) ** 2))
  const texture = 0.5 + 0.2 * Math.sin(61 * x + 2.1 * t) + 0.17 * Math.sin(137 * x - 3.3 * t) + 0.13 * Math.sin(233 * x + 4.7 * t)
  const shape = (0.28 + 0.2 * kick) * hump(0.16, 0.13) + (0.25 + 0.08 * Math.sin(2.2 * t)) * hump(0.42, 0.2)
    + (0.2 + 0.16 * snare) * hump(0.66, 0.16) + (0.13 + 0.17 * hat) * hump(0.86, 0.14)
  return clamp(shape * (0.62 + 0.75 * texture), 0, 1) * ramp(x, 0, 0.05)
}

// For a moment the page stays as it is. The demo is already drawn then, too faint to see, which takes a new browser a while.
const lead = 0.6
/** `rest` is when everything but the music stands still. */
function cut(from: number, to: number, rest = to) {
  const length = to - from + lead, first = lines.findIndex(line => line.still > from)
  return {
    length,
    lines: lines.filter(line => line.still > from && line.still < rest)
      .map(({ from: start, still, text }) => ({ from: start > from ? start - from + lead : 0, still: still - from + lead, text })),
    moment(t: number) {
      const time = from + Math.max(0, t - lead), now = at(Math.min(time, rest))
      return { ...now, t: time, line: now.line - first, on: t >= lead, shown: Math.min(ramp(t, lead, lead + 0.35), 1 - ramp(t, length - 0.8, length)) }
    },
  }
}
/** All of it, or only one half: the range for someone without sweep marks, and the marks once they have some. */
export const scripts = { all: cut(0, 18.8), range: cut(0, 6.2, 4.6 - 1 / 60), marks: cut(6, 18.8) }
export type Part = keyof typeof scripts
