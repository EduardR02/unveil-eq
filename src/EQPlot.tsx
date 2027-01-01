import { useMemo, useState, type ComponentPropsWithRef, type PointerEvent, type ReactNode } from 'react'
import { clamp, hz, index, N, OCT, type Curve } from './grid'
import { db, number, short } from './session'
import './eqPlot.css'

/** `from` fills the area between another curve and this one. `ink` and `fill` replace the color of its tone. */
type Trace = { curve: Curve; tone: string; from?: Curve; ink?: string; fill?: string }
/** The dB from the bottom to the top of a plot, and from one level line to the next. */
export type Range = { low: number; high: number; step: number }

type Props = Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  traces: readonly Trace[]
  precise?: boolean
  minTop?: number
  range?: Range
  backdrop?: ReactNode
  children?: (top: number, y: (db: number) => number) => ReactNode
}

const last = N - 1
/** Whether something at this percentage of the height is still in the plot. A line can leave it. */
export const inside = (y: number) => y >= 0 && y <= 100
export const position = (i: number) => `${100 * i / last}%`
const middle = Math.round(index(1000))
const ticks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].map(f =>
  <div key={f} className="eq-frequency" style={{ left: position(index(f)) }}>
    <span>{f === 20 ? '20 Hz' : short(f)}</span>
  </div>)
const subdivisions = [10, 100, 1000].flatMap(decade => [3, 4, 6, 7, 8, 9].map(n =>
  <div key={decade * n} className="eq-minor" style={{ left: position(index(decade * n)) }} />))

// Saved and preview traces move independently. Only the geometry belongs
// to the curve; tone, stroke width and axis limits depend on the plot.
const geometry = new WeakMap<Curve, { points: string; peak: number }>()
function traceGeometry(curve: Curve) {
  const cached = geometry.get(curve)
  if (cached) return cached
  let points = '', peak = 0
  for (let i = 0; i <= last; i++) {
    peak = Math.max(peak, Math.abs(curve[i]))
    points += `${i},${(-curve[i]).toFixed(4)} `
  }
  const result = { points, peak }
  geometry.set(curve, result)
  return result
}

/** Room for all of these curves and for a little on both sides of 0 dB, in steps that are easy to read. `tight` leaves out the room up to the next step. */
export function rangeOf(curves: readonly Curve[], floor = -Infinity, tight = false): Range {
  let low = -2, high = 2
  for (const curve of curves) for (const db of curve) { low = Math.min(low, db); high = Math.max(high, db) }
  low = Math.max(low, floor)
  const step = [1, 2, 3, 5].find(step => high - low <= 5 * step) ?? 10
  return tight ? { low: low - .5, high: high + .5, step } : { low: Math.floor(low / step) * step, high: Math.ceil(high / step) * step, step }
}

function area(curve: Curve, from: Curve) {
  let back = ''
  for (let i = last; i >= 0; i--) back += `${i},${(-from[i]).toFixed(4)} `
  return traceGeometry(curve).points + back
}

