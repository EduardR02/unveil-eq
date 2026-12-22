import { useCallback, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { clamp } from './grid'
import type { Mark } from './inference'
import { clock, number, player, short, type Settings } from './session'
import { capture, move, type Grip } from './sweep-model'
import { duration, fraction } from './sweep-time'
import { Icon } from './ui'

// A folded ribbon, not a plot of gain or of measured response. Its geometry stays
// fixed so the listener can track the cursor without competing motion.
const ribbon = <svg className="sw-ribbon" aria-hidden viewBox="0 0 1000 200" preserveAspectRatio="none">
  <defs>
    <linearGradient id="sw-spectrum">
      <stop stopColor="#7beec6" stopOpacity="0.36" />
      <stop offset=".15" stopColor="#acffdc" />
      <stop offset=".43" stopColor="#62e6dc" />
      <stop offset=".67" stopColor="#b6e2d9" />
      <stop offset=".84" stopColor="#ffb5c9" />
      <stop offset="1" stopColor="#ffa4bf" stopOpacity="0.44" />
    </linearGradient>
  </defs>
  <g stroke="url(#sw-spectrum)" fill="none">
    {Array.from({ length: 39 }, (_, i) => {
      const t = i / 38, s = Math.sin(t * Math.PI), twist = Math.sin(2 * Math.PI * t)
      return <path key={i} vectorEffect="non-scaling-stroke" strokeWidth={i % 19 ? 0.85 : 1.35}
        opacity={0.78 - 0.46 * s + 0.09 * twist}
        d={`M -20 ${114 - 38*t} C ${65 + 40*s} ${135 - 62*t} ${112 + 90*t} ${22 + 153*t - 32*s} ${195 + 80*t + 28*s} ${22 + 153*t - 32*s}
          C ${292 + 54*t} ${22 + 153*t - 32*s} ${302 + 48*t - 50*s} ${151 - 94*t - 23*s} ${395 + 46*t - 24*s} ${151 - 94*t - 23*s}
          C ${466 + 56*t} ${151 - 94*t - 23*s} ${489 + 52*t} ${79 + 83*t + 14*s} ${550 + 46*t} ${79 + 83*t + 14*s}
          C ${643 + 79*t} ${79 + 83*t + 14*s} ${664 - 28*t + 38*s} ${178 - 164*t + 26*twist} ${750 + 26*t + 80*s} ${178 - 164*t + 26*twist}
          C ${847 + 68*s} ${178 - 164*t + 26*twist} ${886 + 18*s} ${62 + 79*t} 1020 ${94 + 21*t}`} />
    })}
  </g>
</svg>

const grips = ['lo', 'center', 'hi'] as const
const labels = { lo: 'Lower edge', center: 'Center', hi: 'Upper edge' }
type Bounds = { low: number; high: number }
type Props = {
  settings: Settings; view: Bounds; pass: number; reverse: boolean; playing: boolean; disabled: boolean; cursor: number
  marks: Mark[]; selection?: Mark; holding: number; ended: () => void
  seek: (frequency: number) => void; place: (mark: Mark) => void
  scrubbing: boolean; scrub: (frequency: number) => boolean; endScrub: (frequency: number | null) => void
}

function ticks(low: number, high: number, span: number) {
  const frequencies = [low]
  if (span < 3.5) {
    for (let i = 1; i < 4; i++) frequencies.push(low * 2 ** (span * i / 4))
  } else {
    // Use whole octaves around 1 kHz, keeping clear of the two end labels.
    const first = Math.ceil(Math.log2(low / 1000) + span * 0.07)
    for (let f = 1000 * 2 ** first; f < high / 2 ** (span * 0.07); f *= 2) frequencies.push(f)
  }
  frequencies.push(high)
  return frequencies.map((f, i) => {
    const x = Math.log2(f / low) / span
    const minor = i > 0 && i < frequencies.length - 1 && (x < 0.2 || x > 0.8 || (span > 5 || span < 3.5) && i % 2)
    return <div key={i} className={minor ? 'sw-minor' : ''} style={{ left: `${100 * x}%` }}>
      <span>{span < 1.5 ? number(f) : short(f)}</span>
    </div>
  })
}

function markBands(marks: Mark[], low: number, high: number, span: number, chart?: DOMRectReadOnly) {
  const bands = []
  for (const mark of marks) {
    if (mark.hi <= low || mark.lo >= high) continue
    const left = Math.max(0, Math.log2(mark.lo / low) / span)
    const right = Math.max(0, Math.log2(high / mark.hi) / span)
    bands.push({ mark, left, right, center: (left + 1 - right) / 2 })
  }

  // Pack only colliding badges into another row, keeping each over its own band.
  const ends: number[] = []
  return bands.sort((a, b) => a.center - b.center).map(({ mark, left, right, center }, i) => {
    const icon = mark.excluded ? 'flag' : mark.db < 0 ? 'peak' : 'dip'
    let row = 0
    if (chart) {
      const x = center * chart.width
      while (row < ends.length && x < ends[row]) row++
      ends[row] = x + 22
    }
    const top = 3 + row * 22
    return <div key={i} className={`sw-band is-${mark.excluded ? 'protected' : icon}`}
      style={{ left: `${100 * left}%`, right: `${100 * right}%` }}>
      {(!chart || top + 22 <= chart.height) && <span style={{ top }}><Icon name={icon} size={16} /></span>}
    </div>
  })
}

// Freeze the chart at pointer-down. Audition pitch continuously, but commit a
// grip edit only on release so the loop doesn't move under the pointer.
type Drag = { id: number; node: HTMLDivElement } & (
  { at: (x: number) => number; from: number } |
  { grip: Grip; original: Mark; start: number; scale: number }
)

export function SweepDisplay({ settings, view, pass, reverse, playing, disabled, cursor, marks, selection, holding, ended,
  seek, place, scrubbing, scrub, endScrub }: Props) {
  const live = useRef(cursor)
  const chartNode = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const progress = useRef<HTMLDivElement>(null)
  const heldBand = useRef<HTMLDivElement>(null)
  const readout = useRef<HTMLSpanElement>(null)
  const detail = useRef<HTMLSpanElement>(null)
  const drag = useRef<Drag | null>(null)
  const [preview, setPreview] = useState<Mark | null>(null)
  const [chart, setChart] = useState<DOMRectReadOnly>()
  const pack = marks.length > 1
  useLayoutEffect(() => {
    if (!pack) return
    const observer = new ResizeObserver(([entry]) => setChart(entry.contentRect))
    observer.observe(chartNode.current!)
    return () => observer.disconnect()
  }, [pack])
  const release = useCallback(() => {
    const current = drag.current
    if (!current) return
    drag.current = null
    const { node, id } = current
    if (node.hasPointerCapture(id)) node.releasePointerCapture(id)
    if ('grip' in current) setPreview(null)
  }, [])

  // Escape, blur and dialogs can stop playback before pointer-up.
  useLayoutEffect(() => {
    if (scrubbing) return release
  }, [scrubbing, release])
  const adjusting = !!preview
  useLayoutEffect(() => {
    if (!adjusting) return
    function escape(e: globalThis.KeyboardEvent) {
      if (e.key === 'Escape') release()
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('blur', release)
      release()
    }
  }, [adjusting, selection, release])

  const { low, high } = view
  const span = Math.log2(high / low)
  const axis = useMemo(() => ticks(low, high, span), [low, high, span])
  const bands = useMemo(() => markBands(marks, low, high, span, chart), [marks, low, high, span, chart])
  const position = useCallback((f: number) => clamp(Math.log2(f / low) / span, 0, 1), [low, span])
  const seconds = useMemo(() => Math.round(duration(low, high, settings)), [low, high, settings])
  const loop = !!selection

  // Keep audio frames and pointer samples out of React. Repaint on a change of
  // ruler or mode even if the next sample is still at the same frequency.
  const paint = useMemo(() => {
    let last = 0, second = -1, lastLo = 0, lastHi = 0
    return (value: number) => {
      live.current = value
      const freq = clamp(value, low, high)
      if (freq === last) return
      const x = position(freq), extent = reverse ? 1 - x : x
      head.current!.style.transform = `translateX(${100 * x}cqw) translateX(-50%)`
      progress.current!.style.transform = `scaleX(${extent})`
      const rounded = Math.round(freq)
      if (rounded !== Math.round(last)) {
        const text = number(rounded)
        readout.current!.textContent = text
        const slider = loop ? head.current! : chartNode.current!
        slider.setAttribute('aria-valuenow', String(rounded))
        slider.setAttribute('aria-valuetext', `${text} hertz`)
      }
      last = freq
      if (loop) return
      if (holding) {
        // A press can arrive between audio frames. Never extend the tap
        // backwards to the preceding frame.
        const end = reverse ? Math.min(holding, freq) : Math.max(holding, freq)
        const { lo, hi } = capture(holding, end, settings, reverse)
        if (lo !== lastLo) heldBand.current!.style.left = `${100 * position(lo)}%`
        if (hi !== lastHi) heldBand.current!.style.right = `${100 - 100 * position(hi)}%`
        if (Math.round(lo) !== Math.round(lastLo) || Math.round(hi) !== Math.round(lastHi)) {
          detail.current!.textContent = `${number(lo)}–${number(hi)}`
        }
        lastLo = lo
        lastHi = hi
      } else {
        // Only time changes with sweep mode; the ruler always shows octaves.
        const elapsed = settings.linearSeconds === undefined ? extent : fraction(reverse ? high : low, reverse ? low : high, freq, true)
        const next = Math.floor(seconds * elapsed)
        if (next !== second) detail.current!.textContent = clock(next)
        second = next
      }
    }
  }, [low, high, position, reverse, loop, holding, settings, seconds])

  useLayoutEffect(() => {
    paint(playing || scrubbing ? live.current : cursor)
  }, [paint, playing, scrubbing, cursor])
  const sample = useEffectEvent(() => {
    const frequency = player.frequency
    if (!frequency) { ended(); return false }
    paint(frequency)
    return true
  })
  // Cancel the frame in the same commit that stops the sweep, before a
  // stopped player can be mistaken for natural completion.
  useLayoutEffect(() => {
    if (!playing || scrubbing) return
    let frame = requestAnimationFrame(track)
    function track() {
      if (sample()) frame = requestAnimationFrame(track)
    }
    return () => cancelAnimationFrame(frame)
  }, [playing, scrubbing])

  const mark = preview ?? selection
  const overlay = useMemo(() => {
    if (!mark) return
    const percent = (f: number) => `${100 * position(f)}%`
    const range = <div className="sw-range" aria-live={selection && !adjusting ? 'polite' : 'off'}>
      {number(mark.lo)}–{number(mark.hi)} <span>Hz</span>
    </div>
    const band = <div className={'sw-selection' + (mark.excluded ? ' is-protected' : '')}
      style={{ left: percent(mark.lo), right: `${100 - 100 * position(mark.hi)}%` }} />
    const handles = selection && grips.map(grip => {
      const f = grip === 'center' ? Math.sqrt(mark.lo * mark.hi) : mark[grip]
      return <div key={grip} role="slider" tabIndex={0} data-grip={grip} className="sw-grip" aria-label={labels[grip]}
        title={grip === 'center' ? 'Drag to move the spot' : 'Drag to resize the spot'} aria-disabled={disabled || scrubbing}
        aria-valuemin={Math.round(settings.low)} aria-valuemax={Math.round(settings.high)} aria-valuenow={Math.round(f)} aria-valuetext={`${number(f)} hertz`}
        style={{ left: percent(f) }}><i /></div>
    })
    return { range, band, handles }
  }, [mark, selection, adjusting, position, disabled, scrubbing, settings.low, settings.high])
  function status() {
    if (holding) return 'Marking'
    if (scrubbing) return 'Scrubbing'
    if (playing) return selection ? 'Looping' : 'Playing'
    if (selection) return 'Paused'
    const extent = reverse ? 1 - position(cursor) : position(cursor)
    return extent >= 1 ? 'Complete' : extent > 0 ? 'Paused' : 'Ready'
  }

  function canStart(e?: PointerEvent<HTMLDivElement>) {
    return !disabled && !holding && !scrubbing && !drag.current && (!e || e.button === 0 && e.isPrimary)
  }
  function key(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const step = (e.shiftKey ? 8 : 1) / 96
    const delta = ({ ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step, Home: -12, End: 12 } as Record<string, number>)[e.key]
    if (!delta) return
    e.preventDefault()
    if (!canStart()) return
    const grip = (e.target as HTMLElement).dataset.grip as Grip | undefined
    if (selection && grip) place(move(selection, grip, delta, settings))
    else {
      const freq = playing ? clamp(live.current, low, high) : cursor
      seek(clamp(freq * 2 ** delta, low, high))
    }
  }
  function commitField(e: PointerEvent<HTMLDivElement>) {
    const field = document.activeElement
    if (!canStart(e) || !(field instanceof HTMLInputElement) || !field.closest('.sw-controls')) return
    // Commit in capture so the bubbling handler freezes the new ruler, not
    // the old one, and any range-change pause precedes the new gesture.
    flushSync(() => field.blur())
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    if (!canStart(e)) return
    const node = e.currentTarget, id = e.pointerId
    const handle = (e.target as HTMLElement).closest<HTMLElement>('[data-grip]')
    const { left, right, width } = node.getBoundingClientRect()
    const scale = span / width
    if (selection && handle) {
      e.preventDefault()
      node.setPointerCapture(id)
      handle.focus({ preventScroll: true })
      drag.current = { node, id, grip: handle.dataset.grip as Grip, original: selection, start: e.clientX, scale }
      setPreview(selection)
    } else {
      const at = (x: number) => x <= left ? low : x >= right ? high : low * 2 ** ((x - left) * scale)
      const target = at(e.clientX), from = playing ? live.current : cursor
      if (!scrub(target)) return
      e.preventDefault()
      node.setPointerCapture(id)
      ;(selection ? head.current : node)?.focus({ preventScroll: true })
      live.current = target
      drag.current = { node, id, at, from }
    }
  }
  function pointer(e: PointerEvent<HTMLDivElement>, done: boolean) {
    const current = drag.current
    if (current?.id !== e.pointerId) return
    if (done) release()
    if ('at' in current) {
      const target = current.at(e.clientX)
      paint(target)
      if (done) endScrub(target)
      else if (!scrub(target)) release()
    } else {
      const { original, grip, start, scale } = current
      const delta = e.clientX - start
      const next = delta ? move(original, grip, delta * scale, settings) : original
      if (!done) setPreview(next)
      else if (next.lo !== original.lo || next.hi !== original.hi) place(next)
    }
  }
  function cancel(e: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    if (current?.id !== e.pointerId) return
    release()
    if (!('at' in current)) return
    if (e.type !== 'pointercancel') return endScrub(null)
    // The browser took this touch over to scroll the page. Carry on as before.
    paint(current.from)
    endScrub(current.from)
  }

  const slider = {
    role: 'slider', tabIndex: 0, 'aria-label': selection ? 'Seek loop' : 'Seek sweep',
    'aria-valuemin': Math.round(low), 'aria-valuemax': Math.round(high), 'aria-disabled': disabled || !!holding || adjusting || scrubbing,
  }
  return <div className={'sw-display' + (selection ? ' is-loop' : '') + (playing || scrubbing ? ' is-moving' : '')}>
    <div className="sw-readouts">
      <div className="sw-frequency"><span ref={readout} /><span>Hz</span></div>
      <div className="sw-status" role="status">Pass {pass} · <span>{status()}</span></div>
      {overlay?.range ?? <div className={holding ? 'sw-range' : 'sw-clock'} aria-live={holding ? 'off' : undefined}>
        <span ref={detail} /> <span>{holding ? 'Hz' : `/ ${clock(seconds)}`}</span>
      </div>}
    </div>
    <div className="sw-chart" ref={chartNode}
      {...selection ? { role: 'group', 'aria-label': 'Adjust marked frequencies' } : slider}
      title="Click or drag to listen" onKeyDown={key} onPointerDownCapture={commitField} onPointerDown={down}
      onPointerMove={e => pointer(e, false)} onPointerUp={e => pointer(e, true)} onPointerCancel={cancel}
      onLostPointerCapture={e => { if (e.target === e.currentTarget) cancel(e) }}>
      <div className="sw-axis" aria-hidden>{axis}</div>
      {ribbon}
      {bands}
      <div className="sw-progress" ref={progress} style={{ transformOrigin: reverse ? 'right' : 'left' }} />
      <div className="sw-head" ref={head} {...selection && slider} />
      {overlay?.band ?? (!!holding && <div className="sw-selection" ref={heldBand} />)}
      {overlay?.handles}
    </div>
  </div>
}
