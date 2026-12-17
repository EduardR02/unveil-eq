import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { clamp, type Curve } from './grid'
import { center, correction, number, player, suspect, type Session, type Settings, type Stage, type Update } from './session'
import { duration, fraction } from './sweep-time'
import { capture, context, fading, guarded, nudge, observe, refine, reviewMark, type Review } from './sweep-model'
import { remember, undo, type Observations } from './sweep-history'
import { SweepDisplay } from './SweepDisplay'
import { limitEQ } from './upperEQ'
import { Icon, Modal, SweepMode } from './ui'
import './sweep.css'

type Props = {
  session: Session; update: Update; base: Curve; go: (stage: Stage) => void
  open: (dialog: 'guide' | 'settings') => void; active: boolean
}

const sizes = [1, 2.5, 5] as const
const strengths = ['Small', 'Medium', 'Large']
const failure = 'Could not play audio. Check your output device and try again.'
const reveal = { block: 'nearest', behavior: 'instant' } as const
const introKey = 'overtone.sweepIntro'
let introDismissed = false

const protection = 'Protect saves the mark but keeps Sweep from boosting or cutting this range.'
const reflections = 'Sound bouncing off your ear can make some high notes louder or quieter. The exact pitch varies with ear shape and headphone fit.'

function ProtectionHelp() {
  return <details className="sw-protection-help">
    <summary>When should I use Protect?</summary>
    <p>{protection}</p>
    <p>{reflections} If a spot shifts when you reposition your headphones, try protecting it.</p>
  </details>
}

type Spot = Review & { anchor: Review['mark']; manual?: boolean }
function spot(mark: Review['mark'], index: number): Spot {
  return { ...reviewMark(mark, index), anchor: mark }
}

function limit(f: number) {
  return f % 1000 === 0 ? `${f / 1000} kHz` : `${number(f)} Hz`
}

