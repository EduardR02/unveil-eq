import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { clamp, index } from '../grid'
import { drift, fluid } from '../motion'
import { loadMeasurement, measurementSource } from '../measurement'
import { artificialEar, earColors, heardAt, levelled, lineInk, paintEars, response, splits, strokeFrom, xOf, type Curve, type Place, type Response } from './hearing'
import { isStacked, pens, proportion } from './layout'
import { Picture, pictureOf } from './pictures'
import { between, glide, mix, useFrames, useSheet, useStill, type Sheet } from './useSheet'

const T = { line: 0.55, drawn: 2.1, fan: 2.2, end: 3.9 }
const slide = 1.4 // seconds from one shape to the next
const inEars = /in-ear|earbud/i

export type Loaded = { name: string; state: 'loading' | 'ready' | 'none' | 'failed'; curve?: Curve; inEar?: boolean }

/** A model's measurement. `none` means nobody published one, `failed` that it couldn't be loaded. */
export function useHeard(name: string) {
  const [loaded, setLoaded] = useState<Loaded>({ name: '', state: 'loading' }), [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!name) return
    const controller = new AbortController(), { signal } = controller
    async function load() {
      const source = await measurementSource(name)
      if (signal.aborted) return
      if (!source) return setLoaded({ name, state: 'none' })
      const inEar = inEars.test(source)
      setLoaded({ name, state: 'loading', inEar })
      try {
        const { curve } = await loadMeasurement(name, signal)
        if (!signal.aborted) setLoaded({ name, state: 'ready', curve, inEar })
      } catch {
        if (!signal.aborted) setLoaded({ name, state: 'failed', inEar })
      }
    }
    load().catch(() => { if (!signal.aborted) setLoaded({ name, state: 'failed' }) })
    return () => controller.abort()
  }, [name, attempt])
  const now: Loaded = loaded.name === name ? loaded : { name, state: 'loading' }
  return [now, () => { setLoaded({ name, state: 'loading', inEar: now.inEar }); setAttempt(attempt + 1) }] as const
}

/** How far a shape goes up and down from where its line starts. */
function extent(data: Response, low: number) {
  const start = heardAt(data, index(low), artificialEar)
  let top = 0, bottom = 0
  for (let i = Math.round(index(low)); i < index(19000); i += 4) { const db = data.line[i] - start; top = Math.max(top, db + 2.5); bottom = Math.min(bottom, db - 1) }
  return { top, bottom: Math.min(bottom, -0.5) }
}

const blend = (a: Response, b: Response, p: number): Response => p <= 0 ? a : p >= 1 ? b
  : { line: a.line.map((db, i) => mix(db, b.line[i], p)), trend: a.trend.map((db, i) => mix(db, b.trend[i], p)) }

/** The model's own measurement, with the starting EQ if there is one, and what other ears make of its treble.
 * Everything waits while it is `covered`, so that a new EQ is seen to change the shape. */
