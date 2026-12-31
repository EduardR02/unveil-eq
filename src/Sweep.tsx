import { memo, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { clamp, type Curve } from './grid'
import { center, signed, markLimit, number, player, sweepCurve, type Session, type Settings, type Stage, type Update } from './session'
import { channels } from './musicProfile'
import { commonPeak } from './playback-dsp'
import { suspect } from './sweep-strength'
import { duration } from './sweep-time'
import { capture, context, describe, fading, guarded, loopOffset, nudge, observe, passEndGuard, refine, resize, reviewMark, sizes, type Review } from './sweep-model'
import { remember, undo, type Observations } from './sweep-history'
import { SweepDisplay } from './SweepDisplay'
import { countAction } from './traffic'
import { SweepDemo } from './SweepDemo'
import { lines } from './demoScript'
import { Icon, SweepMode, useSweepSignal } from './ui'
import './sweep.css'

type Props = {
  session: Session; update: Update; base: Curve; go: (stage: Stage) => void
  open: (dialog: 'guide' | 'settings') => void; active: boolean
}

const strengths = ['Small', 'Medium', 'Large']
const failure = 'Couldn’t play audio. Check your output device and try again.'
const reveal = { block: 'nearest', behavior: 'instant' } as const
const introKey = 'overtone.sweepIntro'
const moreKey = 'eq.sweepMore'
const slopeSides = ['Both', 'Left', 'Right']
let introDismissed = false

const trebleDip = 'High-treble dips often change with fit, so a boost may not stay accurate.'
const treblePeak = 'High-treble peaks can move with fit. If this one does, skip or protect it.'

function ProtectionHelp({ protection }: { protection: string }) {
  return <details className="sw-protection-help">
    <summary>When should I use Protect? <Icon name="chevron" size={15} /></summary>
    <p>{protection}</p>
    <p>Try Protect if a spot moves when you reposition your headphones.</p>
  </details>
}

type Spot = Review & { anchor: Review['mark']; manual?: boolean }
function spot(mark: Review['mark'], index: number): Spot {
  return { ...reviewMark(mark, index), anchor: mark }
}

function limit(f: number) {
  return f % 1000 === 0 ? `${f / 1000} kHz` : `${number(f)} Hz`
}

function SweepControls({ settings, change }: {
  settings: Settings; change: (next: Settings) => void
}) {
  const { low, high, pace, linearSeconds } = settings
  const [warning, setWarning] = useState('')
  function field(key: 'low' | 'high' | 'pace' | 'linearSeconds', label: string, value: number, min: number, max: number, step = 1) {
    return <input key={`${key}-${value}`} type="number" aria-label={label} inputMode={step < 1 ? 'decimal' : 'numeric'}
      min={min} max={max} step={step} defaultValue={value} required
      title={key === 'high' ? 'Set this to the highest frequency you can hear. It doesn’t change your EQ.' : undefined}
      onFocus={e => { setWarning(''); e.currentTarget.select() }}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          e.currentTarget.value = String(value)
        }
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
      }}
      onBlur={({ currentTarget: input }) => {
        if (input.valueAsNumber === value) return
        if (!input.validity.valid) {
          input.value = String(value)
          setWarning(`${label}: enter ${min}–${max}${step < 1 ? ' in steps of 0.5' : ''}.`)
        } else change({ ...settings, [key]: input.valueAsNumber })
      }} />
  }
  return <div className="sw-controls">
    <span className="sw-bounds">
      From {field('low', 'Low frequency in Hz', low, 20, Math.floor(high / Math.SQRT2))}
      to {field('high', 'High frequency in Hz', high, Math.ceil(low * Math.SQRT2), 20000)} Hz
    </span>
    <span className="sw-speed">
      <SweepMode settings={settings} change={change} />
      {linearSeconds === undefined
        ? <>{field('pace', 'Seconds per octave', pace, 2, 20, 0.5)} s/octave</>
        : <>{field('linearSeconds', 'Seconds per sweep', linearSeconds, 2, 200)} s/sweep</>}
    </span>
    {warning && <small role="alert">{warning}</small>}
  </div>
}

function markButtonRef(button: HTMLButtonElement | null) {
  if (!button) return
  // Pointer-up replaces Mark with the review. Don't let a synthesized click pick an answer.
  const preventClick = (event: TouchEvent) => event.preventDefault()
  button.addEventListener('touchstart', preventClick, { passive: false })
  return () => button.removeEventListener('touchstart', preventClick)
}

