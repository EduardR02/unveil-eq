import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { EQPlot, position } from './EQPlot'
import { ceilingHz, drawRange, floorHz, frequencyAt, minRatio, moveRange, type Grip } from './fine-range'
import { at, index, N, OCT, type Curve } from './grid'
import type { ChoiceRange, Mark } from './inference'
import { ManualFilters, ManualPoints, type Editor, type ManualProps } from './ManualFilters'
import { FineDemo, type useFineDemo } from './FineDemo'
import { scripts } from './fineDemoScript'
import { Spoken } from './demoFilm'
import { Icon, reveal } from './ui'
import type { Scope } from './peq'
import type { Axes } from './refinement'
import { center, signed, db, number } from './session'
import './fineTune.css'

type PlotProps = {
  layer: Scope; backdrop: React.ReactNode; manualReference: boolean
  curve: Curve; before?: Curve; range: ChoiceRange; onRangeChange: (range: ChoiceRange) => void
  enabled: boolean; solo: boolean; onSoloChange: (solo: boolean) => void; ready: boolean
}
type Review = {
  marks: Mark[]; strengths: number[]; audibleMarks: boolean[]; fixed: boolean
  options: React.ReactNode
  picked: Set<number>; setPicked: (next: Set<number>) => void
  pairSuggestion?: Axes
  onTry: (indices: number[]) => void; onSet: (indices: number[], strength: 0 | 1 | 'restore') => void
}
type Drag = {
  id: number; node: HTMLDivElement; grip?: Grip; origin: number; left: number; width: number
  range: ChoiceRange; next: ChoiceRange; last: ChoiceRange; frame?: number
}
const span = (N - 1) / OCT
const sounds = [
  { name: 'Sub-bass', lowHz: floorHz, highHz: 65, cue: 'the rumble beneath the beat.' },
  { name: 'Kick drum', lowHz: 60, highHz: 120, cue: 'the thump of the kick drum.' },
  { name: 'Warmth', lowHz: 100, highHz: 300, cue: 'the fullness of bass notes.' },
  { name: 'Body', lowHz: 300, highHz: 600, cue: 'the body of a guitar chord.' },
  { name: 'Vocals', lowHz: 600, highHz: 2000, cue: 'the vowels in a singer’s voice.' },
  { name: 'Presence', lowHz: 2000, highHz: 4000, cue: 'how far forward the lead vocal sounds.' },
  { name: 'Bite', lowHz: 4000, highHz: 6000, cue: 'the crack of a snare drum.' },
  { name: 'Sibilance', lowHz: 6000, highHz: 10000, cue: 'sharp “s” sounds in the vocals.' },
  { name: 'Air', lowHz: 10000, highHz: 20000, cue: 'the shimmer as cymbals fade.' },
]

const layerNames = { both: 'Full EQ', preference: 'Preference', correction: 'Correction', manual: 'Manual' }

type SweepPlot = {
  frequency: number; actions: React.ReactNode
  points: (curve: Curve, top: number) => React.ReactNode
}