function SweepControls({ settings, change, disabled }: {
  settings: Settings; change: (next: Settings) => void; disabled: boolean
}) {
  const { low, high, pace, linearSeconds } = settings
  const [warning, setWarning] = useState('')
  function field(key: 'low' | 'high' | 'pace' | 'linearSeconds', label: string, value: number, min: number, max: number, step = 1) {
    return <input key={`${key}-${value}`} type="number" aria-label={label} inputMode={step < 1 ? 'decimal' : 'numeric'}
      min={min} max={max} step={step} defaultValue={value} required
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
  return <fieldset className="sw-controls" aria-label="Sweep controls" disabled={disabled}>
    <span className="sw-bounds">
      From {field('low', 'Low frequency in Hz', low, 20, Math.floor(high / Math.SQRT2))}
      to {field('high', 'High frequency in Hz', high, Math.ceil(low * Math.SQRT2), 20000)} Hz
    </span>
    <span className="sw-speed">
      <SweepMode settings={settings} change={change} />
      {linearSeconds === undefined
        ? <>{field('pace', 'Seconds per octave', pace, 2, 20, 0.5)} s/octave</>
        : <>{field('linearSeconds', 'Seconds per pass', linearSeconds, 2, 200)} s/pass</>}
    </span>
    {warning && <small role="alert">{warning}</small>}
  </fieldset>
}

function markButtonRef(button: HTMLButtonElement | null) {
  if (!button) return
  // Pointer-up replaces Mark with the review. Don't let a synthesized click pick an answer.
  const preventClick = (event: TouchEvent) => event.preventDefault()
  button.addEventListener('touchstart', preventClick, { passive: false })
  return () => button.removeEventListener('touchstart', preventClick)
}

export function Sweep({ session, update, base, go, open, active }: Props) {
  const { settings, marks, choices, pass, sweepUndo, upperHz } = session
  const [historyOpen, setHistoryOpen] = useState(true)
  const canUndo = !!sweepUndo?.length
  const [intro, setIntro] = useState(() => {
    if (introDismissed || marks.length || canUndo || pass > 1) return false
    try { return !localStorage.getItem(introKey) } catch { return true }
  })
  const [warnContinue, setWarnContinue] = useState(false)
  const skipConfirmed = useRef(false)
  const adjusted = marks.filter(m => !m.excluded).length
  const { low, high } = settings
  const linear = settings.linearSeconds !== undefined
  const [mainReverse, setReverse] = useState(false)
  const [loopReverse, setLoopReverse] = useState<boolean>()
  const reverse = loopReverse ?? mainReverse
  const [loopPosition, setLoopPosition] = useState<number>()
  const [scrubbing, setScrubbing] = useState(false)
  const manual = useRef<{ hz: number; ready: boolean } | null>(null)
  const [position, setPosition] = useState(low)
  const [run, setRun] = useState(0)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [holding, setHolding] = useState(0)
  const [review, setReview] = useState<Spot | null>(null)
  const [before, setBefore] = useState(false)
  const [fine, setFine] = useState(false)
  const heading = useRef<HTMLDivElement>(null)
  const instrument = useRef<HTMLDivElement>(null)
  const finePanel = useRef<HTMLDivElement>(null)
  const playbackButton = useRef<HTMLButtonElement>(null)
  const wasReviewing = useRef(false)
  const gesture = useRef<{ source: 'space' | number; press: number } | null>(null)
  const generation = useRef(0)
  const playing = run !== 0
  const start = mainReverse ? high : low, end = mainReverse ? low : high
  const cursor = clamp(position, low, high)
  const complete = cursor === end
  const editing = review && marks[review.index]
  // Old observations can be edited even after narrowing the sweep limits.
  const focus = editing ?? review?.mark
  const bounds = useMemo(() => {
    if (!focus || (focus.lo >= low && focus.hi <= high)) return settings
    const expanded = { ...settings, low: Math.min(low, focus.lo), high: Math.max(high, focus.hi) }
    if (linear) expanded.linearSeconds = duration(expanded.low, expanded.high, settings)
    return expanded
  }, [settings, focus, low, high, linear])
  const selected = useMemo(() => review && guarded(review, bounds), [review, bounds])
  const others = useMemo(() => editing ? marks.filter(m => m !== editing) : marks, [marks, editing])
  const proposed = useMemo(() => review && selected?.db ? observe(marks, review.index, selected) : others, [marks, review, selected, others])
  const beforeCurve = useMemo(() => limitEQ(correction(base, others), upperHz), [base, others, upperHz])
  const previewCurve = useMemo(() => proposed === others ? beforeCurve : limitEQ(correction(base, proposed), upperHz),
    [base, others, proposed, beforeCurve, upperHz])
  const curve = before ? beforeCurve : previewCurve
  // Match reference headroom across Before and Preview so toggling never shifts overall volume.
  const sweepPeak = useMemo(() => {
    let peak = 0
    for (const db of beforeCurve) peak = Math.max(peak, db)
    if (previewCurve !== beforeCurve) for (const db of previewCurve) peak = Math.max(peak, db)
    return peak
  }, [beforeCurve, previewCurve])
  const view = selected ? context(selected, bounds, review?.anchor) : settings
  const sign = Math.sign(selected?.db ?? 0)
  const amount = Math.abs(selected?.db ?? 0)
  const protectedSpot = selected?.excluded
  const fadingOut = !!selected && fading(selected, bounds)
  const atLow = !!selected && selected.lo <= bounds.low + 1e-6
  const atHigh = !!selected && selected.hi >= bounds.high - 1e-6
  const from = selected ? reverse ? view.high : view.low : cursor
  const to = reverse ? view.low : view.high
  const loop = !!review
  const span = duration(from, to, settings)
  const seconds = loop ? clamp(span, 2.2, 8) : span
  const playhead = selected ? clamp(loopPosition ?? center(selected), view.low, view.high) : cursor
  const offset = loop && loopPosition !== undefined ? fraction(from, to, playhead, linear) * seconds : 0
  const asking = loop && !sign

  function dismissIntro() {
    setIntro(false)
    introDismissed = true
    try { localStorage.setItem(introKey, 'seen') } catch { /* Remember for this page only. */ }
  }
  // Unlock from a gesture, but do not let a late resume restart a cancelled sweep.
  async function play() {
    const request = ++generation.current
    setPending(true)
    setError('')
    try {
      await player.unlock()
      if (request === generation.current) setRun(request)
    } catch {
      if (request === generation.current) setError(failure)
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
    if (review) setLoopPosition(target)
    else setPosition(target)
    if (playing) setRun(!review && target === end ? 0 : ++generation.current)
  }

  // A drag temporarily owns audio. Retain the transport state so release can
  // resume a running pass or leave a paused cursor exactly where it was dropped.
  function scrub(hz: number) {
    if (gesture.current || pending || !active) return
    if (!manual.current) {
      manual.current = { hz, ready: false }
      setError('')
      setScrubbing(true)
    } else {
      manual.current.hz = hz
      if (manual.current.ready) audition(hz)
    }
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
      player.scrub(hz, curve, sweepPeak)
    } catch (error) {
      endScrub(null)
      setError(error instanceof RangeError ? error.message : failure)
    }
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
      if (playing) setLoopPosition(player.frequency || playhead)
      setLoopReverse(!reverse)
      return
    }
    const f = playing ? player.frequency || end : cursor
    if (f === end) update({ pass: pass + 1 })
    setPosition(f === start ? end : f)
    setReverse(!reverse)
  }
  function begin(source: 'space' | number) {
    if (!playing || review || gesture.current !== null) return
    const f = player.frequency
    if (!f) return
    gesture.current = { source, press: f }
    setHolding(f)
  }
  function replay(press: number, at: number) {
    setPosition(at)
    change(spot({ ...capture(press, at, settings, reverse), pass }, marks.length))
  }
  function markHere() {
    // A stationary cursor is an explicit choice; there is no reaction delay.
    const mark = capture(cursor, cursor, { ...settings, delay: 0 }, reverse)
    change({ ...spot({ ...mark, pass }, marks.length), manual: true })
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
    if (gesture.current) release(gesture.current.source, end)
    else { setPosition(end); setRun(0) }
  }
  function change(next: Spot) {
    setBefore(false)
    setReview(next.override && !suspect(next.mark) ? { ...next, override: false } : next)
  }
  function describe(db: number) {
    if (!review || db === review.mark.db) return
    change({ ...review, step: 1, last: 0, override: review.override && Math.sign(db) === sign, mark: { ...review.mark, db } })
  }
  function shift(left: boolean) {
    if (!review || (left ? atLow : atHigh)) return
    change({ ...review, mark: nudge(review.mark, left !== reverse, bounds, reverse) })
  }
  function close(accept: boolean) {
    if (accept && review) update(remember(session, review.index, proposed))
    setReview(null)
    setBefore(false)
    setFine(false)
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
    if (!active) { interrupt(); setWarnContinue(false) }
    return () => { generation.current++ }
  }, [active])
  useLayoutEffect(() => () => { manual.current = null }, [])
  // Mark and the initial answers disappear after use. Start Tab on the first review control.
  useLayoutEffect(() => {
    if (loop) playbackButton.current?.focus({ preventScroll: true })
  }, [loop, asking])
  useLayoutEffect(() => {
    if (active && loop) {
      const target = fine && !protectedSpot ? finePanel : instrument
      target.current?.scrollIntoView(reveal)
    } else if (active && (playing || wasReviewing.current)) {
      // On start or return, show the heading when it fits. On short screens
      // prioritize Play and Mark, not the secondary controls below them.
      heading.current?.scrollIntoView(reveal)
      playbackButton.current?.scrollIntoView(reveal)
    }
    wasReviewing.current = loop
  }, [active, playing, loop, sign, fine, protectedSpot])
  const unlockScrub = useEffectEvent(async () => {
    const drag = manual.current
    if (!drag) return
    try {
      await player.unlock()
      if (manual.current !== drag || !active) return
      drag.ready = true
      audition(drag.hz)
    } catch {
      if (manual.current !== drag) return
      endScrub(null)
      setError(failure)
    }
  })
  // On deactivation, interrupt() must read the live frequency before this
  // cleanup stops the source. It changes run/scrubbing to end playback.
  useLayoutEffect(() => {
    if (scrubbing) {
      void unlockScrub()
      return () => player.stop()
    }
    if (!run) return
    if (!seconds) { setRun(0); return }
    try {
      player.sweep(from, to, seconds, curve, loop, sweepPeak, linear, offset)
    } catch (error) {
      setRun(0)
      setError(error instanceof RangeError ? error.message : failure)
    }
    return () => player.stop()
  }, [run, from, to, seconds, curve, loop, sweepPeak, linear, offset, scrubbing])

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || document.querySelector('dialog[open]')) return
    if (event.key === 'Escape') { pause(); return }
    if (scrubbing || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable=true]')) return
    if (review && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault()
      shift(event.key === 'ArrowLeft')
      return
    }
    if (event.code !== 'Space' || review || pending) return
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

  function guidance() {
    if (review) {
      if (selected && upperHz !== undefined && selected.lo >= upperHz) return `You can save this spot, but your EQ stops at ${limit(upperHz)}.`
      if (!sign) return 'Compare the highlighted spot with both sides of the loop. Skip it if it sounds even.'
      if (protectedSpot) return protection
      if (before) return 'Choose Preview to hear the adjustment again.'
      return editing ? 'Compare Before and Preview, then save your changes.' :
        'Compare Before and Preview. Choose Just right when the spot blends in.'
    }
    if (complete) return marks.length ? 'Check your adjustments with a sweep in reverse, or move on to music.' :
      'Sweep again in reverse, or continue to Balance if the tone sounded even.'
    if (pass > 1 && marks.length) return 'Listen for any jumps or dips that still stand out.'
    return low < 3000 && high >= 2000
      ? 'Mark brief jumps or dips in volume. A gradual rise around 2–3 kHz is normal.'
      : 'Mark spots that sound louder or quieter than the tones on either side.'
  }
  const playback = <button ref={playbackButton} className={'sw-play' + (review || playing || complete ? '' : ' primary')} disabled={!!holding} onClick={playing || pending ? pause : !review && complete ? verify : play}>
    <Icon name={playing || pending ? 'pause' : 'play'} />{pending ? 'Starting…' : playing ? 'Pause' : review ? 'Play loop' : complete ? 'Sweep again' : cursor === start ? 'Start sweep' : 'Resume'}
  </button>
  function continueToBalance() {
    if (!skipConfirmed.current && !choices.length && adjusted <= 4) {
      pause()
      setWarnContinue(true)
      return
    }
    go('Balance')
  }
  const nextStage = <button className={complete ? 'primary' : 'ghost sw-next'} aria-label="Continue to Balance" disabled={!!holding || pending} onClick={continueToBalance}>
    <span><span>Continue to </span>Balance</span> <Icon name="next" />
  </button>
  const reverseButton = <button className="ghost sw-reverse" title={review ? 'Reverse loop direction' : 'Reverse sweep direction'}
    aria-pressed={reverse} disabled={!!holding || pending} onClick={turn}><Icon name={reverse ? 'next' : 'back'} />Reverse</button>
  const heard = review && <div role="group" aria-labelledby="sw-sound">
    <h3 id="sw-sound">{sign ? 'You heard' : 'How does the spot sound?'}</h3>
    <div className="seg">
      {[-1, 1].map(choice => <button key={choice} aria-pressed={sign === choice} onClick={() => {
        if (choice !== sign) describe(choice * sizes[1])
      }}>
        <Icon name={choice < 0 ? 'peak' : 'dip'} />{choice < 0 ? 'Louder' : 'Quieter'}
      </button>)}
    </div>
  </div>
  return <section className="sw-stage" data-spot={protectedSpot ? 'protected' : sign < 0 ? 'peak' : sign > 0 ? 'dip' : undefined}>
    {active && intro && <Modal title="New to tone sweeps?" close={dismissIntro}>
      <p>A few loud notes can make a whole song sound harsh, while quiet dips can leave instruments sounding dull or hollow. Finding those spots now lets you even them out without throwing off the rest of the sound.</p>
      <p>When you hear a jump or dip in volume, hold <strong>Mark spot</strong><span className="sw-shortcut"> or <kbd>Space</kbd></span> until it passes. Release to hear the section again. A quick tap marks a short spot.</p>
      <p>Set a comfortable volume where differences are easy to hear without being loud—high notes naturally fade out, so don’t turn it up for them.</p>
      <div className="row wrap">
        <button className="primary" aria-haspopup="dialog" onClick={() => { dismissIntro(); open('guide') }}>Hear examples</button>
        <button className="ghost" onClick={dismissIntro}>Go to sweep <Icon name="next" /></button>
      </div>
    </Modal>}
    {active && warnContinue && <Modal title={adjusted ? 'Done with Sweep already?' : 'Skip the tone sweep?'} close={() => setWarnContinue(false)}>
      <p>We know this part is tedious, but don’t rush past it. It’s normal to mark several spots.</p>
      <p>Balance only shapes broad bass, mids and treble—narrow peaks and dips you leave behind can’t be fixed cleanly in the music step.</p>
      <div className="row wrap">
        <button className="primary" onClick={() => setWarnContinue(false)}>Keep sweeping</button>
        <button className="ghost" onClick={() => { skipConfirmed.current = true; setWarnContinue(false); go('Balance') }}>
          I’m sure, continue <Icon name="next" />
        </button>
      </div>
    </Modal>}
    <div className="stage-head" ref={heading}>
      <div>
        <h1>{review ? !sign || protectedSpot ? 'Review spot' : sign < 0 ? 'Soften a loud spot' : 'Lift a quiet spot' :
          complete ? 'Pass complete' : 'Tone sweep'}</h1>
        <p>{guidance()}</p>
      </div>
      {!review && <button className="ghost sw-examples" disabled={!!holding} aria-haspopup="dialog" aria-label="Hear examples" onClick={() => open('guide')}>
        <Icon name="guide" /><span><span>Hear </span>examples</span>
      </button>}
    </div>
    <div className="sw-instrument" ref={instrument}>
      <SweepDisplay key={loop ? 'review' : 'sweep'} settings={bounds} view={view} pass={selected?.pass ?? pass} reverse={reverse}
        playing={playing && !scrubbing} cursor={playhead} marks={others} selection={selected ?? undefined}
        holding={holding} ended={ended} seek={seek} {...{ scrub, endScrub, scrubbing }} place={({ lo, hi }) => {
          if (review) change({ ...review, mark: { ...review.mark, lo, hi } })
        }} />
      {review && selected ? <div className="sw-editor" role="group" aria-label="Review marked spot" inert={scrubbing}>
        <div className="sw-editor-top">
          {playback}
          {reverseButton}
          <small>Drag across the graph to listen. Use the handles to move or resize the spot.</small>
          <div className="sw-nudge" role="group" aria-label="Move the spot by 100 milliseconds">
            {[true, false].map(left => {
              const label = left !== reverse ? 'Earlier' : 'Later'
              const key = left ? 'ArrowLeft' : 'ArrowRight'
              return <button key={key} aria-keyshortcuts={key} title={`Move 100 ms ${label.toLowerCase()} (${left ? 'left' : 'right'} arrow)`}
                disabled={left ? atLow : atHigh} onClick={() => shift(left)}>
                {left && <Icon name="back" />}{label}{!left && <Icon name="next" />}
              </button>
            })}
          </div>
        </div>
        <div className={'sw-questions' + (sign ? '' : ' is-new')}>
          {!sign ? <>{heard}<button className="ghost" onClick={() => close(false)}>Skip spot</button></> :
            protectedSpot ? <>{heard}<div className="sw-guard" role="status">Protected</div></> : <>
            <div role="group" aria-labelledby="sw-listen">
              <h3 id="sw-listen">Compare</h3>
              <div className="seg">
                <button aria-pressed={before} onClick={() => setBefore(true)}>Before</button>
                <button aria-pressed={!before} onClick={() => setBefore(false)}>Preview</button>
              </div>
            </div>
            <div className="sw-strength" role="group" aria-labelledby="sw-strength">
              <h3 id="sw-strength">Adjustment <span role="status">{selected.db > 0 ? '+' : ''}{selected.db} dB target</span></h3>
              <div className="sw-refine">
                {([-1, 1] as const).map(direction => {
                  const next = refine(review, sign * direction < 0 ? -1 : 1)
                  return <button key={direction} disabled={next.mark.db === selected.db} onClick={() => change({ ...review, ...next })}>{direction < 0 ? 'Weaker' : 'Stronger'}</button>
                })}
              </div>
            </div>
          </>}
        </div>
        {(protectedSpot || suspect(selected)) && <div className="sw-warning">
          {(fadingOut || suspect(selected)) && <span role="status">{fadingOut ? 'The highest tones can fade out naturally, so Sweep won’t boost them here.' : reflections}</span>}
          {!fadingOut && <button onClick={() => change({ ...review, override: !!protectedSpot, mark: { ...review.mark, excluded: false } })}>{protectedSpot ? suspect(selected) ? 'Adjust anyway' : 'Remove protection' : 'Protect instead'}</button>}
        </div>}
        {!!sign && <div className="sw-accept">
          {!protectedSpot && <button className="ghost sw-more" aria-label="More options" aria-expanded={fine} aria-controls="sw-fine" onClick={() => setFine(!fine)}><span>More<span> options</span></span> <Icon name="chevron" size={15} /></button>}
          <button className="ghost" onClick={() => close(false)}>{editing ? 'Cancel' : 'Skip spot'}</button>
          <button className="primary" disabled={before} onClick={() => close(true)}><Icon name="check" />{protectedSpot ? 'Keep protected' : editing ? 'Save changes' : 'Just right'}</button>
        </div>}
        {!!sign && !protectedSpot && <div className="sw-fine" id="sw-fine" ref={finePanel} hidden={!fine}>
          {heard}
          <div role="group" aria-labelledby="sw-size">
            <h3 id="sw-size">Size of the difference</h3>
            <div className="seg">
              {sizes.map((db, i) => <button key={db} aria-pressed={amount === db} onClick={() => describe(sign * db)}>{strengths[i]}</button>)}
            </div>
          </div>
          <div role="group" aria-labelledby="sw-step">
            <h3 id="sw-step">Amount · {amount} dB</h3>
            <div className="sw-refine">
              <button disabled={amount <= 0.25} onClick={() => describe(sign * (amount - 0.25))}>−0.25 dB</button>
              <button disabled={amount >= (sign < 0 ? 12 : 6)} onClick={() => describe(sign * (amount + 0.25))}>+0.25 dB</button>
            </div>
          </div>
          {!suspect(selected) && <>
            <button onClick={() => change({ ...review, override: false, mark: { ...review.mark, excluded: true } })}>Protect spot</button>
            <ProtectionHelp />
          </>}
        </div>}
      </div> :
        <div className="sw-transport" inert={scrubbing}>
          <div className="sw-actions">
            {playback}
            {complete ? nextStage : !playing ? cursor !== start && <button disabled={pending} onClick={markHere}><Icon name="flag" />Mark here</button> :
              <button key="mark" ref={markButtonRef}
              className={'sw-mark' + (holding ? ' is-marking' : ' primary')}
              aria-keyshortcuts="Space" aria-describedby="sw-cue" aria-pressed={!!holding}
              onPointerDown={e => {
                if (e.button !== 0 || !e.isPrimary || gesture.current !== null) return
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
              <Icon name="flag" />{holding ? 'Marking…' : <>Mark spot<kbd>Hold Space</kbd></>}
            </button>}
          </div>
          {!complete && <div className="sw-cue" id="sw-cue">
            {holding ? 'Release when the spot ends to hear it again.' : !playing && cursor !== start
              ? 'Drag across the graph to listen, then mark the exact spot.'
              : playing ? 'Hold the button until the jump or dip ends. Release to replay it.'
              : <>Hold <span className="sw-shortcut"><strong>Space</strong> or </span><strong>Mark spot</strong> until the jump or dip ends. You can also drag across the graph to listen.</>}
          </div>}
          <div className="sw-direction-controls">
            {(playing || cursor !== start) && <button className="ghost icon" title="Back to start" aria-label="Back to start" disabled={!!holding || pending} onClick={() => seek(start)}><Icon name="rewind" size={21} /></button>}
            {!complete && reverseButton}
          </div>
        </div>}
    </div>
    {error && <p className="sw-warning" role="alert">{error}</p>}
    {!review && <div inert={scrubbing}>
      <div className="sw-options">
        <SweepControls settings={settings} change={configure} disabled={!!holding || pending} />
        {!complete && nextStage}
      </div>
      {(!!marks.length || canUndo) && <div className="sw-history-actions" role="group" aria-label="Sweep marks">
        {!!marks.length && <button className="ghost" disabled={!!holding} aria-expanded={historyOpen}
          aria-controls="sw-marks" onClick={() => setHistoryOpen(!historyOpen)}>
          Review {marks.length} {marks.length === 1 ? 'mark' : 'marks'} <Icon name="chevron" size={16} />
        </button>}
        {canUndo && <button className="ghost" disabled={!!holding || pending} onClick={() => revise(undo(session))}><Icon name="undo" />Undo</button>}
        {!complete && <button className="ghost" disabled={!!holding || pending} onClick={verify} title="Start a new pass in reverse with your saved marks"><Icon name="loop" />New pass</button>}
      </div>}
      {historyOpen && !!marks.length && <ProtectionHelp />}
      <ol className="sw-history" id="sw-marks" hidden={!historyOpen || !marks.length}>
        {historyOpen && marks.map((m, i) => <li key={i}>
          <button className="ghost sw-history-mark" data-kind={m.excluded ? 'protected' : m.db < 0 ? 'peak' : 'dip'} disabled={!!holding || pending} title="Edit and loop this spot" onClick={() => {
            if (playing) setPosition(player.frequency || end)
            change(spot(m, i))
            if (!playing) void play()
          }}>
            <Icon name={m.excluded ? 'flag' : m.db < 0 ? 'peak' : 'dip'} />
            <span>{number(center(m))} Hz</span>
            <small>{m.db < 0 ? 'Louder' : 'Quieter'}{!m.excluded && ` · ${m.db > 0 ? '+' : ''}${m.db} dB`} · Pass {m.pass}</small>
            <span>Edit</span>
          </button>
          <button className="ghost sw-protect" disabled={!!holding || pending} aria-label={`Protect ${number(center(m))} Hz`} title={m.excluded ? 'Edit protection' : 'Protect this region'} aria-pressed={m.excluded}
            onClick={() => {
              if (!m.excluded) return revise(remember(session, i, observe(marks, i, { ...m, excluded: true })))
              if (playing) setPosition(player.frequency || end)
              change(spot(m, i))
            }}>{m.excluded ? 'Protected' : 'Protect'}</button>
          <button className="ghost icon" disabled={!!holding || pending} aria-label={`Delete ${number(center(m))} Hz`} onClick={() => revise(remember(session, i, marks.filter((_, n) => n !== i)))}><Icon name="trash" /></button>
        </li>)}
      </ol>
    </div>}
  </section>
}