// The inner div, SVG and overlay share one coordinate system. Padding for
// labels stays outside the hit area, so both axes reach their exact limits.
export function EQPlot({ traces, precise, minTop = 0, range, backdrop, children, className = '', ...props }: Props) {
  const { top, y, graph } = useMemo(() => {
    let peak = minTop
    const areas = traces.map(({ curve, tone, from, fill }) => from &&
      <polygon className={`eq-${tone}`} key={tone} points={area(curve, from)} fill={fill ?? 'currentColor'} />)
    const paths = traces.map(({ curve, tone, ink }, n) => {
      const line = traceGeometry(curve)
      peak = Math.max(peak, line.peak)
      return <g className={`eq-${tone}`} key={tone}>
        <polyline points={line.points} fill="none" stroke={ink ?? 'currentColor'} strokeWidth={n ? 1.5 : 2.5}
          strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </g>
    })
    const isFile = (_: unknown, n: number) => traces[n].tone.startsWith('fit'), file = paths.filter(isFile)
    const step = precise ? (peak < 1 ? .2 : 1) : 2
    const top = Math.max(1, Math.ceil(peak / step)) * step
    const { low, high, step: rule } = range ?? { low: -top, high: top, step: top / 2 }
    const y = (db: number) => 100 * (high - db) / (high - low)
    const levels = Array.from({ length: Math.floor(high / rule + 1e-6) - Math.ceil(low / rule - 1e-6) + 1 }, (_, n) => Math.floor(high / rule + 1e-6) - n)
    const sheet = { preserveAspectRatio: 'none', viewBox: `0 ${-high} ${last} ${high - low}` }
    const graph = <div className="eq-grid" aria-hidden>
      {ticks}{subdivisions}
      {levels.map(n => <div key={n} className={`eq-gain${n ? '' : ' eq-zero'}`} style={{ top: `${y(n * rule)}%` }}>
        <span>{n > 0 ? '+' : ''}{+(n * rule).toFixed(1)}{!n && ' dB'}</span>
      </div>)}
      {areas.some(Boolean) && <svg className="eq-areas" {...sheet}>{areas}</svg>}
      {/* A fitted file fades in under the others, so it has a layer of its own. */}
      {!!file.length && <svg className="eq-file" {...sheet}>{file}</svg>}
      <svg {...sheet}>{paths.filter((path, n) => !isFile(path, n))}</svg>
    </div>
    return { top, y, graph }
  }, [traces, precise, minTop, range])

  return <div className="eq-graph">
    <div className={`eq-plot ${className}`} {...props}>{backdrop}{graph}{children?.(top, y)}</div>
  </div>
}

export function ResponsePlot({ traces, precise, range, className = '', label = 'Inspect response by frequency', children }: {
  traces: readonly (Trace & { label: string })[]; precise?: boolean; range?: Range; className?: string; label?: string
  children?: (y: (db: number) => number) => ReactNode
}) {
  const [cursor, setCursor] = useState<number | null>(null)
  const i = cursor ?? middle
  const frequency = `${number(hz(i))} Hz`

  function inspect(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary) return
    const { left, width } = e.currentTarget.getBoundingClientRect()
    setCursor(Math.round(clamp((e.clientX - left) / width, 0, 1) * last))
  }

  return <EQPlot traces={traces} precise={precise} range={range} className={`eq-inspector ${className}`}
    tabIndex={0} role="slider" aria-label={label} aria-valuemin={0} aria-valuemax={last} aria-valuenow={i}
    aria-valuetext={`${frequency}, ${traces.map(t => `${t.label} ${db(t.curve[i])}`).join(', ')}`}
    onFocus={() => setCursor(c => c ?? middle)} onBlur={() => setCursor(null)}
    onKeyDown={e => {
      let next: number
      switch (e.key) {
        case 'Escape': e.preventDefault(); setCursor(null); return
        case 'ArrowRight': case 'ArrowUp': next = i + 1; break
        case 'ArrowLeft': case 'ArrowDown': next = i - 1; break
        case 'PageUp': next = i + OCT; break
        case 'PageDown': next = i - OCT; break
        case 'Home': next = 0; break
        case 'End': next = last; break
        default: return
      }
      e.preventDefault()
      setCursor(clamp(next, 0, last))
    }}
    onPointerDown={inspect} onPointerMove={inspect} onPointerCancel={() => setCursor(null)}
    onPointerLeave={e => { if (e.pointerType !== 'touch') setCursor(null) }}>
    {(_, y) => <>{children?.(y)}{cursor !== null && <div className="eq-guide" style={{ left: position(i) }} aria-hidden>
      {traces.map(t => inside(y(t.curve[i])) && <i key={t.tone} className={`eq-${t.tone}`} style={{ top: `${y(t.curve[i])}%` }} />)}
      <div className="eq-readout" style={i > last / 2 ? { right: 8 } : { left: 8 }}>
        <strong>{frequency}</strong>
        {traces.map(t => <div key={t.tone} className={`eq-${t.tone}`}><span>{t.label}</span>{db(t.curve[i])}</div>)}
      </div>
    </div>}</>}
  </EQPlot>
}