function useSweepMarks({ marks, strengths, fixed, picked, setPicked, pairSuggestion, onTry, onSet }: Review,
  visible: boolean, ready: boolean, available: { i: number; hz: number }[]) {
  const group = useId()
  const spots = useMemo(() => {
    if (!visible) return
    const spots = []
    for (const { i, hz } of available) {
      const mark = marks[i], frequency = number(hz)
      const kept = strengths[i] ? `${Math.round(strengths[i] * 100)}% kept` : 'Off'
      const gain = `${mark.db > 0 ? 'Boost' : 'Cut'} ${signed(mark.db)}`
      spots.push({ i, id: `${group}-${i}`, hz, frequency, gain, kept,
        label: `Sweep mark ${i + 1}, ${frequency} Hz, ${gain}, ${kept}` })
    }
    return spots
  }, [visible, marks, strengths, group, available])
  if (!spots) return

  const selected: number[] = []
  for (const { i } of spots) if (picked.has(i)) selected.push(i)
  const count = selected.length
  const off = selected.every(i => strengths[i] === 0)
  const mixed = !off && selected.some(i => strengths[i] === 0)
  const reduced = selected.some(i => strengths[i] < 1)
  function toggle(i: number) {
    const next = new Set(picked)
    if (!next.delete(i)) next.add(i)
    setPicked(next)
  }

  const guidance = !count ? <>Some peaks and dips come from your own ears, and the sweep flattens those too. <strong>Select a dot or a mark below</strong> to hear how much to keep.</>
    : !ready ? 'Choose music above to hear your changes in the full mix.'
    : off ? <>Choose <strong>Turn on</strong> to restore saved strengths, or adjust them while you listen.</>
    : <>Choose <strong>Adjust strength</strong> to compare amounts in the full mix.</>
  const suggestionHint = fixed ? 'Two changes you can compare in the same passage.'
    : 'Two of the most pronounced changes in your sweep. They may already sound right.'

  // A dot and its checkbox share a single tab stop. Even coincident marks
  // have separate targets in the list.
  const points = (curve: Curve, top: number) => spots.map(({ i, id, hz, label }) =>
    <label key={i} htmlFor={id} title={label} className="ft-dot" data-hz={hz} data-picked={picked.has(i) || undefined}
      style={{ left: position(index(hz)), top: `${50 - at(curve, hz) * 50 / top}%` }} />)

  const actions = <div className="ft-actions" role="group" aria-label="Sweep corrections">
    {!count && pairSuggestion && <button className="ghost ft-suggest" title={suggestionHint} onClick={() =>
      setPicked(new Set([...pairSuggestion[0], ...pairSuggestion[1]]))}>Select suggested pair</button>}
    {!!count && <>
      <button className="ghost ft-clear" aria-label="Clear selection" title="Clear selection" onClick={() => setPicked(new Set())}>
        {count} selected <Icon name="close" size={15} />
      </button>
      {off || mixed ? <button className="ghost ft-on" aria-label={mixed ? 'Turn on disabled marks' : undefined}
        onClick={() => onSet(selected.filter(i => !strengths[i]), 'restore')}>
        Turn on
      </button> : reduced && <button className="ghost" onClick={() => onSet(selected, 1)}>Use 100%</button>}
      {!off && <button className="ghost" onClick={() => onSet(selected.filter(i => strengths[i]), 0)}>Turn off</button>}
    </>}
    <button className="primary" disabled={!count || !ready} onClick={() => onTry(selected)}>
      <Icon name="headphones" size={16} />Adjust strength
    </button>
  </div>

  const list = <div className="ft-marks" role="group" aria-label="Sweep marks">
    {spots.map(({ i, id, frequency, gain, kept, label }) => <label key={i} title={label} data-off={!strengths[i] || undefined}>
      <input type="checkbox" id={id} aria-label={label} checked={picked.has(i)} onChange={() => toggle(i)} />
      <span>{frequency} <small>Hz</small></span>
      <span className="ft-gain" data-cut={marks[i].db < 0 || undefined}>{gain}</span>
      <small className="ft-strength">{kept}</small>
    </label>)}
  </div>
  return { points, actions, list, guidance, frequency: count ? center(marks[selected[0]]) : spots[0]?.hz ?? 1000 }
}

