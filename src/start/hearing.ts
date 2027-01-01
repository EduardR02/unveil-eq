import { clamp, hz, index, N, type Curve } from '../grid'

/** How one ear differs from the one the headphones were measured on. 0 is no difference, 1 a large one.
 * A larger outer ear moves its peaks and dips to lower frequencies, as in measured ears (Middlebrooks 1999).
 * The amounts are an illustration, not anyone's measurement. */
export type Hearing = { size: number; depth: number; rise: number }
export const artificialEar: Hearing = { size: 0, depth: 0, rise: 0 }

const smooth = (x: number) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t) }
const from = index(1700), full = index(7500), octaves = 0.42
// Bass and mids reach every ear about the same way.
const share = Float64Array.from({ length: N }, (_, i) => smooth((i - from) / (full - from)))
const hump = Float64Array.from({ length: N }, (_, i) => Math.exp(-0.5 * ((i - index(4300)) / 42) ** 2) * 3.4)

function blurred(curve: ArrayLike<number>, width: number) {
  const reach = Math.ceil(3 * width), out = new Float64Array(N)
  const kernel = Float64Array.from({ length: 2 * reach + 1 }, (_, k) => Math.exp(-0.5 * ((k - reach) / width) ** 2)), weight = kernel.reduce((a, b) => a + b)
  for (let i = 0; i < N; i++) {
    let sum = 0
    for (let k = -reach; k <= reach; k++) {
      const j = i + k
      sum += kernel[k + reach] * curve[j < 0 ? 0 : j >= N ? N - 1 : j]
    }
    out[i] = sum / weight
  }
  return out
}

/** A measurement, ready to be bent into what other ears would hear. */
export type Response = { line: Float64Array; trend: Float64Array }
export function response(curve: ArrayLike<number>, blur = 3.5): Response {
  // Large ears move what lies above 20 kHz into view. Nobody measured that, so the end is mirrored.
  const end = Math.floor(index(20000)) - 2, extended = (line: Float64Array) => Float64Array.from({ length: N + 60 }, (_, i) => line[i <= end ? i : 2 * end - i])
  return { line: extended(blurred(curve, blur)), trend: extended(blurred(curve, 46)) }
}

/** Some measurements drop off a cliff near 20 kHz. Let them level out instead of running off the page. */
export function levelled({ line, trend }: Response): Response {
  let floor = Infinity
  for (let i = Math.round(index(300)); i < index(12500); i++) floor = Math.min(floor, line[i])
  floor -= 1
  const soft = (db: number) => db > floor ? db : floor - 2.5 * (1 - Math.exp((db - floor) / 2.5))
  return { line: line.map(soft), trend: trend.map(soft) }
}

export function heardAt({ line, trend }: Response, i: number, { size, depth, rise }: Hearing) {
  const at = clamp(Math.round(i), 0, N - 1), w = share[at]
  if (!w) { const j = Math.floor(i), t = i - j; return line[j] + t * ((line[j + 1] ?? line[j]) - line[j]) }
  const p = clamp(i + 96 * octaves * size * w, 0, line.length - 1.001), j = Math.floor(p), t = p - j
  const value = line[j] + t * (line[j + 1] - line[j]), middle = trend[j]
  return middle + (value - middle) * (1 + 0.42 * depth * w) + rise * hump[at]
}

/** Where this ear hears a peak that was measured at `i`. */
export function movedTo(i: number, { size }: Hearing) {
  let at = i
  for (let n = 0; n < 12; n++) at = i - 96 * octaves * size * share[clamp(Math.round(at), 0, N - 1)]
  return at
}

/** The strongest peak above 5 kHz that stands out from both sides. */
export function treblePeak({ line }: Response) {
  let best = -1, most = 0
  for (let i = Math.round(index(5000)); i < index(15500); i++) {
    if (line[i] <= line[i - 1] || line[i] < line[i + 1]) continue
    const side = (step: number) => { let drop = 0; for (let k = 1; k <= 52 && line[i + k * step] <= line[i]; k++) drop = Math.max(drop, line[i] - line[i + k * step]); return drop }
    const by = Math.min(side(-1), side(1))
    if (by > most) { most = by; best = i }
  }
  return best
}

/** A theme color (always #rrggbb) at `alpha`. */
export const faded = (hex: string, alpha: number) => `${hex}${Math.round(255 * clamp(alpha, 0, 1)).toString(16).padStart(2, '0')}`

// ---- Drawing ---------------------------------------------------------------------------------

