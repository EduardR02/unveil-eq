import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { EQPlot } from './EQPlot'
import { clamp, type Curve } from './grid'
import { Icon } from './ui'
import './refinePad.css'

type Drag = {
  id: number; node: HTMLDivElement; left: number; bottom: number; size: number
  x: number; y: number; nextX: number; nextY: number; frame?: number
}
const percent = (value: number) => Math.round(value * 100)
const nudge = (value: number, step: number) => clamp(percent(value) + step, 0, 100) / 100

function Amount({ axis, label, members, value, onChange }: {
  axis: 'x' | 'y'; label: string; members?: string; value: number; onChange: (value: number) => void
}) {
  const [draft, setDraft] = useState<string>()
  // Preview arrow steps immediately, but not the partial numbers typed on the way to an exact value.
  return <label className={`rp-axis rp-${axis}`}>
    <span>
      <span className="rp-name"><Icon name="next" />{label}</span>
      {members && <small>{members}</small>}
    </span>
    <span className="rp-amount">
      <input type="number" inputMode="numeric" min={0} max={100} required
        aria-label={`${label}${members ? ` at ${members}` : ''}, percent`}
        value={draft ?? percent(value)} onFocus={e => e.currentTarget.select()} onChange={e => setDraft(e.currentTarget.value)}
        onBlur={e => {
          if (draft !== undefined && e.currentTarget.validity.valid) onChange(e.currentTarget.valueAsNumber / 100)
          setDraft(undefined)
        }} onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
          if (e.key === 'Escape') { e.preventDefault(); setDraft(undefined) }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const field = e.currentTarget, step = e.shiftKey ? 10 : 1
            onChange(nudge(field.validity.valid ? field.valueAsNumber / 100 : value, e.key === 'ArrowUp' ? step : -step))
            setDraft(undefined)
          }
        }} />
      <span aria-hidden>%</span>
    </span>
  </label>
}

type Curves = { original: Curve; current: Curve; ceiling: number; backdrop: React.ReactNode }

export function RefineGraph({ original, current, ceiling, backdrop }: Curves) {
  const [show, setShow] = useState(() => !window.matchMedia('(max-width: 620px)').matches)
  const traces = useMemo(() => show && [{ curve: original, tone: 'rp-original' }, { curve: current, tone: 'rp-current' }],
    [show, original, current])

  return <div className="rp-graph">
    <div className="rp-bar">
      <label><input type="checkbox" checked={show} onChange={e => setShow(e.currentTarget.checked)} />Show EQ graph</label>
      {show && <div className="rp-key"><span>Saved</span><span>Preview</span></div>}
    </div>
    {traces && <EQPlot traces={traces} minTop={ceiling} backdrop={backdrop} className="rp-response" role="img"
      aria-label="Full EQ: saved curve dashed, preview solid" />}
  </div>
}

export function RefinePad({ x, y, labels, members, original, current, ceiling, backdrop, onChange, children }: Curves & {
  children: React.ReactNode
  x: number; y: number; labels: readonly [string, string]; members?: readonly [string, string]
  onChange: (x: number, y: number) => void
}) {
  const drag = useRef<Drag | null>(null)
  const release = useCallback(() => {
    const active = drag.current
    if (!active) return
    drag.current = null
    if (active.frame !== undefined) cancelAnimationFrame(active.frame)
    if (active.node.hasPointerCapture(active.id)) active.node.releasePointerCapture(active.id)
  }, [])
  useLayoutEffect(() => {
    window.addEventListener('blur', release)
    return () => { window.removeEventListener('blur', release); release() }
  }, [release])

  function change(nextX: number, nextY: number) {
    if (x !== nextX || y !== nextY) onChange(nextX, nextY)
  }
  function key(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    // Let the transport handle the key, but discard any pending drag preview
    // first so it can't restart playback after a pause or stop.
    if (e.key === ' ' || e.key === 'Escape') return release()
    const step = e.shiftKey ? 10 : 1
    let nextX = x, nextY = y
    switch (e.key) {
      case 'ArrowLeft': nextX = nudge(x, -step); break
      case 'ArrowRight': nextX = nudge(x, step); break
      case 'ArrowDown': nextY = nudge(y, -step); break
      case 'ArrowUp': nextY = nudge(y, step); break
      case 'Home': nextX = nextY = 0; break
      case 'End': nextX = nextY = 1; break
      default: return
    }
    e.preventDefault()
    if (!drag.current) change(nextX, nextY)
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || drag.current) return
    e.preventDefault()
    const node = e.currentTarget, id = e.pointerId
    node.focus({ preventScroll: true })
    node.setPointerCapture(id)
    const { left, bottom, width } = node.getBoundingClientRect()
    // Grab the dot without moving it under the center of the fingertip. A tap elsewhere jumps to that spot.
    const grip = e.target !== node
    drag.current = { id, node, size: width, left: grip ? e.clientX - x * width : left,
      bottom: grip ? e.clientY + y * width : bottom, x, y, nextX: x, nextY: y }
    if (!grip) pointer(e)
  }
  function pointer(e: PointerEvent<HTMLDivElement>) {
    const active = drag.current
    if (active?.id !== e.pointerId) return
    active.nextX = clamp(percent((e.clientX - active.left) / active.size), 0, 100) / 100
    active.nextY = clamp(percent((active.bottom - e.clientY) / active.size), 0, 100) / 100
    // Coalesce moves, but never lose a tap or leave a pending frame after release.
    const moving = e.type === 'pointermove'
    if (moving && (active.frame !== undefined || active.x === active.nextX && active.y === active.nextY)) return
    const flush = () => {
      active.frame = undefined
      if (active.x === active.nextX && active.y === active.nextY) return
      active.x = active.nextX; active.y = active.nextY
      onChange(active.x, active.y)
    }
    if (moving) active.frame = requestAnimationFrame(flush)
    else {
      if (e.type === 'pointerup') release()
      flush()
    }
  }
  function cancel(e: PointerEvent) {
    if (drag.current?.id === e.pointerId) release()
  }

  return <div className="rp">
    <div className="rp-layout">
      <div className="rp-controls">
        <Amount axis="y" label={labels[1]} members={members?.[1]} value={y} onChange={next => change(x, next)} />
        <div className="rp-pad" role="group" tabIndex={0} onKeyDown={key}
          aria-label={`Correction strength. Left and right: ${labels[0]}, ${percent(x)}%. Up and down: ${labels[1]}, ${percent(y)}%.`}
          title="Use the arrow keys to adjust by 1% or hold Shift for 10%"
          onPointerDown={start} onPointerMove={pointer} onPointerUp={pointer} onPointerCancel={cancel} onLostPointerCapture={cancel}>
          <div className="rp-level" aria-hidden style={{ width: `${x * 100}%`, height: `${y * 100}%` }}><i /></div>
        </div>
        <Amount axis="x" label={labels[0]} members={members?.[0]} value={x} onChange={next => change(next, y)} />
      </div>
      {children}
      <RefineGraph original={original} current={current} ceiling={ceiling} backdrop={backdrop} />
    </div>
  </div>
}
