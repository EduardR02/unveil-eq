import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { clamp, hz, N, type Curve } from '../grid'
import { Ribbon } from '../Ribbon'
import { number, player } from '../session'
import { Icon } from '../ui'
import { More, type StartProps } from './More'

const low = 200, high = 16000, opening = 320, octaves = Math.log2(high / low), pace = 1.75 // seconds per octave
const at = (f: number) => clamp(Math.log2(f / low) / octaves, 0, 1)
const pitch = (x: number) => low * 2 ** (octaves * clamp(x, 0, 1))
const failure = 'Couldn’t play audio. Check your output device and try again.'

// Quieter than the sweep, most of all around 3.5 kHz, where ears are most sensitive. It starts 36 dB lower still.
const quiet = 36, rise = 0.45
const level = (i: number) => { const x = Math.log2(hz(i) / 3500); return -3 - 5 * Math.exp(-x * x) - 3 * clamp(Math.log2(hz(i) / 300), 0, 1) }
const steps = 24, softer: Curve[] = []
const curveAt = (drop: number) => softer[Math.round(drop / quiet * steps)] ??= Float64Array.from({ length: N }, (_, i) => level(i) - Math.round(drop / quiet * steps) * quiet / steps)
/** A pass that begins `drop` dB below its level and reaches it within a third of an octave. */
const gentle = (from: number, drop: number): Curve => Float64Array.from({ length: N }, (_, i) => level(i) - drop * clamp(1 - Math.log2(hz(i) / from) * 3, 0, 1))

// The keyboard can take over from here, but a pointer needs no ring.
function quietly(node: HTMLElement) {
  node.dataset.quiet = ''
  node.focus({ preventScroll: true })
}

type Mode = 'idle' | 'drag' | 'pass'