export type Place = { x0: number; x1: number; low: number; y: number; perDb: number }
export const xOf = ({ x0, x1, low }: Place, i: number) => x0 + (x1 - x0) * Math.log2(hz(i) / low) / Math.log2(20000 / low)
const lastBin = index(20000)

type Pen = Pick<CanvasRenderingContext2D, 'moveTo' | 'lineTo' | 'arcTo'>

type Points = { count: number; x: Float64Array; at: Float64Array; near: Int32Array }
const places = new WeakMap<Place, Map<number, Points>>()
/** Where a line's points are. They stay the same for as long as the plot does, so work them out once. */
function pointsOf(place: Place, first: number, step: number) {
  let known = places.get(place)
  if (!known) places.set(place, known = new Map())
  const key = first * 16 + step
  let points = known.get(key)
  if (!points) {
    const at = [first]
    while (at[at.length - 1] < lastBin) at.push(Math.min(lastBin, at[at.length - 1] + step))
    known.set(key, points = { count: at.length, x: Float64Array.from(at, i => xOf(place, i)), at: Float64Array.from(at), near: Int32Array.from(at, i => clamp(Math.round(i), 0, N - 1)) })
  }
  return points
}

/** One line across the plot, through what this ear hears. Wide steps where it is nearly flat, fine ones in the treble.
 * The same as heardAt for every point, without a call for each: this runs a few thousand times a frame. */
export function trace(path: Pen, place: Place, { line, trend }: Response, { size, depth, rise }: Hearing, first = index(place.low), step = 3, fresh = true) {
  const { count, x, at, near } = pointsOf(place, first, step), { y, perDb } = place, moved = 96 * octaves * size, end = line.length - 1.001
  for (let n = 0; n < count; n++) {
    const i = at[n], w = share[near[n]]
    let db: number
    if (w) {
      const p = i + moved * w, q = p < 0 ? 0 : p > end ? end : p, j = q | 0, middle = trend[j]
      db = middle + (line[j] + (q - j) * (line[j + 1] - line[j]) - middle) * (1 + 0.42 * depth * w) + rise * hump[near[n]]
    } else {
      const j = i | 0
      db = line[j] + (i - j) * (line[j + 1] - line[j])
    }
    if (n || !fresh) path.lineTo(x[n], y - perDb * db)
    else path.moveTo(x[n], y - perDb * db)
  }
}

// Continuous in `u`, so neighboring lines belong to similar ears and together form a sheet.
export function anyEar(u: number, spread: number): Hearing {
  return { size: spread * 0.95 * (2 * u - 1), depth: spread * 0.55 * Math.sin(2 * Math.PI * u), rise: spread * 0.75 * Math.sin(Math.PI * (1.5 * u - 0.6)) }
}
export const splits = Math.floor(from)

/** One texel per frequency bin. Keep the same curve extension and ear weights as the canvas pen. */
export function earSamples({ line, trend }: Response) {
  const values = new Float32Array(line.length * 4)
  for (let i = 0; i < line.length; i++) {
    values[i * 4] = line[i]
    values[i * 4 + 1] = trend[i]
    values[i * 4 + 2] = share[i] ?? 1
    values[i * 4 + 3] = hump[i] ?? 0
  }
  return values
}

/** The sheet at rest never quite stops. Like an accordion it closes a little and opens again, and its folds follow
 * one after another. `rest` is in seconds and begins without a jump. */
function folded(u: number, spread: number, rest: number) {
  const turn = 2 * Math.PI * rest / 7, on = smooth(rest / 3)
  return anyEar(u + 0.03 * on * Math.sin(2 * Math.PI * u - turn), spread * (1 - 0.1 * (1 - Math.cos(turn))))
}

/** Many ears at once. They agree up to about 2 kHz and part above it. */
export function paintEars(ctx: CanvasRenderingContext2D, place: Place, data: Response, spread: number, alpha: number, rest: number, color: string | CanvasGradient, count = 30) {
  if (alpha <= 0) return
  ctx.strokeStyle = color
  const outer = [0, 1]
  for (let i = -outer.length; i < count; i++) {
    const u = i < 0 ? outer[-1 - i] : i / count
    const ear = folded(u, spread, rest)
    ctx.beginPath()
    trace(ctx, place, data, ear, splits, 3.5)
    ctx.lineWidth = i < 0 ? 1.5 : 1.05
    ctx.globalAlpha = alpha * (i < 0 ? 0.85 : 0.44 + 0.38 * Math.abs(2 * u - 1))
    ctx.stroke()
  }
  ctx.globalAlpha = 1
}