function FrequencyPlot({ curve, before, layer, backdrop, range, committedRange, onRangeChange, onRangePreview, onPreviewEnd, enabled, solo, onSoloChange, ready,
  editor, manualReference, minTop, sweep, left, hasBase, demo }: PlotProps & {
  committedRange: ChoiceRange; onRangePreview: (range: ChoiceRange) => void; onPreviewEnd: () => void
  minTop: number; editor?: Editor; sweep?: SweepPlot; left?: React.ReactNode; hasBase: boolean; demo?: React.ReactNode
}) {
  const { lowHz, highHz } = range
  const low = index(lowHz), high = index(highHz)
  const traces = useMemo(() => before ? [{ curve: before, tone: 'before' }, { curve, tone: 'saved' }]
    : [{ curve, tone: 'saved' }], [before, curve])
  const [cursor, setCursor] = useState<number | null>(null)
  const frequency = cursor ?? sweep?.frequency ?? Math.round(Math.sqrt(lowHz * highHz))
  const gain = at(curve, frequency)
  const delta = before && !solo ? gain - at(before, frequency) : undefined
  const gesture = useRef<Drag | Set<string> | null>(null)
  const hint = useId(), readout = useId()

  const finish = useCallback(() => {
    const active = gesture.current
    if (!active) return
    gesture.current = null
    if (!(active instanceof Set)) {
      if (active.frame !== undefined) cancelAnimationFrame(active.frame)
      if (active.node.hasPointerCapture(active.id)) active.node.releasePointerCapture(active.id)
      onPreviewEnd()
    }
    onSoloChange(false)
  }, [onSoloChange, onPreviewEnd])
  useLayoutEffect(() => {
    if (!enabled) return
    window.addEventListener('blur', finish)
    return () => { window.removeEventListener('blur', finish); finish() }
  }, [enabled, finish])

  function select(next: ChoiceRange) {
    if (next.lowHz !== committedRange.lowHz || next.highHz !== committedRange.highHz) onRangeChange(next)
  }
  function begin(next: Drag | Set<string>) {
    gesture.current = next
    setCursor(null)
    if (ready) onSoloChange(true)
  }
  function key(e: KeyboardEvent, grip: Grip) {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const step = e.shiftKey ? 1 / 3 : 1 / 12
    const delta = ({ ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step,
      PageDown: -1, PageUp: 1, Home: -span, End: span } as Record<string, number>)[e.key]
    if (!delta) return
    e.preventDefault()
    const active = gesture.current
    if (active instanceof Set) active.add(e.key)
    else if (!active && !e.repeat) begin(new Set([e.key]))
    else return
    select(moveRange(range, grip, delta))
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || gesture.current) return
    const target = e.target as HTMLElement
    const grip = target.dataset.grip as Grip | undefined
    e.preventDefault()
    const node = e.currentTarget
    const handle = grip ? target : node
    handle.focus({ preventScroll: true })
    const { left, width } = node.getBoundingClientRect()
    node.setPointerCapture(e.pointerId)
    const origin = (e.clientX - left) / width
    const initial = grip ? range : drawRange(origin, origin)
    begin({ id: e.pointerId, node, grip, origin, left, width, range, next: initial, last: initial })
    if (!grip) select(initial)
  }
  function inspect(e: PointerEvent<HTMLDivElement>) {
    const hz = (e.target as HTMLElement).dataset.hz
    if (hz) return setCursor(Number(hz))
    const { left, width } = e.currentTarget.getBoundingClientRect()
    setCursor(frequencyAt((e.clientX - left) / width))
  }
  function dragRange(active: Drag, clientX: number) {
    // Always use the original coordinates and range, including after crossing
    // the anchor or returning from outside the captured plot.
    const end = (clientX - active.left) / active.width
    return active.grip ? moveRange(active.range, active.grip, (end - active.origin) * span) : drawRange(active.origin, end)
  }
  function pointer(e: PointerEvent<HTMLDivElement>) {
    const active = gesture.current
    if (!active) {
      if (sweep || (e.pointerType === 'mouse' && !e.buttons)) inspect(e)
      return
    }
    if (active instanceof Set || active.id !== e.pointerId) return
    const next = dragRange(active, e.clientX)
    active.next = next
    if (active.frame !== undefined || (next.lowHz === active.last.lowHz && next.highHz === active.last.highHz)) return
    active.frame = requestAnimationFrame(() => {
      if (gesture.current !== active) return
      active.frame = undefined
      const target = active.next
      if (target.lowHz === active.last.lowHz && target.highHz === active.last.highHz) return
      active.last = target
      onRangePreview(target)
    })
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    const active = gesture.current
    if (!active || active instanceof Set || active.id !== e.pointerId) return
    const finalRange = e.type === 'pointerup' ? dragRange(active, e.clientX) : null
    finish()
    if (finalRange) select(finalRange)
    // The browser took this touch over to scroll the page. Undo the new range.
    else if (e.type === 'pointercancel' && !active.grip) onRangeChange(active.range)
  }
  function slider(grip: Grip, label: string, value: number, min: number, max: number) {
    return <div role="slider" tabIndex={0} data-grip={grip} aria-label={label} title={label} aria-describedby={`${hint} ${readout}`}
      aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
      aria-valuetext={grip === 'band' ? `${number(lowHz)} to ${number(highHz)} Hz` : `${number(value)} Hz`}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setCursor(null) }}
      onKeyDown={e => key(e, grip)} />
  }

  const caption = <div className="ft-caption">
    <div className="ft-side">
      {left}
      {!sweep && <small id={hint} data-layer={layer !== 'both' || undefined}>{solo ? 'Release to hear the full mix again.'
          : layer === 'preference' ? 'Showing Balance and Fine tune only (playback is still the full EQ).'
          : layer === 'manual' ? 'Adjusting a range doesn’t change your manual filters.'
          : layer === 'correction' ? `Range adjustments don’t alter your ${hasBase ? 'starting EQ' : 'sweep corrections'}.`
          : 'Drag the top handle to shift the range.'}</small>}
    </div>
    <div className="ft-info">
      {before && <div className="ft-legend">
        <span className="ft-legend-before">{manualReference ? 'Without manual filters' : 'Before last change'}</span><span>Current</span>
      </div>}
      <div className="ft-readout" id={readout}>
        {solo ? <>Range only <strong>{number(lowHz)}–{number(highHz)} Hz</strong></>
          : <>{!before && layerNames[layer]} <strong>{number(frequency)} Hz</strong> <b>{db(gain)}</b>
            {delta !== undefined && <span className="ft-change">Change <b>{db(Math.abs(delta) < .005 ? 0 : delta)}</b></span>}</>}
      </div>
    </div>
  </div>
  return <>
    {caption}
    <EQPlot traces={traces} minTop={minTop} backdrop={backdrop} className="ft-track" id="ft-graph" role="group"
      aria-label={sweep ? 'Correction: select sweep marks' : `${layerNames[layer]}: select a frequency range`}
      tabIndex={-1} aria-describedby={sweep ? undefined : hint} onPointerDown={sweep ? inspect : start} onPointerMove={pointer}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
      onPointerLeave={e => { if (!sweep || e.pointerType !== 'touch') setCursor(null) }}
      onBlur={finish} onKeyDown={e => {
        if (e.key === 'Escape' && gesture.current) { e.preventDefault(); finish() }
      }} onKeyUp={e => {
        const active = gesture.current
        if (active instanceof Set && active.delete(e.key) && !active.size) finish()
      }}>
      {top => <>
        {!sweep && <div className="ft-window" style={{ left: position(low), width: position(high - low) }}>
          {slider('lowHz', 'Lower frequency', lowHz, floorHz, Math.floor(highHz / minRatio))}
          {slider('band', 'Move range', lowHz, floorHz, Math.round(ceilingHz * lowHz / highHz))}
          {slider('highHz', 'Upper frequency', highHz, Math.ceil(lowHz * minRatio), ceilingHz)}
        </div>}
        {!solo && (!sweep || cursor !== null) && <div className="ft-guide" aria-hidden data-inspecting={cursor !== null || undefined}
          style={{ left: position(index(frequency)) }}><i style={{ top: `${50 - gain / top * 50}%` }} /></div>}
        {sweep?.points(curve, top)}
        {editor && <ManualPoints {...editor} {...{ enabled, curve, top }} />}
        {demo}
      </>}
    </EQPlot>
    {sweep?.actions}
  </>
}

