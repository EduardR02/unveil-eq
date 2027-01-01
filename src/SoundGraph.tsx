import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { index, type Curve } from './grid'
import { inside, position, rangeOf, ResponsePlot, type Range } from './EQPlot'
import { Picture, pictureOf } from './start/pictures'
import { glide, mix, useStill } from './start/useSheet'
import './soundGraph.css'

/** `lead` connects the line with the headphones. `played` is a line of its own once `measured` is there, instead of an EQ on top of it. */
export type SoundTrace = { label: string; tone: string; curve: Curve; from?: Curve; ink?: string; fill?: string; lead?: boolean; played?: Curve; gems?: boolean }

const cup = 58 // % of the plot's height where the line leaves the headphones. soundGraph.css places them by it.
const gems = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000].map(index)
const deepest = -20 // dB. Some measurements drop off a cliff near 20 kHz.

/** Moves every number to its new value within half a second, on every frame of the screen. */
function useGlide(to: readonly number[]) {
  const still = useStill(), [at, setAt] = useState(to), now = useRef(to)
  useLayoutEffect(() => {
    const from = now.current
    if (from.every((value, i) => value === to[i])) return
    let frame = 0, start = 0
    function step(time: number) {
      start ||= time
      const part = still ? 1 : glide(time - start, 0, 500)
      setAt(now.current = to.map((value, i) => mix(from[i], value, part)))
      if (part < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [...to, still])
  return at
}

/** The EQ as a line that leaves the headphones. Without an EQ it would be flat, or the headphones' own response once
 * `measured` is there. Everything bends from one to the other, so the distance between the two lines is always the EQ. */
export function SoundGraph({ name, traces, measured, plain, precise, reach, label }: {
  name: string; traces: readonly SoundTrace[]; measured?: Curve; plain: string // what the line without EQ is called
  precise?: boolean; label?: string
  reach?: readonly Curve[] // only a picture, without a grid. Its scale has room for all of these curves, whichever is shown.
}) {
  const last = useRef(measured), [drawn, setDrawn] = useState(false)
  if (measured) last.current = measured
  const base = last.current
  const goal = useMemo(() => {
    const curves = reach ?? traces.map(t => t.curve)
    return rangeOf(measured ? [measured, ...curves.map((curve, n) => !reach && traces[n].played || curve.map((db, i) => db + measured[i]))] : curves, measured && deepest, !!reach)
  }, [traces, measured, reach])
  const [bend, low, high] = useGlide([measured ? 1 : 0, goal.low, goal.high])
  const range = useMemo<Range | undefined>(() => precise ? undefined : { low, high, step: goal.step }, [precise, low, high, goal.step])
  const lines = useMemo(() => {
    if (!bend || !base || precise) return traces
    const own = base.map(db => db * bend), onTop = (curve: Curve) => curve.map((db, i) => db + own[i])
    return [...traces.map(t => ({ ...t, curve: t.played ? t.curve.map((db, i) => mix(db, t.played![i], bend)) : onTop(t.curve), from: t.from && onTop(t.from) })), { label: plain, tone: 'plain', curve: own, lead: true }]
  }, [traces, base, bend, precise, plain])
  const leads = lines.filter(t => t.lead)
  const path = (end: number) => `M0 ${cup}C50 ${cup} 50 ${end} 100 ${end}`
  return <div className="sg" data-bare={!reach ? undefined : measured ? 'played' : 'eq'} data-drawn={drawn || undefined}
    onAnimationEnd={event => { if ((event.target as Element).matches('.eq-file')) setDrawn(true) }}>
    <Picture className="sg-phones" of={pictureOf(name)} />
    <ResponsePlot traces={lines} precise={precise} range={range} label={label}>{y => <>
      <svg className="sg-lead" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        {reach && leads[0].from && <path className="sg-area" d={`${path(y(leads[0].curve[0]))}H101V${y(leads[0].from[0])}H100C50 ${y(leads[0].from[0])} 50 ${cup} 0 ${cup}`} />}
        {leads.map(({ tone, curve, ink }) => <path key={tone} className={`eq-${tone}`} style={ink ? { color: 'var(--sg-start)' } : undefined} d={path(y(curve[0]))} />)}
      </svg>
      {lines.map(t => t.gems && gems.map(i => {
        const top = y(t.curve[Math.round(i)])
        return inside(top) && <i key={i} className={`sg-gem eq-${t.tone}`} style={{ left: position(i), top: `${top}%` }} aria-hidden />
      }))}
      {/* Where the headphones stand above the graph, the line turns down into it. */}
      {leads[0] && <i className={`sg-turn eq-${leads[0].tone}`} style={{ '--y': `${y(leads[0].curve[0])}%`, ...leads[0].ink && { color: 'var(--sg-start)' } } as CSSProperties} aria-hidden />}
    </>}</ResponsePlot>
  </div>
}