const gradients = new WeakMap<Place, Record<string, { key: string; gradient: CanvasGradient }>>()
/** A gradient belongs to its plot. Make it again only when its colors change. */
export function kept(place: Place, name: string, key: string, make: () => CanvasGradient) {
  let all = gradients.get(place)
  if (!all) gradients.set(place, all = {})
  if (all[name]?.key !== key) all[name] = { key, gradient: make() }
  return all[name].gradient
}

/** The ribbon's own colors along the treble, running out at the end of the line. */
export function earColors(ctx: CanvasRenderingContext2D, place: Place, token: (name: string) => string, width: number) {
  return kept(place, 'ears', token('--r2') + token('--r7') + width, () => {
    const a = xOf(place, splits), end = Math.min(width, place.x1), color = ctx.createLinearGradient(a, 0, end, 0)
    color.addColorStop(0, token('--r2'))
    color.addColorStop(0.3, token('--r4'))
    color.addColorStop(0.5, token('--r5'))
    color.addColorStop(0.68, token('--r6'))
    color.addColorStop(0.84, token('--r7'))
    color.addColorStop(1, faded(token('--r7'), 0))
    return color
  })
}

/** The line from where the sound leaves, through everything this ear hears. On narrow pages it first runs back and down to its own row. */
export function traceFrom(ctx: Pen, from: { x: number; y: number }, place: Place, data: Response, hearing: Hearing, turn: boolean) {
  const first = index(place.low), y = place.y - place.perDb * heardAt(data, first, hearing)
  ctx.moveTo(from.x, from.y)
  if (turn) {
    ctx.arcTo(12, from.y, 12, y, 15)
    ctx.arcTo(12, y, place.x0, y, 15)
  }
  trace(ctx, place, data, hearing, first, 3, false)
}

// The tip advances every frame but the measurement underneath it hasn't moved.
const strokes = new WeakMap<Place, { from: { x: number; y: number }; data: Response; hearing: Hearing; turn: boolean; length: number; path?: Path2D }>()
function measuredStroke(place: Place, from: { x: number; y: number }, data: Response, hearing: Hearing, turn: boolean) {
  const prior = strokes.get(place)
  if (prior && prior.data === data && prior.hearing === hearing && prior.turn === turn && prior.from.x === from.x && prior.from.y === from.y) return prior
  let length = 0, x = 0, y = 0
  const lineTo = (a: number, b: number) => { length += Math.hypot(a - x, b - y); x = a; y = b }
  traceFrom({
    moveTo(a, b) { x = a; y = b },
    lineTo,
    arcTo(a, b, c, d, r) { // a right angle
      lineTo(a - r * Math.sign(a - x), b - r * Math.sign(b - y))
      length += r * Math.PI / 2
      x = a + r * Math.sign(c - a)
      y = b + r * Math.sign(d - b)
    },
  }, from, place, data, hearing, turn)
  const path = typeof Path2D === 'undefined' ? undefined : new Path2D()
  if (path) traceFrom(path, from, place, data, hearing, turn)
  const stroke = { from, data, hearing, turn, length, path }
  strokes.set(place, stroke)
  return stroke
}

/** The same line drawn up to `part` of its real length, so that the pen never jumps. */
export function strokeFrom(ctx: CanvasRenderingContext2D, from: { x: number; y: number }, place: Place, data: Response, hearing: Hearing, turn: boolean, part: number) {
  if (part <= 0) return
  const stroke = part < 1 ? measuredStroke(place, from, data, hearing, turn) : undefined
  if (stroke) ctx.setLineDash([stroke.length * part, 1e5])
  if (stroke?.path) ctx.stroke(stroke.path)
  else {
    ctx.beginPath()
    traceFrom(ctx, from, place, data, hearing, turn)
    ctx.stroke()
  }
  if (stroke) ctx.setLineDash([])
}

/** The line's ink. `open` dissolves its treble, where nobody has asked your ears yet. */
export function lineInk(ctx: CanvasRenderingContext2D, place: Place, color: string, open: number) {
  if (!open) return color
  return kept(place, 'ink', color + open, () => {
    const split = xOf(place, splits), ink = ctx.createLinearGradient(split, 0, place.x1, 0)
    ink.addColorStop(0, color)
    ink.addColorStop(0.24, faded(color, 1 - open))
    ink.addColorStop(0.8, faded(color, 1 - open))
    ink.addColorStop(1, faded(color, 1 - Math.min(1, 2 * open)))
    return ink
  })
}

export type { Curve }
