import { useCallback, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { clamp, index, N, type Curve } from './grid'
import { correct, type Mark } from './inference'
import { clock, number, player, short, type Settings } from './session'
import { capture, move, type Grip } from './sweep-model'
import { duration, fraction } from './sweep-time'
import { Ribbon } from './Ribbon'
import { clock as animate, fluid } from './motion'
import { Icon } from './ui'

const grips = ['lo', 'center', 'hi'] as const
const labels = { lo: 'Lower edge', center: 'Center', hi: 'Upper edge' }
type Bounds = { low: number; high: number }
type Props = {
  settings: Settings; view: Bounds; reverse: boolean; playing: boolean; disabled: boolean; cursor: number
  marks: Mark[]; selection?: Mark; shaped: boolean; holding: number; ended: () => void
  seek: (frequency: number) => void; place: (mark: Mark) => void
  scrubbing: boolean; scrub: (frequency: number) => boolean; endScrub: (frequency: number | null) => void
  /** Drawn over the wave. It must let presses through. */
  children?: ReactNode
}

// Keep a readout over its place on the axis without letting it leave the page.
const over = (x: number) => `translateX(clamp(0px, ${100 * x}cqw - 50%, 100cqw - 100%))`

// Tabular figures: lay out a column of numerals once, then slide only the places
// that changed. Commas and the clock separator stay in the normal text flow.
function digits(node: HTMLElement, text: string) {
  const prior = node.ariaLabel
  if (text === prior) return
  node.ariaLabel = text
  if (!prior || prior.length !== text.length) {
    node.replaceChildren(...Array.from(text, ch => {
      if (ch < '0' || ch > '9') return ch
      const slot = document.createElement('i')
      slot.append(document.createElement('b'))
      return slot
    }))
  }
  for (let i = 0; i < text.length; i++) {
    if (prior?.length === text.length && prior[i] === text[i]) continue
    const strip = node.childNodes[i].firstChild as HTMLElement | null
    if (strip) strip.style.transform = `translateY(${-100 * Number(text[i])}%)`
  }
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
    // A saved mark shows its correction, so a cut points down and a boost up.
    const icon = mark.excluded ? 'flag' : mark.db < 0 ? 'cut' : 'boost'
    let row = 0
    if (chart) {
      const x = center * chart.width
      while (row < ends.length && x < ends[row]) row++
      ends[row] = x + 22
    }
    const top = 8 + row * 24
    return <div key={i} className={`sw-band is-${mark.excluded ? 'protected' : icon}`}
      style={{ left: `${100 * left}%`, right: `${100 * right}%` }}>
      {(!chart || top + 24 <= chart.height) && <span style={{ top }}><Icon name={icon} size={17} /></span>}
    </div>
  })
}

// A narrow mark is only a few EQ points wide. A cubic spline keeps the line smooth, and its
// peak moves evenly with a drag instead of stepping between points.
function smoothAt(curve: Curve, f: number) {
  const p = clamp(index(f), 0, N - 1), i = Math.floor(p), t = p - i
  const [a, b, c, d] = [-1, 0, 1, 2].map(n => curve[clamp(i + n, 0, N - 1)])
  return (a * (1 - t) ** 3 + b * (4 + t * t * (3 * t - 6)) + c * (1 + 3 * t * (1 + t - t * t)) + d * t ** 3) / 6
}

// Freeze the chart at pointer-down. Audition pitch continuously, but commit a
// grip edit only on release so the loop doesn't move under the pointer.
type Drag = { id: number; node: HTMLDivElement } & (
  { at: (x: number) => number; from: number } |
  { grip: Grip; original: Mark; start: number; scale: number }
)