export const Sweep = memo(function Sweep({ session, update, base, go, open, active }: Props) {
  const { settings, marks, pass, sweepUndo, upperHz, stereo } = session
  const imported = session.startingTarget === 'Imported'
  const protection = imported
    ? 'Protect saves the mark and keeps your imported EQ unchanged here, even if nearby marks overlap.'
    : 'Protect saves the mark but keeps Sweep from boosting or cutting this range.'
  const [signal, setSignal] = useSweepSignal()
  const pink = signal === 'pink'
  const [historyOpen, setHistoryOpen] = useState(true)
  const canUndo = !!sweepUndo?.length
  const atCapacity = marks.length >= markLimit
  const [first] = useState(() => {
    if (introDismissed || marks.length || canUndo || pass > 1) return false
    try { return !localStorage.getItem(introKey) } catch { return true }
  })
  // The silent demo plays by itself once, the first time Sweep is opened, and again only when asked to.
  const [demo, setDemo] = useState(first)
  const [demoLine, setDemoLine] = useState(0)
  const demoSeen = useRef(false)
  const [learning, setLearning] = useState(first)
  const { low, high } = settings
  const linear = settings.linearSeconds !== undefined
  const [mainReverse, setReverse] = useState(false)
  const [loopReverse, setLoopReverse] = useState<boolean>()
  const reverse = loopReverse ?? mainReverse
  const [loopPosition, setLoopPosition] = useState<number>()
  const looping = useRef(false)
  const [scrubbing, setScrubbing] = useState(false)
  const manual = useRef<{ hz: number; ready: boolean } | null>(null)
  const [position, setPosition] = useState(low)
  const [run, setRun] = useState(0)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [holding, setHolding] = useState(0)
  const [review, setReview] = useState<Spot | null>(null)
  const [before, setBefore] = useState(false)
  const [fine, setFine] = useState(() => {
    try { return localStorage.getItem(moreKey) === 'open' } catch { return false }
  })
  const [slopeSide, setSlopeSide] = useState(0)
  const heading = useRef<HTMLDivElement>(null)
  const instrument = useRef<HTMLDivElement>(null)
  const finePanel = useRef<HTMLDivElement>(null)
  const fineOpened = useRef(false)
  const playbackButton = useRef<HTMLButtonElement>(null)
  const wasReviewing = useRef(false)
  const gesture = useRef<{ source: 'space' | number; press: number } | null>(null)
  const generation = useRef(0)
  const [passEnd] = useState(() => passEndGuard())
  // Mark spot appears under the pointer that pressed Start. Ignore the rest of a double click.
  const startedAt = useRef(0)
  const playing = run !== 0
  useLayoutEffect(() => { if (playing) startedAt.current = performance.now() }, [playing])
  const start = mainReverse ? high : low, end = mainReverse ? low : high
  const cursor = clamp(position, low, high)
  const complete = cursor === end
  const editing = review && marks[review.index]
  // Narrowing the sweep mid-edit must leave both the saved and draft spots reachable.
  const bounds = useMemo(() => {
    if (!review) return settings
    const left = Math.min(low, review.anchor.lo, review.mark.lo)
    const right = Math.max(high, review.anchor.hi, review.mark.hi)
    if (left === low && right === high) return settings
    const expanded = { ...settings, low: left, high: right }
    if (linear) expanded.linearSeconds = duration(left, right, settings)
    return expanded
  }, [settings, review, low, high, linear])
  // Only a moving capture is shifted by reaction time. An existing mark
  // already has its final coordinates and any protection saved with it.
  const timing = useMemo(() => review?.manual || editing ? { ...bounds, delay: 0 } : bounds, [review?.manual, editing, bounds])
  const selected = useMemo(() => review && guarded(review, timing), [review, timing])
  const others = useMemo(() => editing ? marks.filter(m => m !== editing) : marks, [marks, editing])
  const proposed = useMemo(() => review && selected?.db ? observe(marks, review.index, selected) : others, [marks, review, selected, others])
  const without = useMemo(() => channels(sweepCurve(session, base, others), stereo), [base, others, upperHz, imported, stereo])
  const preview = useMemo(() => proposed === others ? without : channels(sweepCurve(session, base, proposed), stereo),
    [base, others, proposed, without, upperHz, imported, stereo])
  const { curve, right } = before ? without : preview
  // Both channels and both sides of the comparison share one volume reference.
  const sweepPeak = useMemo(() => Math.max(0, commonPeak(without.curve, without.right),
    preview === without ? 0 : commonPeak(preview.curve, preview.right)), [without, preview])
  const view = selected ? context(selected, bounds, review?.anchor) : settings
  const sign = Math.sign(selected?.db ?? 0)
  const amount = Math.abs(selected?.db ?? 0)
  const weakest = amount <= 0.25
  const strongest = amount >= (sign < 0 ? 12 : 6)
  const protectedSpot = selected?.excluded
  const slope = selected?.slope ?? [0, 0]
  const steepness = slopeSide ? slope[slopeSide - 1] : (slope[0] + slope[1]) / 2
  const fadingOut = !!selected && fading(selected, timing)
  const atLow = !!selected && selected.lo <= bounds.low + 1e-6
  const atHigh = !!selected && selected.hi >= bounds.high - 1e-6
  const from = selected ? reverse ? view.high : view.low : cursor
  const to = reverse ? view.low : view.high
  const loop = !!review
  const span = duration(from, to, settings)
  const seconds = loop ? clamp(span, 2.2, 8) : span
  const playhead = selected ? clamp(loopPosition ?? (playing ? from : center(selected)), view.low, view.high) : cursor

  function replayDemo() {
    setDemoLine(0)
    setLearning(true)
    setDemo(true)
  }
  // Unlock from a gesture, but do not let a late resume restart a cancelled sweep.
  async function play() {
    const request = ++generation.current
    setDemo(false)
    setPending(true)
    setError('')
    try {
      await player.unlock()
      if (request === generation.current) setRun(request)
    } catch {
      if (request === generation.current) {
        countAction('err_audio_context')
        setError(failure)
      }
    } finally {
      if (request === generation.current) setPending(false)
    }
  }
  function pause() {
    generation.current++
    gesture.current = null
    setHolding(0)
    setPending(false)
    if (manual.current) {
      endScrub(null)
    } else if (playing) {
      if (review) setLoopPosition(player.frequency || playhead)
      else setPosition(player.frequency || end)
    }
    setRun(0)
  }
  function seek(f: number) {
    if (gesture.current !== null) return
    const target = clamp(f, view.low, view.high)
    setDemo(false)
    if (review) setLoopPosition(target)
    else setPosition(target)
    if (playing) setRun(!review && target === end ? 0 : ++generation.current)
  }

  // A drag temporarily owns audio. Retain the transport state so release can
  // resume a running pass or leave a paused cursor exactly where it was dropped.
  function scrub(hz: number) {
    if (gesture.current || pending || !active) return false
    if (!manual.current) {
      manual.current = { hz, ready: false }
      setError('')
      setDemo(false)
      setScrubbing(true)
    } else {
      manual.current.hz = hz
      if (manual.current.ready) audition(hz)
    }
    return !!manual.current
  }
  function endScrub(target: number | null) {
    const drag = manual.current
    if (!drag) return
    manual.current = null
    setScrubbing(false)
    if (target === null) setRun(0)
    if (review) setLoopPosition(target ?? drag.hz)
    else {
      setPosition(target ?? drag.hz)
      if (target === end) setRun(0)
    }
  }
  function audition(hz: number) {
    try {
      player.scrub(hz, curve, sweepPeak, signal, right)
      return true
    } catch (error) {
      endScrub(null)
      if (!(error instanceof RangeError)) countAction('err_audio_context')
      setError(error instanceof RangeError ? error.message : failure)
      return false
    }
  }
  function changeSignal(next: typeof signal) {
    if (next === signal) return
    if (playing) setPosition(player.frequency || end)
    setSignal(next)
  }
  function configure(next: Settings) {
    if (next.low !== low || next.high !== high) pause()
    else if (playing) setPosition(player.frequency || end)
    update({ settings: next })
  }
  function verify() {
    setReverse(!reverse)
    setPosition(end)
    update({ pass: pass + 1 })
    if (!playing) void play()
  }
  function turn() {
    if (review) {
      setLoopReverse(!reverse)
      return
    }
    const f = playing ? player.frequency || end : cursor
    if (f === end) update({ pass: pass + 1 })
    setPosition(f === start ? end : f)
    setReverse(!reverse)
  }
  function begin(source: 'space' | number) {
    if (!playing || review || gesture.current !== null || atCapacity) return
    const f = player.frequency
    if (!f) return
    gesture.current = { source, press: f }
    setHolding(f)
  }
  function replay(press: number, at: number) {
    setPosition(at)
    change(spot({ ...capture(press, at, settings, reverse), pass, stimulus: pink ? 'noise' : 'tone' }, marks.length))
  }
  function markHere() {
    if (atCapacity) return
    // A stationary cursor is an explicit choice; there is no reaction delay.
    const mark = capture(cursor, cursor, { ...settings, delay: 0 }, reverse)
    change({ ...spot({ ...mark, pass, stimulus: pink ? 'noise' : 'tone' }, marks.length), manual: true })
    void play()
  }
  function release(source: 'space' | number, at: number) {
    if (source !== gesture.current?.source) return
    const { press } = gesture.current
    gesture.current = null
    setHolding(0)
    replay(press, at)
  }
  function ended() {
    if (!loop) countAction('sweep_end')
    if (gesture.current) release(gesture.current.source, end)
    else { setPosition(end); setRun(0); passEnd.finish(performance.now()) }
  }
  function change(next: Spot) {
    setBefore(false)
    setReview(next.override && !suspect(next.mark) ? { ...next, override: false } : next)
  }
  function adjust(size: number) {
    if (!review || (!review.automatic && size === amount)) return
    change({ ...review, ...describe(review, sign, size) })
  }
  function reshape(value: number, side = slopeSide) {
    if (!review) return
    const left = side === 2 ? slope[0] : value, right = side === 1 ? slope[1] : value
    const { slope: _, ...mark } = review.mark
    change({ ...review, mark: left || right ? { ...mark, slope: [left, right] } : mark })
  }
  function toggleFine() {
    fineOpened.current = !fine
    setFine(!fine)
    try { localStorage.setItem(moreKey, fine ? 'closed' : 'open') } catch { /* Remember for this page only. */ }
  }
  function shift(left: boolean) {
    if (!review || (left ? atLow : atHigh)) return
    change({ ...review, mark: nudge(review.mark, left !== reverse, bounds, reverse) })
  }
  function close(accept: boolean) {
    if (accept && review) {
      update(remember(session, review.index, proposed))
      if (proposed.length > marks.length) countAction('sweep_mark')
    }
    setReview(null)
    setBefore(false)
    setSlopeSide(0)
    if (editing || review?.manual || complete || pending) pause()
    setLoopPosition(undefined)
    setLoopReverse(undefined)
  }
  function revise(change: Observations) {
    if (change.marks === marks) return
    if (playing) setPosition(player.frequency || end)
    update(change)
  }

  const interrupt = useEffectEvent(pause)
  const resetRange = useEffectEvent(() => {
    setPosition(start)
    setError('')
  })
  useLayoutEffect(() => { resetRange() }, [low, high])
  useLayoutEffect(() => {
    if (!active) interrupt()
    return () => { generation.current++ }
  }, [active])
  useLayoutEffect(() => {
    if (!demo) return
    // It counts as seen once it starts, so leaving halfway doesn't bring it back.
    if (active) {
      demoSeen.current = introDismissed = true
      try { localStorage.setItem(introKey, 'seen') } catch { /* Remember for this page only. */ }
    } else if (demoSeen.current) setDemo(false)
  }, [active, demo])
  useLayoutEffect(() => () => { manual.current = null }, [])
  // Mark disappears when the loop opens. Keep focus in the editor.
  useLayoutEffect(() => {
    const button = playbackButton.current
    if (!loop || !button) return
    // The listener didn't move focus here, so don't ring the button until they do.
    button.dataset.quiet = ''
    button.focus({ preventScroll: true })
    const loud = () => { delete button.dataset.quiet }
    button.addEventListener('blur', loud, { once: true })
    return () => button.removeEventListener('blur', loud)
  }, [loop])
  useLayoutEffect(() => {
    if (active && loop) {
      // A panel remembered as open must not scroll the graph away.
      const target = fineOpened.current ? finePanel : instrument
      fineOpened.current = false
      target.current?.scrollIntoView(reveal)
    } else if (active && (playing || wasReviewing.current)) {
      // On start or return, show the heading when it fits. On short screens
      // prioritize Play and Mark, not the secondary controls below them.
      heading.current?.scrollIntoView(reveal)
      playbackButton.current?.scrollIntoView(reveal)
    }
    wasReviewing.current = loop
  }, [active, playing, loop, sign, fine, protectedSpot])
  const preparePink = useEffectEvent(() => { if (signal === 'pink') void player.preparePink(curve, sweepPeak, right) })
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(preparePink, 150) // Not on every step of an edit.
    return () => clearTimeout(timer)
  }, [active, signal, curve, right, sweepPeak])
  // Opening Sweep wakes a phone's audio. After a reload, the first tap here does. It stays awake for the first drag.
  useLayoutEffect(() => {
    if (!active || !navigator.maxTouchPoints) return
    const wake = () => void player.unlock().then(() => { stop(); preparePink() }, () => {})
    const stop = () => { for (const type of ['click', 'touchend']) document.removeEventListener(type, wake) }
    for (const type of ['click', 'touchend']) document.addEventListener(type, wake)
    player.keepAwake(true)
    return () => { stop(); player.keepAwake(false) }
  }, [active])
  const unlockScrub = useEffectEvent(async () => {
    const drag = manual.current
    if (!drag) return
    try {
      await player.unlock()
      if (manual.current !== drag || !active) return
      drag.ready = audition(drag.hz)
      if (drag.ready) {
        countAction('sweep_manual')
        if (signal === 'pink') countAction('sweep_noise')
      }
    } catch {
      if (manual.current !== drag) return
      endScrub(null)
      countAction('err_audio_context')
      setError(failure)
    }
  })
  // A playing drag and the pass it resumes share one audio lifetime. Only
  // leaving that lifetime (including a paused drop or cancellation) stops it.
  const sounding = playing || scrubbing
  useLayoutEffect(() => {
    if (sounding) return () => player.stop()
  }, [sounding])
  useLayoutEffect(() => {
    // A drag or explicit seek owns the next loop offset, unlike an EQ edit.
    looping.current = false
    if (scrubbing) void unlockScrub()
  }, [run, scrubbing])
  useLayoutEffect(() => {
    if (!run || scrubbing) return
    if (!seconds) { setRun(0); return }
    try {
      const offset = loop ? loopOffset(from, to, seconds, linear, loopPosition, looping.current) : 0
      player.sweep(from, to, seconds, curve, loop, sweepPeak, linear, offset, signal, right)
      looping.current = loop
    } catch (error) {
      setRun(0)
      if (!(error instanceof RangeError)) countAction('err_audio_context')
      setError(error instanceof RangeError ? error.message : failure)
      return
    }
    if (!loop) {
      countAction('sweep_play')
      if (signal === 'pink') countAction('sweep_noise')
    }
  }, [run, from, to, seconds, curve, right, loop, sweepPeak, linear, loopPosition, scrubbing, signal])

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || document.querySelector('dialog[open]')) return
    if (event.key === 'Escape') { setDemo(false); pause(); return }
    if (scrubbing || event.altKey || event.ctrlKey || event.metaKey) return
    // A slider keeps the focus after a drag. It needs the arrow keys, but not Space.
    if (event.target instanceof HTMLElement && event.target.closest(`input${event.code === 'Space' ? ':not([type=range])' : ''}, textarea, select, [contenteditable=true]`)) return
    if (review && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault()
      shift(event.key === 'ArrowLeft')
      return
    }
    if (event.code !== 'Space' || review || pending) return
    // Space takes over from the demo. On a button it presses that button, as everywhere.
    if ((demo || teaching) && cursor === start && !(event.target instanceof Element && event.target.closest('button, a, summary'))) {
      event.preventDefault()
      if (!event.repeat) void play()
      return
    }
    if (!playing) {
      if (!event.repeat && cursor !== start && !complete && event.target instanceof Element && event.target.closest('.sw-chart')) {
        event.preventDefault()
        markHere()
      }
      return
    }
    event.preventDefault()
    if (!event.repeat) begin('space')
  })
  const keyUp = useEffectEvent((event: KeyboardEvent) => {
    if (event.code !== 'Space' || gesture.current?.source !== 'space') return
    event.preventDefault()
    release('space', player.frequency || end)
  })
  useEffect(() => {
    if (!active) return
    const hide = () => { if (document.hidden) interrupt() }
    window.addEventListener('keydown', keyDown)
    window.addEventListener('keyup', keyUp)
    window.addEventListener('blur', interrupt)
    window.addEventListener('pagehide', interrupt)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('keydown', keyDown)
      window.removeEventListener('keyup', keyUp)
      window.removeEventListener('blur', interrupt)
      window.removeEventListener('pagehide', interrupt)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [active])

  // After the demo, and while nothing has been marked yet, the page says the few things to know before starting.
  const teaching = learning && !demo && !review && !playing && !pending && !scrubbing && !complete && !marks.length
  function guidance() {
    if (review) {
      if (selected && upperHz !== undefined && selected.lo >= upperHz) return imported
        ? `You can save this spot. Above ${limit(upperHz)}, you’ll hear only your imported EQ.`
        : `You can save this spot, but your EQ stops at ${limit(upperHz)}.`
      if (!sign) return 'Was this spot louder or quieter than both sides? If neither, skip it.'
      if (protectedSpot) return protection
      return 'Adjust until this spot blends evenly with both sides.'
    }
    if (teaching) return 'Mark sudden jumps or dips in volume. Some notes naturally sound louder or quieter. Don’t try to make every note equally loud.'
    if (complete && !marks.length) return 'Nothing stands out? Go straight to Balance.'
    if (complete) return marks.some(m => !m.excluded && m.db) ? 'Sweep again in the other direction to check your corrections, or continue to Balance.' :
      `${marks.length === 1 ? 'One protected spot.' : `${marks.length} protected spots.`} Sweep again, or go straight to Balance.`
    return low < 3000 && high >= 2000
      ? 'Mark sudden jumps or dips in volume. A gradual rise around 2–3 kHz is normal.'
      : 'Mark sudden jumps or dips in volume. Ignore gradual changes.'
  }
  const playback = <button ref={playbackButton} className={'sw-play' + (review || playing || complete ? '' : ' primary')} disabled={!!holding} onClick={playing || pending ? pause : !review && complete ? verify : play}>
    <Icon name={playing || pending ? 'pause' : 'play'} />{pending ? 'Starting…' : playing ? 'Pause' : review ? 'Play loop' : complete ? 'Sweep again' : cursor === start ? 'Start sweep' : 'Resume'}
  </button>
  const nextStage = <button className={complete ? 'primary' : 'ghost sw-next'} aria-label="Continue to Balance" disabled={!!holding || pending} onClick={() => go('Balance')}>
    <span><span>Continue to </span>Balance</span> <Icon name="next" />
  </button>
  const reverseButton = <button className="ghost sw-reverse" title={review ? 'Reverse loop direction' : 'Reverse sweep direction'}
    aria-pressed={reverse} disabled={!!holding || pending} onClick={turn}><Icon name={reverse ? 'next' : 'back'} />Reverse</button>
  // Lead with what to do and let the detail after it recede.
  const [lead, ...detail] = guidance().split(/(?<=[.?]) /)
  function nudgeButton(left: boolean) {
    const label = left !== reverse ? 'Earlier' : 'Later'
    const key = left ? 'ArrowLeft' : 'ArrowRight'
    return <button className="ghost" aria-keyshortcuts={key} title={`Move 100 ms ${label.toLowerCase()} (${left ? 'left' : 'right'} arrow)`}
      disabled={left ? atLow : atHigh} onClick={() => shift(left)}>
      {left && <Icon name="back" />}{label}{!left && <Icon name="next" />}
    </button>
  }
  // Changing anything on the page ends the demo too, so it never plays beside something real.
  function takeOver(event: { target: EventTarget }) {
    if (demo && event.target instanceof Element && event.target.closest('button, input')) setDemo(false)
  }
  const showDemo = demo && active && !review
  return <section className="sw-stage" data-spot={protectedSpot ? 'protected' : sign < 0 ? 'peak' : sign > 0 ? 'dip' : undefined}
    data-lesson={showDemo || teaching || undefined} onClickCapture={takeOver} onFocusCapture={event => { if (event.target instanceof HTMLInputElement) takeOver(event) }}>
    <div className="sw-intro" ref={heading}>
      <h1>{review ? 'Review spot' : pink ? 'Pink noise sweep' : 'Tone sweep'}</h1>
      {showDemo ? <>
        <div className="sr-only" role="note" aria-label="Recorded demo · No sound"><ol>{lines.map(({ text }) => <li key={text}>{text}</li>)}</ol></div>
        <p className="lead sw-line" key={demoLine} aria-hidden>{lines[demoLine].text}</p>
        <p><button className="ghost sw-examples is-alone">Skip demo</button></p>
      </> : <>
        <p className="lead">{lead}</p>
        <p>{detail.join(' ')} {!review && <button className={'ghost sw-examples' + (detail.length ? '' : ' is-alone')} disabled={!!holding} aria-haspopup="dialog" onClick={() => open('guide')}>Hear examples</button>}
          {!review && !playing && !pending && !scrubbing && <> <button className="ghost sw-examples sw-replay" onClick={replayDemo}>Replay demo</button></>}</p>
      </>}
    </div>
    <div className="sw-instrument" ref={instrument}>
      <SweepDisplay key={loop ? 'review' : 'sweep'} settings={bounds} view={view} reverse={reverse}
        playing={playing && !scrubbing} disabled={!active || pending} cursor={playhead} marks={others} selection={selected ?? undefined}
        shaped={fine && !!sign && !protectedSpot}
        holding={holding} ended={ended} seek={seek} {...{ scrub, endScrub, scrubbing }} place={range => {
          if (review) change({ ...review, mark: resize(review, range) })
        }}>
        {showDemo && <SweepDemo low={low} high={high} line={setDemoLine} done={() => setDemo(false)} />}
      </SweepDisplay>
      {review && selected ? <div key="editor" className="sw-editor" role="group" aria-label="Review marked spot" inert={scrubbing}>
        <div className="sw-transport">
          <small className="sw-side">Drag the graph to listen. Drag the edges to fit the spot.</small>
          <div className="sw-dock" role="group" aria-label="Play or move the spot">
            {nudgeButton(true)}
            {playback}
            {nudgeButton(false)}
          </div>
          <div className="sw-side">{reverseButton}</div>
        </div>
        <div className="sw-questions" data-open={!sign || undefined}>
          <div role="group" aria-labelledby="sw-sound">
            <h3 id="sw-sound">You heard</h3>
            <div className="seg">
              {[-1, 1].map(choice => <button key={choice} aria-pressed={sign === choice} onClick={() => {
                if (choice !== sign) change({ ...review, ...describe(review, choice) })
              }}>
                <Icon name={choice < 0 ? 'peak' : 'dip'} />{choice < 0 ? 'Louder' : 'Quieter'}
              </button>)}
            </div>
          </div>
          {!sign ? null :
            protectedSpot ? <div className="sw-guard" role="status">Protected</div> : <>
              <div role="group" aria-labelledby="sw-listen">
                <h3 id="sw-listen">Compare</h3>
                <div className="seg sw-compare">
                  <button aria-pressed={before} onClick={() => setBefore(true)}>Without this mark</button>
                  <button aria-pressed={!before} onClick={() => setBefore(false)}>Preview</button>
                </div>
              </div>
              <div role="group" aria-labelledby="sw-strength">
                <div className="sw-label">
                  <h3 id="sw-strength" aria-live="polite">
                    <Icon name={sign < 0 ? 'cut' : 'boost'} size={17} />{sign < 0 ? 'Cut' : 'Boost'}
                    <span>{signed(selected.db)}</span>
                  </h3>
                  <button className="ghost" aria-label="More options" aria-expanded={fine} aria-controls="sw-fine" onClick={toggleFine}>
                    More <Icon name="chevron" size={15} />
                  </button>
                </div>
                <div className="sw-refine">
                  <button disabled={weakest} onClick={() => change({ ...review, ...refine(review, sign < 0 ? 1 : -1) })}>Weaker</button>
                  <button disabled={strongest} onClick={() => change({ ...review, ...refine(review, sign < 0 ? -1 : 1) })}>Stronger</button>
                </div>
              </div>
            </>}
          <div className="sw-finish">
            <button className="ghost" onClick={() => close(false)}>{editing ? 'Cancel' : 'Skip spot'}</button>
            {!!sign && <button className="primary sw-save" onClick={() => close(true)}><Icon name="check" />{protectedSpot ? 'Keep protected' : editing ? 'Save changes' : 'Save spot'}</button>}
          </div>
          {!!sign && !protectedSpot && <div className="sw-fine" id="sw-fine" ref={finePanel} hidden={!fine}>
            <div role="group" aria-labelledby="sw-size">
              <h3 id="sw-size">Preset</h3>
              <div className="seg">
                {sizes.map((db, i) => <button key={db} aria-pressed={amount === db} onClick={() => adjust(db)}>{strengths[i]}</button>)}
              </div>
            </div>
            <div role="group" aria-labelledby="sw-step">
              <h3 id="sw-step">{sign < 0 ? 'Cut' : 'Boost'} amount · {amount} dB</h3>
              <div className="sw-refine">
                <button disabled={weakest} onClick={() => adjust(amount - 0.25)}>−0.25 dB</button>
                <button disabled={strongest} onClick={() => adjust(amount + 0.25)}>+0.25 dB</button>
              </div>
            </div>
            <div className="sw-slope" role="group" aria-labelledby="sw-slope">
              <div className="sw-label">
                <h3 id="sw-slope">Slope</h3>
                {selected.slope && <button className="ghost" aria-label="Reset slope" onClick={() => {
                  reshape(0, 0)
                  // Reset disappears. Keep focus beside it.
                  finePanel.current?.querySelector('input')?.focus({ preventScroll: true })
                }}>Reset</button>}
              </div>
              <div className="sw-shaper">
                <div className="seg">
                  {slopeSides.map((side, i) => <button key={side} aria-pressed={slopeSide === i} onClick={() => setSlopeSide(i)}>{side}</button>)}
                </div>
                <label className="sw-slider">
                  Gentler
                  <input type="range" min={-1} max={1} step={0.1} value={steepness} aria-label={`Slope, ${slopeSide ? slopeSides[slopeSide].toLowerCase() + ' side' : 'both sides'}`}
                    aria-valuetext={steepness ? `${Math.round(100 * Math.abs(steepness))}% ${steepness < 0 ? 'gentler' : 'steeper'}` : 'Normal'}
                    onChange={e => reshape(e.currentTarget.valueAsNumber)} />
                  Steeper
                </label>
              </div>
            </div>
            {!suspect(selected) && <div className="sw-protection">
              <button onClick={() => change({ ...review, override: false, mark: { ...review.mark, excluded: true } })}>Protect spot</button>
              <ProtectionHelp protection={protection} />
            </div>}
          </div>}
        </div>
        {(protectedSpot || suspect(selected)) && <div className="sw-warning">
          {(fadingOut || suspect(selected)) && <span role="status">{fadingOut ? 'The highest frequencies can fade out naturally, so Sweep won’t boost them here.' : sign > 0 ? trebleDip : treblePeak}</span>}
          {!fadingOut && <button onClick={() => change({ ...review, override: !!protectedSpot, mark: { ...review.mark, excluded: !protectedSpot && sign < 0 } })}>{protectedSpot ? suspect(selected) ? 'Adjust anyway' : 'Remove protection' : 'Protect instead'}</button>}
        </div>}
      </div> :
        <div key="transport" className="sw-transport" inert={scrubbing}>
          <div className="sw-side" {...(marks.length || canUndo) && { role: 'group', 'aria-label': 'Sweep marks' }}>
            {!!marks.length && <button className="ghost" disabled={!!holding} aria-expanded={historyOpen}
              aria-controls="sw-marks" onClick={() => setHistoryOpen(!historyOpen)}>
              Review {marks.length} {marks.length === 1 ? 'mark' : 'marks'} <Icon name="chevron" size={16} />
            </button>}
            {canUndo && <button className="ghost" disabled={!!holding || pending} onClick={() => revise(undo(session))}><Icon name="undo" />Undo</button>}
          </div>
          <div className="sw-dock">
          {(playing || cursor !== start) && <button className="ghost icon" title="Back to start" aria-label="Back to start" disabled={!!holding || pending} onClick={() => seek(start)}><Icon name="rewind" size={21} /></button>}
          <div className="sw-actions" onPointerDownCapture={() => passEnd.press(performance.now())}
            onKeyDownCapture={e => passEnd.press(performance.now(), e.repeat)}
            onClickCapture={e => { if (complete && passEnd.blocks(performance.now())) e.stopPropagation() }}>
            {playback}
            {complete ? nextStage : !playing ? cursor !== start && <button disabled={pending || atCapacity} onClick={markHere}><Icon name="flag" />Mark here</button> :
              <button key="mark" ref={markButtonRef} disabled={atCapacity}
              className={'sw-mark' + (holding ? ' is-marking' : ' primary')}
              aria-keyshortcuts="Space" aria-describedby="sw-cue" aria-pressed={!!holding}
              onPointerDown={e => {
                if (e.button !== 0 || !e.isPrimary || gesture.current !== null || performance.now() - startedAt.current < 350) return
                e.currentTarget.setPointerCapture(e.pointerId)
                begin(e.pointerId)
              }} onPointerUp={e => release(e.pointerId, player.frequency || end)}
              onLostPointerCapture={e => { if (gesture.current?.source === e.pointerId) pause() }}
              onClick={e => {
                // Enter and assistive activation have no pointer down/up pair.
                if (e.detail !== 0 || gesture.current) return
                const f = player.frequency
                if (f) replay(f, f)
              }}
              onContextMenu={e => e.preventDefault()}>
              <Icon name="flag" />{holding ? 'Marking…' : <>Mark spot<kbd>Space</kbd></>}
            </button>}
          </div>
          {!complete && reverseButton}
          </div>
          <div className="sw-side">
            {!complete && nextStage}
          </div>
          {!complete && <div className="sw-cue" id="sw-cue">
            {atCapacity ? `This session has ${markLimit} marks. Delete one below to mark a new spot.`
              : holding ? 'Release when the change ends.'
              : playing ? 'Hold through any jump or dip.'
              : showDemo ? null
              : teaching ? 'Keep the volume low, even if the tone fades.'
              : cursor === start && <>Hold <strong>Mark spot</strong><span className="sw-shortcut"> or <strong>Space</strong></span> through any jump or dip.</>}
          </div>}
        </div>}
    </div>
    {error && <p className="sw-warning" role="alert">{error}</p>}
    {(!!session.choices.length || session.balanceEnd !== undefined || !!session.reviews?.length) && <p className="sw-note">
      Sweep plays your original marks at full strength, without Balance or music edits.
      {!!session.reviews?.length && ' Changing a mark resets only its own music adjustment.'}
    </p>}
    {!review && <div inert={scrubbing}>
      <fieldset className="sw-options" aria-label="Sweep controls" disabled={!!holding || pending}>
        <SweepControls settings={settings} change={configure} />
        <div className="seg sw-signal" role="group" aria-label="Sweep sound">
          <button type="button" aria-pressed={!pink} onClick={() => changeSignal('sine')} title="A single tone at the cursor frequency">Tone</button>
          <button type="button" aria-pressed={pink} onClick={() => changeSignal('pink')} title="A narrow band of pink noise, roughly matching the frequency resolution of human hearing.">Pink noise 1/6 oct</button>
        </div>
      </fieldset>
      <ol className="sw-history" id="sw-marks" hidden={!historyOpen || !marks.length}>
        {historyOpen && marks.map((m, i) => ({ m, i })).sort((a, b) => center(a.m) - center(b.m)).map(({ m, i }) => <li key={i}>
          <button className="ghost sw-history-mark" data-kind={m.excluded ? 'protected' : m.db < 0 ? 'cut' : 'boost'} disabled={!!holding || pending}
            title="Edit and loop this spot" onClick={() => {
            if (playing) setPosition(player.frequency || end)
            change(spot(m, i))
            if (!playing) void play()
          }}>
            <i><Icon name={m.excluded ? 'flag' : m.db < 0 ? 'cut' : 'boost'} size={18} /></i>
            <strong>{m.excluded ? 'No change' : <>{m.db < 0 ? 'Cut' : 'Boost'} <b>{signed(m.db)}</b></>}</strong>
            <small>{number(center(m))} Hz</small>
            <span>Edit</span>
          </button>
          <button className="ghost sw-protect" disabled={!!holding || pending} aria-label={`Protect ${number(center(m))} Hz`} title={m.excluded ? 'Edit protection' : 'Protect this spot'} aria-pressed={m.excluded}
            onClick={() => {
              if (!m.excluded) return revise(remember(session, i, observe(marks, i, { ...m, excluded: true })))
              if (playing) setPosition(player.frequency || end)
              change(spot(m, i))
            }}>{m.excluded ? 'Protected' : 'Protect'}</button>
          <button className="ghost icon" disabled={!!holding || pending} aria-label={`Delete ${number(center(m))} Hz`} onClick={() => revise(remember(session, i, marks.filter((_, n) => n !== i)))}><Icon name="trash" /></button>
        </li>)}
      </ol>
      {historyOpen && !!marks.length && <ProtectionHelp protection={protection} />}
    </div>}
  </section>
})