export function FineTune({ onRangeChange, onSoloPreview, onTry, upperHz, setLayer, hasBase, hasCorrection, presets, review,
  filters, onFilters, manualOpen, setManualOpen, panels, result, demo, ...plot }: PlotProps & ManualProps & {
  onSoloPreview?: (range: ChoiceRange) => void
  onTry: () => void; upperHz?: number; setLayer?: (layer: Scope) => void; hasBase: boolean; hasCorrection: boolean
  presets: React.ReactNode; result: React.ReactNode; review: Review; demo: ReturnType<typeof useFineDemo>
}) {
  const [selected, select] = useState(0)
  const { range, ready, solo, layer } = plot
  const [preview, setPreview] = useState<ChoiceRange | null>(null)
  const previewRef = useRef<ChoiceRange | null>(null)
  previewRef.current = preview
  useEffect(() => {
    if (solo && previewRef.current) onSoloPreview?.(previewRef.current)
  }, [solo, onSoloPreview])
  const displayRange = preview ?? range
  // A press on the graph just before the demo appears is meant for the graph.
  const endDemo = demo.end
  const previewRange = useCallback((next: ChoiceRange) => {
    endDemo()
    setDraft(null)
    setPreview(next)
    onSoloPreview?.(next)
  }, [onSoloPreview, endDemo])
  const clearPreview = useCallback(() => setPreview(null), [])
  const available = useMemo(() => {
    const spots = []
    for (const [i, mark] of review.marks.entries()) {
      if (review.audibleMarks[i]) spots.push({ i, hz: center(mark) })
    }
    return spots.sort((a, b) => a.hz - b.hz)
  }, [review.marks, review.audibleMarks])
  const canCheck = available.length > 0
  const sweep = useSweepMarks(review, layer === 'correction' && canCheck, ready, available)
  const editable = layer === 'both' || layer === 'manual'
  const toggleManual = useCallback((open: boolean) => {
    if (open && !editable) setLayer?.('both')
    setManualOpen(open)
  }, [editable, setLayer, setManualOpen])
  const editor = { filters, onFilters, selected, select }
  const hint = useId()
  const [draft, setDraft] = useState<{ lowHz: string; highHz: string } | null>(null)
  const low = Number(draft?.lowHz ?? displayRange.lowHz), high = Number(draft?.highHz ?? displayRange.highHz)
  const outside = upperHz !== undefined && low >= upperHz
  const midpoint = Math.sqrt(displayRange.lowHz * displayRange.highHz)
  const examples = useMemo(() => <optgroup label="Example ranges">
    {sounds.map(({ name, lowHz, highHz }) => <option key={name} value={name}>
      {name} · {lowHz >= 1000 ? `${lowHz / 1000}–${highHz / 1000} kHz` : `${lowHz}–${number(highHz)} Hz`}
    </option>)}
  </optgroup>, [])
  const example = sounds.find(s => s.lowHz === displayRange.lowHz && s.highHz === displayRange.highHz)
  const sound = example ?? sounds.findLast(s => midpoint >= s.lowHz)!
  const warning = !Number.isInteger(low) || !Number.isInteger(high) || low < floorHz || high > ceilingHz || high < floorHz
    ? `Enter whole numbers from ${floorHz} to ${number(ceilingHz)} Hz.`
    : low > ceilingHz / minRatio ? `Start at or below ${number(Math.floor(ceilingHz / minRatio))} Hz.`
    : high < low * minRatio ? `End the range at ${number(Math.ceil(low * minRatio))} Hz or higher.` : ''

  function change(next: ChoiceRange) {
    endDemo()
    setDraft(null)
    setPreview(null)
    onRangeChange(next)
  }
  // Allow either field to be edited first, without sweeping the audio through
  // the partial numbers typed on the way to an exact frequency.
  function commit() {
    if (draft && !warning) change({ lowHz: low, highHz: high })
  }
  function field(edge: 'lowHz' | 'highHz', label: string) {
    return <label>{label}
      <input type="number" inputMode="numeric" min={floorHz} max={ceilingHz} value={draft?.[edge] ?? displayRange[edge]}
        aria-invalid={!!warning} aria-describedby={hint} onFocus={e => e.currentTarget.select()}
        onChange={e => setDraft({ ...(draft ?? { lowHz: String(low), highHz: String(high) }), [edge]: e.target.value })}
        onBlur={commit} onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') { e.preventDefault(); setDraft(null) }
        }} />Hz
    </label>
  }

  const layers = setLayer && !sweep && <div className="seg ft-layers" role="group" aria-label="Graph view">
    {(['both', 'preference', 'correction', 'manual'] as const).map(key =>
      (key !== 'correction' || (hasCorrection && !canCheck)) && (key !== 'manual' || filters.length > 0) &&
      <button key={key} aria-pressed={layer === key} onClick={() => {
        if (manualOpen && (key === 'preference' || key === 'correction')) setManualOpen(false)
        setLayer(key)
      }}>{layerNames[key]}</button>)}
  </div>

  return <section className="ft" aria-label="Fine tune" data-layer={layer} data-review={!!sweep || undefined} data-solo={solo || undefined} data-demo={demo.running || undefined}>
    {sweep ? <p className="ft-guidance"><strong className="lead">Is any correction too strong?</strong> {sweep.guidance}</p>
      : <div className="ft-guidance">
        <strong className="lead">Does anything still sound off?</strong>
        {demo.part && demo.running && <Spoken lines={scripts[demo.part].lines} />}
        <button className="ghost sw-examples is-alone" data-demo onClick={event => {
          if (demo.running) return demo.end()
          if (event.detail > 1) return // The second half of a double click on Skip.
          demo.replay()
          reveal('ft-graph')
        }}>{demo.running ? 'Skip demo' : 'Replay demo'}</button>
      </div>}
    {result}
    <FrequencyPlot key={sweep ? 'review' : 'range'} {...plot} range={displayRange} committedRange={range}
      onRangeChange={change} onRangePreview={previewRange} onPreviewEnd={clearPreview} sweep={sweep} left={sweep ? review.options : layers} hasBase={hasBase}
      demo={!sweep && demo.part && <FineDemo key={demo.part} part={demo.part} begin={demo.begin} done={demo.end} />}
      minTop={filters.length && editable ? 10 : 0} editor={manualOpen && editable ? editor : undefined} />
    {sweep ? sweep.list : <div className="ft-more">
      {presets}
      <div className="ft-dock">
        <div className="ft-detail">
      <select aria-label="Choose an example sound" aria-describedby={hint} value={example?.name ?? ''} onChange={e => {
        const { lowHz, highHz } = sounds.find(s => s.name === e.currentTarget.value)!
        change({ lowHz, highHz })
      }}>
        <option value="" disabled>Custom</option>
        {examples}
      </select>
      <div className="ft-bounds">{field('lowHz', 'From')}{field('highHz', 'To')}</div>
      <button className="primary ft-adjust" disabled={!ready || !!warning || outside} onClick={onTry}>
        Adjust {number(displayRange.lowHz)}–{number(displayRange.highHz)} Hz <Icon name="next" size={16} />
      </button>
    </div>
      <p id={hint} role="status">{warning ? <span className="ft-warning">{warning}</span>
        : outside ? <>Start below {number(upperHz)} Hz or raise the upper EQ limit in Settings.</>
        : <>Listen for {sound.cue}</>}</p>
      </div>
      <ManualFilters {...editor} panels={panels} manualOpen={manualOpen} upperHz={upperHz} setManualOpen={toggleManual} />
    </div>}
  </section>
}