export function Heard({ loaded: { name, state, curve, inEar }, eq, eqName, covered }: { loaded: Loaded; eq: Curve | null; eqName: string; covered: boolean }) {
  const calm = useStill(), time = useRef(0), last = useRef(0)
  const out = useRef<HTMLDivElement>(null), same = useRef<HTMLSpanElement>(null), yours = useRef<HTMLSpanElement>(null)
  const plain = useMemo(() => curve ? levelled(response(curve, 4.5)) : null, [curve])
  const target = useMemo(() => curve && eq ? levelled(response(curve.map((db, i) => db + eq[i]), 4.5)) : plain, [curve, eq, plain])

  // From one shape to another. They keep their place and their scale unless the new one needs more room.
  const shapes = useRef<{ from: Response; to: Response; at: number }>(null)
  const part = () => between(time.current, shapes.current!.at, shapes.current!.at + slide)

  // Where everything goes, from the size of the stage and the measurement alone.
  const laid = useRef<{ width: number; stage: number; height: number; plain: Response | null; settled: number; geometry: ReturnType<typeof arrange> }>(null)
  function arrange(width: number, stage: number, height: number) {
    const left = (width - stage) / 2, stacked = isStacked(stage, height), low = stacked ? 420 : 260, narrow = width < 580, labels = narrow ? 48 : 38
    const octave = (width - (stacked ? 30 : left)) / Math.log2(20000 / low) / proportion
    if (stacked) {
      const tall = Math.min(0.4 * height, 0.44 * stage, 300), wide = tall * 400 / 352, x = (stage - wide) / 2
      const from = { x: left + x + 0.12 * wide, y: 0.7 * tall }, room = height - labels - tall
      const fit = (data: Response) => { const { top, bottom } = extent(data, low); return Math.min(11, octave, (room - 10) / (top - bottom)) }
      const { top, bottom } = plain ? extent(plain, low) : { top: 1, bottom: -1 }, perDb = plain ? fit(plain) : 1
      const y = tall + 6 + (room - 10 - perDb * (top - bottom)) / 2 + perDb * top
      return { stacked, narrow, low, x, art: 0, rest: 0, wide, tall, from, y, fit: (data: Response) => { const e = extent(data, low); return Math.min(perDb, (y - tall - 4) / e.top, (height - labels - 2 - y) / -e.bottom) } }
    }
    // On wide pages the headphones hang where the line needs them, so that a falling treble has room too.
    const tall = Math.min(0.7 * height, 330, 0.3 * stage), wide = tall * 400 / 352, floor = height - labels
    const { top, bottom } = plain ? extent(plain, low) : { top: 1, bottom: -0.65 }, y = floor * clamp(top / (top - bottom), 0.46, 0.76)
    const fit = (data: Response) => { const e = extent(data, low); return Math.min(19, octave, (y - 8) / e.top, (floor - 2 - y) / -e.bottom) }
    return { stacked, narrow, low, x: 0, art: y - 0.72 * tall, rest: 0.606 * floor - 0.72 * tall, wide, tall, from: { x: left + 0.83 * wide, y }, y, fit }
  }
  function lay({ width, stage, height }: Sheet) {
    const now = laid.current, settled = plain ? between(time.current, 0, T.line) : 0
    const kept = now?.width === width && now.stage === stage && now.height === height && now.plain === plain
    if (kept && now.settled === settled) return now.geometry
    const g = kept ? now.geometry : arrange(width, stage, height)
    const alone = state === 'none' || state === 'failed', tall = alone ? Math.min(0.8 * height, 330) : g.tall, wide = tall * 400 / 352
    // Until the measurement is there, the headphones wait near the place they will get.
    out.current!.style.transform = alone || settled === 1 ? '' : `translateY(${(g.rest - g.art) * (1 - settled)}px)`
    if (!kept) {
      Object.assign(out.current!.style, { left: `${alone ? (stage - wide) / 2 : g.x}px`, top: `${alone ? (height - tall) / 2 : g.art}px`, width: `${wide}px`, height: `${tall}px` })
      out.current!.parentElement!.toggleAttribute('data-narrow', g.narrow)
      // Where ears start to differ.
      const x0 = g.stacked ? 30 : g.from.x, x = xOf({ x0, x1: width, low: g.low, y: 0, perDb: 1 }, splits), left = g.stacked || g.narrow ? 12 : x0 + 28
      Object.assign(same.current!.style, { left: `${left}px`, width: `${x - left - 14}px` })
      Object.assign(yours.current!.style, { left: `${x}px`, right: `${g.stacked ? 12 : 24}px` })
    }
    laid.current = { width, stage, height, plain, settled, geometry: g }
    return g
  }
  // The shape and its plot, worked out again only while it changes.
  const shaped = useRef<{ g: ReturnType<typeof arrange>; of: typeof shapes.current; p: number; data: Response; place: Place }>(null)
  function shapeNow(g: ReturnType<typeof arrange>, width: number) {
    const of = shapes.current!, { from: a, to: b } = of, p = a === b ? 1 : part(), last = shaped.current
    if (last?.g === g && last.of === of && last.p === p) return last
    const data = blend(a, b, p), perDb = p >= 1 ? g.fit(b) : mix(g.fit(a), g.fit(b), p)
    return shaped.current = { g, of, p, data, place: { x0: g.stacked ? 30 : g.from.x, x1: width, low: g.low, y: g.y + perDb * heardAt(data, index(g.low), artificialEar), perDb } }
  }
  function paint(sheet: Sheet) {
    const g = lay(sheet), { from, stacked } = g
    if (!target) return
    shapes.current ??= { from: target, to: target, at: 0 }
    const { ctx, width, token } = sheet, t = time.current, { data, place } = shapeNow(g, width)
    if (t <= T.line) {
      same.current!.style.opacity = yours.current!.style.opacity = '0'
      return
    }
    const fan = between(t, T.fan, T.end), { weight, lines } = pens(width)
    ctx.lineJoin = ctx.lineCap = 'round'
    const rest = Math.max(0, t - T.end)
    if (!sheet.fan.paint(sheet, place, data, lines, fan)) {
      paintEars(ctx, place, data, fan, fan, rest, earColors(ctx, place, token, width), lines)
    }
    // The measurement itself stays readable among them.
    ctx.strokeStyle = lineInk(ctx, place, token('--fg'), 0.62 * fan)
    ctx.lineWidth = weight
    strokeFrom(ctx, from, place, data, artificialEar, stacked, glide(t, T.line, T.drawn))
    same.current!.style.opacity = String(between(t, T.drawn - 0.5, T.drawn))
    yours.current!.style.opacity = String(between(t, T.fan + 0.2, T.fan + 0.9))
  }
  const [canvas, draw, moving] = useSheet(paint)

  useLayoutEffect(() => {
    if (!target) return
    if (calm) time.current = Math.max(time.current, T.end)
    if (!covered && shapes.current && shapes.current.to !== target) {
      const now = blend(shapes.current.from, shapes.current.to, part())
      // Nothing to change yet if the line isn't there. Otherwise let the eyes get back from the dialog first.
      shapes.current = calm || time.current < T.line ? { from: target, to: target, at: 0 } : { from: now, to: target, at: Math.max(time.current, T.drawn) + 0.3 }
    }
    draw(calm || shapes.current?.from !== shapes.current?.to ? null : undefined)
  }, [target, covered, calm])
  useFrames(canvas, seconds => {
    const t = time.current += Math.max(0, seconds - last.current)
    last.current = seconds
    const fixed = t >= T.fan && t > (shapes.current?.at ?? 0) + slide
    draw(fixed ? t - T.end : null)
    return fixed && t >= T.end ? drift : fluid
  }, calm ? null : plain, moving)
  const drawn = pictureOf(name) !== 'hifiMan' || inEar !== undefined || state !== 'loading' ? pictureOf(name, inEar) : null
  return <div className="st-stage sc-heard">
    <div className="sc-from" ref={out}>{drawn && <Picture of={drawn} />}</div>
    <div className="sc-plot" role={state === 'ready' ? 'img' : undefined}
      aria-label={state === 'ready' ? `${name}${eqName && ` with ${eqName}`}, measured on an artificial ear. Above about 2 kHz, what you hear depends on your ears.` : undefined}>
      <canvas ref={canvas} />
      <span className="sc-label" hidden={!plain} ref={same}>Measured on an artificial ear</span>
      <span className="sc-label is-yours" hidden={!plain} ref={yours}>Depends on your ears</span>
    </div>
  </div>
}
