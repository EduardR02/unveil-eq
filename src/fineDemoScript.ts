import { clamp } from './grid'
import { ramp } from './demoScript'

// The recorded demo on Fine tune: what it shows at each moment. As in Sweep, everything only depends on the time.
// Places run from 0 to 1 across the graph, gains are in dB, and a mark's strength goes from 0 (off) to 1.
// It has two chapters, one for each view of the step. The sweep marks come first, because they matter most, and the range
// comes last, so the demo ends where the person is.

/** Everything the demo says, and what its two lines are called. */
const texts = {
  ears: 'Some peaks and dips\ncome from your own ears.',
  sweep: 'The sweep can’t tell which,\nso it flattens those too.',
  natural: 'Find them with music and turn them\ndown until it sounds natural.',
  range: 'Drag across the graph\nto hear just that part.',
  adjust: 'Once you find what sounds off,\npress “Adjust” to change it.',
}
export const names = { heard: 'What you hear', correction: 'Sweep corrections' }
/** When the second chapter begins, and the whole demo ends. */
const second = 13.5, end = 22.1
const lines = [
  { from: 0, still: 3.4, text: texts.ears },
  { from: 4.1, still: 6.8, text: texts.sweep },
  { from: 7.8, still: 12, text: texts.natural },
  { from: second, still: second + 1.5, text: texts.range },
  { from: second + 4.5, still: second + 7.4, text: texts.adjust },
]

/** What the sweep corrects. Two of them are the person's own, and get turned down together. */
export const marks = [{ x: 0.615, db: 2.9, own: true }, { x: 0.71, db: -3.2 }, { x: 0.805, db: -5, own: true }, { x: 0.91, db: -3.7 }]
export const bell = (x: number, at: number) => Math.exp(-(((x - at) / 0.03) ** 4))
/** What the whole EQ does besides them. */
export const base = (x: number) => 1.5 * (1 - ramp(x, 0.03, 0.27)) + 0.3 * Math.sin(9 * x + 3.4) * ramp(x, 0.1, 0.5) * (1 - ramp(x, 0.5, 0.6))
export const kept = 0.2
function strength(t: number, i: number) {
  const late = 0.07 * i, full = ramp(t, 4.6 + late, 5.6 + late)
  return marks[i].own ? full - 0.9 * ramp(t, 9.5 + late, 10.3 + late) + (kept - 0.1) * ramp(t, 10.4 + late, 11.1 + late) : full
}

/** A way through points at given times that only stands still where it turns around, like a hand that knows where it goes. */
function flow(points: [t: number, x: number][]) {
  const slope = points.map((_, i) => {
    if (!i || i === points.length - 1) return 0
    const [a, b, c] = points.slice(i - 1, i + 2), before = (b[1] - a[1]) / (b[0] - a[0]), after = (c[1] - b[1]) / (c[0] - b[0])
    return before * after > 0 ? 2 * before * after / (before + after) : 0
  })
  return (t: number) => {
    const i = points.findIndex(([at]) => t < at)
    if (i <= 0) return points[i ? points.length - 1 : 0][1]
    const [[t0, x0], [t1, x1]] = [points[i - 1], points[i]], d = t1 - t0, q = (t - t0) / d, r = 1 - q
    return x0 * r*r*(1 + 2*q) + slope[i - 1] * d * q*r*r + x1 * q*q*(3 - 2*q) - slope[i] * d * q*q*r
  }
}

// The hand opens a range, makes it wider and narrower, and takes it across the graph and back by its top handle.
// It stops where something sticks out of the music, from 1.8 to 4 kHz, and presses Adjust.
const lo = 0.63, hi = 0.745, grab = second + 2.6, letGo = second + 4.4
const across: [number, number][] = [[0.7, lo], [1.25, 0.84], [1.5, 0.885], [2.05, hi], [2.6, (lo + hi) / 2], [3.4, 0.2], [4.4, 0.707]]
  .map(([t, x]) => [second + t, x])
const along = flow(across)
function range(t: number) {
  if (t < second + 2.05) return { lo, hi: Math.max(lo + 0.017, along(t)) }
  const by = along(clamp(t, grab, letGo)) - (lo + hi) / 2
  return { lo: lo + by, hi: hi + by }
}

export const odd = 0.707
/** What Adjust changes there, in dB. */
export const change = (x: number) => -2.6 * Math.exp(-(((x - odd) / 0.036) ** 2))

export type Spot = [x: number, y: number]
/** Where the hand goes, given the places of the buttons and the height of the top handle. `alone` is the second chapter without the first. */
export function hand({ review, range, adjust, handle }: { review: Spot; range: Spot; adjust: Spot; handle: number }, alone: boolean) {
  const dot = (i: number): Spot => [marks[i].x + 0.004, 0.52 - marks[i].db / 16]
  const way = (points: [number, Spot][]) => {
    const x = flow(points.map(([t, at]) => [t, at[0]])), y = flow(points.map(([t, at]) => [t, at[1]]))
    return (t: number): Spot => [x(t), y(t)]
  }
  const first = way([[0.05, [0.86, 0.95]], [0.65, review], [0.85, review], [1.4, [review[0] + 0.05, 0.9]]])
  const pick = way([[7.9, [0.5, 0.92]], [8.6, dot(0)], [8.72, dot(0)], [9.15, dot(2)], [9.27, dot(2)], [9.9, [0.85, 0.94]]])
  const from: [number, Spot][] = alone ? [[second + 0.05, [0.88, 0.92]]] : [[12.8, [0.8, 0.94]], [13.4, range], [13.55, range]]
  const turn = way([...from, [second + 0.7, [lo, 0.6]]])
  const height = flow([[second + 0.7, 0.6], [second + 1.5, 0.57], [grab, handle], [letGo, handle]])
  const leave = way([[letGo, [odd, handle]], [second + 4.9, [0.635, 0.45]], [second + 5.35, adjust], [second + 5.65, adjust], [second + 6.4, [adjust[0] + 0.07, 0.95]]])
  return (t: number): Spot => t < 5 ? first(t) : t < 12 ? pick(t) : t < second + 0.7 ? turn(t) : t < letGo ? [along(t), height(t)] : leave(t)
}
const pressed = [[0.66, 0.84], [8.58, 8.74], [9.13, 9.29], [13.4, 13.56], [second + 0.72, second + 2.05], [grab, letGo], [second + 5.42, second + 5.6]]

