import { useMemo, useState, type ComponentPropsWithRef, type PointerEvent, type ReactNode } from 'react'
import { clamp, hz, index, N, OCT, type Curve } from './grid'
import { db, number, short } from './session'
import './eqPlot.css'

type Trace = { curve: Curve; tone: string }

type Props = Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  traces: readonly Trace[]
  precise?: boolean
  minTop?: number
  backdrop?: ReactNode
  children?: (top: number) => ReactNode
}

const last = N - 1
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

// The inner div, SVG and overlay share one coordinate system. Padding for
// labels stays outside the hit area, so both axes reach their exact limits.
export function EQPlot({ traces, precise, minTop = 0, backdrop, children, className = '', ...props }: Props) {
  const { top, graph } = useMemo(() => {
    let peak = minTop
    const paths = traces.map(({ curve, tone }, n) => {
      const line = traceGeometry(curve)
      peak = Math.max(peak, line.peak)
      return <g className={`eq-${tone}`} key={tone}>
        <polyline points={line.points} fill="none" stroke="currentColor" strokeWidth={n ? 1.5 : 2.5}
          strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </g>
    })
    const isFile = (_: unknown, n: number) => traces[n].tone.startsWith('fit'), file = paths.filter(isFile)
    const step = precise ? (peak < 1 ? .2 : 1) : 2
    const top = Math.max(1, Math.ceil(peak / step)) * step
    const sheet = { preserveAspectRatio: 'none', viewBox: `0 ${-top} ${last} ${2 * top}` }
    const graph = <div className="eq-grid" aria-hidden>
      {ticks}{subdivisions}
      {[2, 1, 0, -1, -2].map(n => <div key={n} className={`eq-gain${n ? '' : ' eq-zero'}`} style={{ top: `${50 - n * 25}%` }}>
        <span>{n > 0 ? '+' : ''}{+(top * n / 2).toFixed(1)}{!n && ' dB'}</span>
      </div>)}
      {/* A fitted file fades in under the others, so it has a layer of its own. */}
      {!!file.length && <svg className="eq-file" {...sheet}>{file}</svg>}
      <svg {...sheet}>{paths.filter((path, n) => !isFile(path, n))}</svg>
    </div>
    return { top, graph }
  }, [traces, precise, minTop])

  return <div className="eq-graph">
    <div className={`eq-plot ${className}`} {...props}>{backdrop}{graph}{children?.(top)}</div>
  </div>
}

export function ResponsePlot({ traces, precise, className = '', label = 'Inspect response by frequency' }: {
  traces: readonly (Trace & { label: string })[]; precise?: boolean; className?: string; label?: string
}) {
  const [cursor, setCursor] = useState<number | null>(null)
  const i = cursor ?? middle
  const frequency = `${number(hz(i))} Hz`

  function inspect(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary) return
    const { left, width } = e.currentTarget.getBoundingClientRect()
    setCursor(Math.round(clamp((e.clientX - left) / width, 0, 1) * last))
  }

  return <EQPlot traces={traces} precise={precise} className={`eq-inspector ${className}`}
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
    {top => cursor !== null && <div className="eq-guide" style={{ left: position(i) }} aria-hidden>
      {traces.map(t => <i key={t.tone} className={`eq-${t.tone}`} style={{ top: `${50 - t.curve[i] * 50 / top}%` }} />)}
      <div className="eq-readout" style={i > last / 2 ? { right: 8 } : { left: 8 }}>
        <strong>{frequency}</strong>
        {traces.map(t => <div key={t.tone} className={`eq-${t.tone}`}><span>{t.label}</span>{db(t.curve[i])}</div>)}
      </div>
    </div>}
  </EQPlot>
}