export function HearNow(props: StartProps) {
  const [mode, setMode] = useState<Mode>('idle')
  const [heard, setHeard] = useState(false)
  const [error, setError] = useState('')
  const stage = useRef<HTMLDivElement>(null), wave = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null)
  const slider = useRef<HTMLDivElement>(null), readout = useRef<HTMLSpanElement>(null), flag = useRef<HTMLDivElement>(null)
  // Everything that changes per frame stays out of React.
  const now = useRef({ hz: opening, lo: opening, hi: opening, since: 0, seconds: 0, mode: 'idle' as Mode, ready: false, request: 0 })
  const press = useRef<{ id: number; x: number; time: number; moved: boolean; knob: boolean; was: Mode } | null>(null)

  const paint = useCallback(() => {
    const { hz, lo, hi } = now.current, box = stage.current!, width = box.clientWidth, x = at(hz) * width
    head.current!.style.transform = `translateX(${x}px)`
    const half = flag.current!.offsetWidth / 2
    flag.current!.style.transform = `translateX(${clamp(x - half, 0, width - 2 * half)}px)`
    const text = number(hz)
    if (readout.current!.textContent !== text) {
      readout.current!.textContent = text
      slider.current!.setAttribute('aria-valuenow', String(Math.round(hz)))
      slider.current!.setAttribute('aria-valuetext', `${text} hertz`)
    }
    const edge = (innerWidth > width ? (wave.current!.offsetWidth - width) / 2 : 0)
    wave.current!.style.setProperty('--lo', `${edge + at(lo) * width}px`)
    wave.current!.style.setProperty('--hi', `${edge + at(hi) * width}px`)
  }, [])
  useLayoutEffect(() => {
    paint()
    const observer = new ResizeObserver(paint)
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [paint])

  const enter = useCallback((next: Mode) => {
    now.current.mode = next
    setMode(next)
  }, [])
  const stop = useCallback(() => {
    const state = now.current
    state.request++
    state.ready = false
    player.stop()
    enter('idle')
  }, [enter])
  function fail(error: unknown) {
    stop()
    setError(error instanceof RangeError ? error.message : failure)
  }
  const drop = () => quiet * clamp(1 - (performance.now() - now.current.since) / 1000 / rise, 0, 1)

  function hearHere() {
    const state = now.current
    if (!state.ready) return
    try { player.scrub(state.hz, curveAt(drop()), 0) } catch (error) { fail(error) }
  }
  async function drag() {
    const state = now.current, request = ++state.request
    setError('')
    enter('drag')
    if (state.ready && player.playing) return hearHere()
    try {
      await player.unlock()
      if (request !== state.request) return
      state.ready = true
      state.since = performance.now()
      hearHere()
    } catch (error) { if (request === state.request) fail(error) }
  }
  async function pass() {
    const state = now.current, request = ++state.request, going = state.ready && state.mode === 'drag'
    if (state.hz > high * 0.97) state.hz = opening
    setError('')
    enter('pass')
    try {
      await player.unlock()
      if (request !== state.request) return
      state.ready = true
      const from = state.hz
      player.sweep(from, high, Math.log2(high / from) * pace, gentle(from, going ? drop() : quiet), false, 0)
    } catch (error) { if (request === state.request) fail(error) }
  }

  // One frame loop while anything sounds.
  const sounding = mode !== 'idle'
  useEffect(() => {
    if (!sounding) return
    let id = 0, last = performance.now()
    function frame(time: number) {
      const state = now.current
      if (state.ready) {
        state.seconds += Math.min(0.1, (time - last) / 1000)
        if (state.mode === 'pass') {
          const f = player.frequency
          if (!f) { state.hz = high; state.hi = high; paint(); stop(); return }
          state.hz = f
        } else if (drop() > 0 || performance.now() - state.since < 700) hearHere()
        state.lo = Math.min(state.lo, state.hz)
        state.hi = Math.max(state.hi, state.hz)
        // Two octaves or four seconds are enough to know what this is.
        if (Math.log2(state.hi / state.lo) > 2 || state.seconds > 4) setHeard(true)
      }
      last = time
      paint()
      id = requestAnimationFrame(frame)
    }
    id = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(id)
  }, [sounding, paint, stop])
  useEffect(() => {
    const quit = () => { if (now.current.mode !== 'idle') stop() }, hide = () => { if (document.hidden) quit() }
    window.addEventListener('blur', quit)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('blur', quit)
      document.removeEventListener('visibilitychange', hide)
      now.current.request++
      player.stop()
    }
  }, [stop])
  // Once a phone is awake, the next finger is heard as soon as it goes down.
  useEffect(() => {
    if (!navigator.maxTouchPoints) return
    player.keepAwake(true)
    return () => player.keepAwake(false)
  }, [])

  function down(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary || press.current) return
    const { left, width } = event.currentTarget.getBoundingClientRect(), state = now.current
    const knob = !!(event.target as HTMLElement).closest('button')
    press.current = { id: event.pointerId, x: event.clientX, time: performance.now(), moved: false, knob, was: state.mode }
    event.currentTarget.setPointerCapture(event.pointerId)
    if (knob) { // Its click plays or pauses. Dragging it works like dragging anywhere else.
      quietly((event.target as HTMLElement).closest('button')!)
      return
    }
    event.preventDefault()
    quietly(slider.current!)
    state.hz = pitch((event.clientX - left) / width)
    paint()
    void drag()
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const held = press.current
    if (held?.id !== event.pointerId) return
    if (!held.moved && Math.abs(event.clientX - held.x) < 5) return
    const { left, width } = event.currentTarget.getBoundingClientRect(), state = now.current
    if (!held.moved && held.knob) void drag()
    held.moved = true
    state.hz = pitch((event.clientX - left) / width)
    paint()
    hearHere()
  }
  function up(event: PointerEvent<HTMLDivElement>) {
    const held = press.current
    if (held?.id !== event.pointerId) return
    press.current = null
    if (event.type !== 'pointerup') { if (now.current.mode === 'drag') stop(); return }
    // A click plays on from there. So does a phone's first drag, which stays silent until the finger lifts.
    if (!held.moved && held.knob) { if (held.was === 'idle') void pass(); else stop() }
    else if (!held.moved && performance.now() - held.time < 350 || !now.current.ready) void pass()
    else stop()
  }
  const nudge = useRef(0)
  function key(event: KeyboardEvent<HTMLElement>) {
    delete event.currentTarget.dataset.quiet
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key], state = now.current
    if (event.key === 'Escape') { stop(); return }
    if (event.key === ' ') {
      event.preventDefault()
      if (state.mode === 'idle') void pass()
      else stop()
      return
    }
    if (!step) return
    event.preventDefault()
    state.hz = clamp(state.hz * 2 ** (step / (event.shiftKey ? 3 : 12)), low, high)
    paint()
    if (state.mode === 'drag') hearHere()
    else void drag()
    window.clearTimeout(nudge.current)
    nudge.current = window.setTimeout(stop, 450)
  }
  useEffect(() => () => window.clearTimeout(nudge.current), [])

  const [lead, more] = sounding ? ['Does it suddenly get louder or quieter?', 'Drag back to hear a spot again.']
    : heard ? ['Hear a jump? Mark it.', 'The jumps depend on your ears. Unveil EQ works out the corrections.']
    : ['Put headphones on and press play.', 'Hear where your headphones get louder or quieter than they should.']
  return <section className="st st-b" data-mode={mode} data-heard={heard || undefined}>
    <h1>Tune your headphones by ear</h1>
    <div className="st-lead" aria-live="polite"><p data-on key={lead}>{lead}</p></div>
    <div className="st-stage sb-stage" ref={stage} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}>
      <div className="sb-wave" ref={wave}><Ribbon /></div>
      <div className="sb-axis" aria-hidden><span>Bass</span><span>Treble</span></div>
      <div className="sb-flag" ref={flag} aria-hidden><span ref={readout} /> <small>Hz</small></div>
      <div className="sb-head" ref={head}>
        <div className="sb-line" ref={slider} role="slider" tabIndex={0} aria-label="Pitch" aria-valuemin={low} aria-valuemax={high} aria-valuenow={opening} onKeyDown={key} />
        <button type="button" className="sb-knob" aria-label={sounding ? 'Pause' : 'Play a tone'} onKeyDown={event => { delete event.currentTarget.dataset.quiet }} onClick={event => {
          if (event.detail) return // The pointer has already done it.
          if (sounding) stop()
          else void pass()
        }}><Icon name={mode === 'idle' ? 'play' : mode === 'drag' ? 'axis' : 'pause'} size={24} /></button>
      </div>
    </div>
    <p className="st-how" key={more}>{error ? <span role="alert">{error}</span> : more}</p>
    <button className="st-next" onClick={props.begin}>Start tuning<Icon name="next" size={22} /></button>
    <More {...props} />
  </section>
}