const beat = 0.5
function at(t: number, chapters: Part) {
  const pulse = Math.exp(-5 * (((t - 7.9) % beat + beat) % beat)), switches = chapters === 'all'
  const drags = (from: number, to: number) => ramp(t, from, from + 0.18) * (1 - ramp(t, to, to + 0.22))
  return {
    t, alone: chapters === 'range', ...range(t),
    line: lines.findLastIndex(({ from }) => t >= from),
    /** 0 shows the graph with a range, 1 the one with the sweep marks. */
    review: ramp(t, 0.7, 1) * (1 - ramp(t, second, second + 0.3)),
    /** How far everything outside the range is gone. */
    solo: drags(second + 0.74, second + 2.05) + drags(grab, letGo),
    window: ramp(t, second + 0.7, second + 0.8),
    music: ramp(t, 7.8, 8.3),
    /** What sticks out comes while the range is elsewhere, so it is found there. Adjusting goes a little too far and back. */
    odd: t > second + 3.2 ? 1 : 0,
    adjusted: 1.3 * ramp(t, second + 5.7, second + 6.4) - 0.3 * ramp(t, second + 6.5, second + 7),
    adjust: t >= second + 4.5 && t < second + 6.3,
    /** The peaks and dips rise, and two of them get an ear. */
    heard: marks.map((_, i) => ramp(t, 1 + 0.08 * i, 1.6 + 0.08 * i)),
    ears: marks.map(({ own }, i) => own ? ramp(t, 1.7 + 0.12 * i, 2 + 0.12 * i) : 0),
    correction: ramp(t, 4.2, 4.6),
    dots: marks.map((_, i) => ramp(t, 4.4 + 0.07 * i, 4.75 + 0.07 * i) * (1 + 0.25 * pulse * ramp(t, 7.9, 7.95) * (1 - ramp(t, 9, 9.4)))),
    strengths: marks.map((_, i) => strength(t, i)),
    picked: marks.map(({ own }, i) => !!own && t >= (i ? 9.15 : 8.6)),
    /** What the marks stood at, for comparison. */
    before: ramp(t, 9.3, 9.6),
    names: ramp(t, 1.5, 1.8) * (switches ? 1 - ramp(t, 12.2, 12.5) : 1),
    buttons: t < 1.4 || switches && t >= 12.5 && t < second + 0.6,
    open: t >= 0.7 && t < second ? 'review' as const : 'range' as const,
    held: pressed.some(([from, to]) => t >= from && t < to),
    hand: t < 1.15 || t >= 7.95 && t < 9.75 || t >= 12.85 && t < second + 6,
  }
}

/** How loud the drawn music is at `x`: a kick on every beat, something above it in between, a voice in the middle, and what `sticks` out. */
export function level(x: number, t: number, sticks: number) {
  const since = (shift: number, every: number) => ((t + shift) % every + every) % every
  const kick = Math.exp(-6 * since(0, beat)), hat = Math.exp(-9 * since(beat / 2, beat / 2)), snare = Math.exp(-7 * since(beat, 2 * beat))
  const hump = (at: number, wide: number) => Math.exp(-(((x - at) / wide) ** 2))
  const texture = 0.5 + 0.2 * Math.sin(61 * x + 2.1 * t) + 0.17 * Math.sin(137 * x - 3.3 * t) + 0.13 * Math.sin(233 * x + 4.7 * t)
  const shape = (0.28 + 0.2 * kick) * hump(0.16, 0.13) + (0.25 + 0.08 * Math.sin(2.2 * t)) * hump(0.42, 0.2)
    + (0.2 + 0.16 * snare) * hump(0.66, 0.16) + (0.13 + 0.17 * hat) * hump(0.86, 0.14)
    + sticks * (0.34 + 0.07 * snare) * hump(odd, 0.02)
  return clamp(shape * (0.62 + 0.75 * texture), 0, 1) * ramp(x, 0, 0.05)
}

/** Both chapters, or only one: the range for someone without sweep marks, and the marks once they have some. */
export type Part = 'all' | 'marks' | 'range'
/** `rest` is when everything but the music stands still. */
function cut(chapters: Part, from: number, to: number, rest = to) {
  const length = to - from, first = lines.findIndex(line => line.still > from)
  return {
    length,
    lines: lines.filter(line => line.still > from && line.still < rest).map(line => ({ ...line, from: line.from - from, still: line.still - from })),
    moment(t: number) {
      const now = at(Math.min(t + from, rest), chapters)
      return { ...now, t: t + from, on: t > 0, line: now.line - first, shown: Math.min(ramp(t, 0, 0.25), 1 - ramp(t, length - 0.7, length)) }
    },
  }
}
export const scripts = { all: cut('all', 0, end), marks: cut('marks', 0, 13.8, 12.4), range: cut('range', second, end) }