export function SweepDisplay({ settings, view, reverse, playing, disabled, cursor, marks, selection, shaped, holding, ended,
  seek, place, scrubbing, scrub, endScrub, children }: Props) {
  const live = useRef(cursor)
  const chartNode = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const progress = useRef<HTMLDivElement>(null)
  const flag = useRef<HTMLDivElement>(null)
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
    let last = 0, second = -1, lastLo = 0, lastHi = 0, shown = 0
    return (value: number) => {
      live.current = value
      const freq = clamp(value, low, high)
      if (freq === last) return
      const rounded = Math.round(freq)
      const x = position(freq), extent = reverse ? 1 - x : x
      head.current!.style.transform = `translateX(${100 * x}cqw) translateX(-50%)`
      progress.current!.style.transform = `scaleX(${extent})`
      if (!loop) flag.current!.style.transform = over(x)
      if (rounded !== shown) {
        shown = rounded
        const text = number(rounded)
        digits(readout.current!, text)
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
        const left = position(lo), right = position(hi)
        const band = heldBand.current!
        band.style.transform = `translateX(${100 * left}%)`
        const fill = band.firstElementChild as HTMLElement
        fill.style.transform = `translateX(max(2px - 100%, ${100 * (right - left - 1)}%))`
        if (Math.round(lo) !== lastLo || Math.round(hi) !== lastHi) {
          lastLo = Math.round(lo)
          lastHi = Math.round(hi)
          digits(detail.current!, `${number(lastLo)}–${number(lastHi)}`)
        }
      } else {
        // Only time changes with sweep mode; the ruler always shows octaves.
        const elapsed = settings.linearSeconds === undefined ? extent : fraction(reverse ? high : low, reverse ? low : high, freq, true)
        const next = Math.floor(seconds * elapsed)
        if (next !== second) digits(detail.current!, clock(next))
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
    // A free-running CSS animation cannot follow output latency, seeks or a loop wrap.
    paint(frequency)
    return true
  })
  // Cancel the frame in the same commit that stops the sweep, before a
  // stopped player can be mistaken for natural completion.
  useLayoutEffect(() => {
    if (!playing || scrubbing) return
    const run = animate(() => sample() ? fluid : Infinity)
    run(true)
    return () => run(false)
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
  // Only the shape: any strength fills the chart, a cut from the top and a boost from the bottom.
  // The default slope stays behind an edited one for comparison.
  const shape = useMemo(() => {
    if (!mark || !shaped) return
    const trace = (mark: Mark) => {
      const curve = correct([mark]), size = Math.abs(mark.db)
      return Array.from({ length: 481 }, (_, i) => `${i / 2},${(-smoothAt(curve, low * 2 ** (span * i / 480)) / size).toFixed(4)}`).join(' ')
    }
    return <svg className="sw-shape" viewBox={`0 ${mark.db < 0 ? -.1 : -1.1} 240 1.2`} preserveAspectRatio="none" aria-hidden>
      {mark.slope && <polyline className="is-default" points={trace({ ...mark, slope: undefined })} vectorEffect="non-scaling-stroke" />}
      <polyline points={trace(mark)} vectorEffect="non-scaling-stroke" />
    </svg>
  }, [mark, shaped, low, span])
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
    <div className="sw-readouts" ref={flag} style={mark && { transform: over(position(Math.sqrt(mark.lo * mark.hi))) }}>
      <div className="sw-frequency"><span className="sw-digits" role="img" ref={readout} /> <span>Hz</span></div>
      <span className="sr-only" role="status">{status()}</span>
      {overlay?.range ?? <div className={holding ? 'sw-range' : 'sw-clock'} aria-live={holding ? 'off' : undefined}>
        <span key={holding ? 'range' : 'clock'} className="sw-digits" role="img" ref={detail} /> <span>{holding ? 'Hz' : `/ ${clock(seconds)}`}</span>
      </div>}
    </div>
    <div className="sw-chart" ref={chartNode}
      {...selection ? { role: 'group', 'aria-label': 'Adjust marked frequencies' } : slider}
      title="Click or drag to listen" onKeyDown={key} onPointerDownCapture={commitField} onPointerDown={down}
      onPointerMove={e => pointer(e, false)} onPointerUp={e => pointer(e, true)} onPointerCancel={cancel}
      onLostPointerCapture={e => { if (e.target === e.currentTarget) cancel(e) }}>
      <div className="sw-axis" aria-hidden>{axis}</div>
      <Ribbon defer={playing || scrubbing || disabled} />
      {bands}
      <div className="sw-progress" ref={progress} style={{ transformOrigin: reverse ? 'right' : 'left' }} />
      <div className="sw-head" ref={head} {...selection && slider} />
      {overlay?.band ?? (!!holding && <div className="sw-held" ref={heldBand}><i /></div>)}
      {shape}
      {overlay?.handles}
      {children}
    </div>
  </div>
}
