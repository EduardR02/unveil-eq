import { clamp, index } from '../grid'
import { anyEar, artificialEar, heardAt, splits, type Hearing, type Place, type Response } from './hearing'

/** The drawing of the headphones and the ear in EarStory, in its own units. The line leaves at the canal. */
export const art = { left: 0, top: -72, width: 520, height: 400, canal: { x: 100, y: 185 } }

/** The highest and lowest point of everything any ear hears, and these `ears` too. At rest the outer ones go a little beyond 0 and 1. */
export function reachOf(data: Response, ears: Hearing[] = []) {
  let high = -Infinity, low = Infinity
  for (const ear of [artificialEar, ...Array.from({ length: 28 }, (_, k) => anyEar(k / 25 - 0.04, 1)), ...ears]) {
    for (let i = splits; i <= index(20000); i += 2) { const db = heardAt(data, i, ear); high = Math.max(high, db); low = Math.min(low, db) }
  }
  return { high, low }
}

/** Replay, in pixels. */
export const button = { width: 92, height: 34 }

/** An octave is at least this many times as wide as a dB is high, so a tall window doesn't stretch the line. */
export const proportion = 8.5

/** Whether the drawing stands above its line, rather than beside it. */
export const isStacked = (width: number, height: number) => height >= 240 && width < 1.45 * height

/** How strong the line is and how many ears there are. Phones get fewer, so that they stay apart. */
export function pens(page: number) {
  const small = clamp((700 - page) / 340, 0, 1)
  return { weight: 4 - 0.8 * small, lines: Math.round(30 - 12 * small) }
}

/**
 * Where everything on the stage goes, from its size alone. This is the only place that decides it, and it is applied
 * together with the drawing of the line. `page` is as wide as the window, `width` and `height` are the stage in its middle.
 */
export function layOut(page: number, width: number, height: number, data: Response, { high, low: deep }: ReturnType<typeof reachOf>) {
  const left = (page - width) / 2, stacked = isStacked(width, height), ratio = art.width / art.height
  const canal = { x: (art.canal.x - art.left) / art.width, y: (art.canal.y - art.top) / art.height }
  // Smaller pages start the line later, so that the treble keeps its room.
  const small = clamp((1000 - width) / 640, 0, 1)
  const look = { stacked, ...pens(page) }
  if (stacked) {
    // The ear stands above the line, which turns down into its own row.
    const low = 420, tall = Math.min(0.38 * height, 0.42 * width, 300, (width - button.width - 20) / ratio), wide = tall * ratio, x = Math.max(8, Math.min(0.42 * (width - wide), width - wide - button.width - 12))
    const gap = 16 + 0.05 * tall, room = height - tall - gap + 4, octave = (page - 30) / Math.log2(20000 / low), perDb = Math.min((room - 8) / (high - deep), octave / 7)
    const y = (room - 8 - perDb * (high - deep)) / 2
    const place: Place = { x0: 30, x1: page, low, y: y + tall + gap + perDb * high, perDb }
    const replay = { x: width - button.width, y: y + (tall - button.height) / 2 }
    return { ...look, replay, art: { x, y, width: wide, height: tall }, from: { x: left + x + canal.x * wide, y: y + canal.y * tall }, place }
  }
  // The line runs straight out of the ear, which looks to the right.
  const low = 300 * (700 / 300) ** small, start = heardAt(data, index(low), artificialEar)
  let tall = Math.min(0.92 * height, 440, 0.4 * width / ratio)
  const x = left + (1 - canal.x) * tall * ratio
  let perDb = Math.min((height - 8) / (high - deep), (page - x) / Math.log2(20000 / low) / proportion)
  let above = Math.max(perDb * (high - start) + 4, canal.y * tall), below = Math.max(perDb * (start - deep) + 4, (1 - canal.y) * tall)
  const fit = Math.min(1, height / (above + below))
  tall *= fit; perDb *= fit; above *= fit; below *= fit
  const wide = tall * ratio, y = (height - above - below) / 2 + above, from = { x: left + (1 - canal.x) * wide, y }
  const place: Place = { x0: from.x, x1: page, low, y: y + perDb * start, perDb }
  // The corner is free on wide pages. On others there is room under the line, before the treble falls.
  const replay = width >= 900 ? { x: width - button.width, y: 0 } : { x: from.x - left + 0.12 * wide, y: Math.min(y + 12, height - button.height) }
  return { ...look, replay, art: { x: 0, y: y - canal.y * tall, width: wide, height: tall }, from, place }
}
