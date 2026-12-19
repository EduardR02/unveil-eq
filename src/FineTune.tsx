import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { EQPlot, position } from './EQPlot'
import { ceilingHz, drawRange, floorHz, frequencyAt, minRatio, moveRange, type Grip } from './fine-range'
import { at, index, N, OCT, type Curve } from './grid'
import type { ChoiceRange, Mark } from './inference'
import { LIVE_CLIP_SECONDS } from './liveRing'
import { ManualFilters, ManualPoints, type Editor, type ManualProps } from './ManualFilters'
import { Icon } from './ui'
import type { Scope } from './peq'
import { splitMarks, type Axes } from './refinement'
import { reviewableMarks } from './sweepReview'
import { center, db, number } from './session'
import './fineTune.css'

type PlotProps = {
  layer: Scope
  curve: Curve; before?: Curve; range: ChoiceRange; onRangeChange: (range: ChoiceRange) => void
  solo: boolean; onSoloChange: (solo: boolean) => void; ready: boolean
}
type Review = {
  marks: Mark[]; strengths: number[]; fixed: boolean; changed: boolean
  picked: Set<number>; setPicked: (next: Set<number>) => void
  pairSuggestion?: Axes; openPad: (axes: Axes) => void
  onTry: (indices: number[]) => void; onSet: (indices: number[], strength: 0 | 1) => void; onReset: () => void
}
type Drag = { id: number; grip?: Grip; origin: number; left: number; width: number; range: ChoiceRange }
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

function useSweepMarks({ marks, strengths, fixed, changed, picked, setPicked, pairSuggestion, openPad, onTry, onSet, onReset }: Review,
  visible: boolean, ready: boolean, available: { i: number; hz: number }[]) {
  const group = useId()
  const spots = useMemo(() => {
    if (!visible) return
    const spots = []
    for (const { i, hz } of available) {
      const mark = marks[i], frequency = number(hz)
      const kept = strengths[i] ? `${Math.round(strengths[i] * 100)}% kept` : 'Off'
      const gain = `${mark.db > 0 ? '+' : ''}${mark.db} dB`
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
  const axes = count ? splitMarks(marks, strengths, selected) : undefined
  const grouped = axes && axes[0].length + axes[1].length > 2
  function toggle(i: number) {
    const next = new Set(picked)
    if (!next.delete(i)) next.add(i)
    setPicked(next)
  }

  const guidance = !spots.length ? 'None of these marks affect the current EQ. Check the upper limit in Settings.'
    : !count ? <>Some peaks and dips come from the shape of your ears. <strong>A smoother sweep doesn’t always sound better in music.</strong> Listen with and without a correction to decide how much to keep.</>
    : !ready ? 'Choose music above to hear how the selected corrections affect your tuning.'
    : mixed && !axes ? 'Some marks are off. Restore them to compare the whole selection, or pick two marks to adjust separately.'
    : axes ? <>Compare {grouped ? 'all selected marks' : 'both marks'} together, or adjust the two {grouped ? 'groups' : 'marks'} independently. The rest of your EQ stays the same.</>
    : count === 1 ? 'Compare your music with and without this correction. Use the slider to keep as much of it as you like.'
    : 'Compare these marks together, or pick two to adjust separately.'
  const suggestionHint = fixed ? 'Two changes you can compare in the same passage.'
    : 'Two of the most pronounced changes in your sweep. They may already sound right.'

  // A dot and its checkbox share a single tab stop. Even coincident marks
  // have separate targets in the list.
  const points = (curve: Curve, top: number) => spots.map(({ i, id, hz, label }) =>
    <label key={i} htmlFor={id} title={label} className="ft-dot" data-hz={hz} data-picked={picked.has(i) || undefined}
      style={{ left: position(index(hz)), top: `${50 - at(curve, hz) * 50 / top}%` }} />)

  const actions = <div className="ft-actions" role="group" aria-label="Sweep corrections">
    {!count && !!spots.length && <small>Select {spots.length === 1 ? 'the mark' : 'marks'} on the graph or below to compare {spots.length === 1 ? 'it' : 'them'} in your music.</small>}
    {!count && changed && <button className="ghost" title="Restore all Sweep corrections to 100%" onClick={onReset}>Restore all</button>}
    {!!count && <>
      <button className="ghost ft-clear" aria-label="Clear selection" title="Clear selection" onClick={() => setPicked(new Set())}>
        {count} selected <Icon name="close" size={15} />
      </button>
      {reduced && <button className="ghost" onClick={() => onSet(selected, 1)}>Restore to 100%</button>}
      {!off && <button className="ghost" onClick={() => onSet(selected, 0)}>Disable selected</button>}
    </>}
    {!!spots.length && !mixed && <button className={count && ready && !axes ? 'primary' : undefined}
      disabled={!count || !ready} onClick={() => onTry(selected)}>
      <Icon name="headphones" size={16} />{count > 1 ? 'Compare together' : 'Compare on vs. off'}
    </button>}
    {!count && pairSuggestion && <button className="ghost ft-suggest" title={suggestionHint} onClick={() => {
      if (ready) openPad(pairSuggestion)
      else setPicked(new Set([...pairSuggestion[0], ...pairSuggestion[1]]))
    }}>{ready ? 'Adjust suggested pair' : 'Select suggested pair'} <Icon name="next" size={16} /></button>}
    {axes && <button className="primary" disabled={!ready} onClick={() => openPad(axes)}>
      {grouped ? 'Adjust two groups' : 'Adjust two marks'} <Icon name="next" size={16} />
    </button>}
  </div>

  const list = !!spots.length && <>
    {ready && !fixed && !mixed && <p>Compare live, or try <strong>Loop last {LIVE_CLIP_SECONDS}s</strong> to hear the same passage with both settings.</p>}
    <div className="ft-marks" role="group" aria-label="Sweep marks">
      {spots.map(({ i, id, frequency, gain, kept, label }) => <label key={i} title={label} data-off={!strengths[i] || undefined}>
        <input type="checkbox" id={id} aria-label={label} checked={picked.has(i)} onChange={() => toggle(i)} />
        <span>{frequency} <small>Hz</small></span>
        {strengths[i] !== 1 && <small className="ft-strength">{kept}</small>}
        <span className="ft-gain" data-cut={marks[i].db < 0 || undefined}>{gain}</span>
      </label>)}
    </div>
  </>
  return { points, actions, list, guidance, frequency: count ? center(marks[selected[0]]) : spots[0]?.hz ?? 1000 }
}

function FrequencyPlot({ curve, before, layer, range, onRangeChange, solo, onSoloChange, ready,
  editor, manualReference, minTop, sweep, layers, hasBase }: PlotProps & {
  manualReference: boolean; minTop: number; editor?: Editor; sweep?: SweepPlot; layers?: React.ReactNode; hasBase: boolean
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
    if (!gesture.current) return
    gesture.current = null
    onSoloChange(false)
  }, [onSoloChange])
  useLayoutEffect(() => {
    window.addEventListener('blur', finish)
    return () => { window.removeEventListener('blur', finish); finish() }
  }, [finish])

  function select(next: ChoiceRange) {
    if (next.lowHz !== lowHz || next.highHz !== highHz) onRangeChange(next)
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
    const handle = grip ? target : e.currentTarget
    handle.focus({ preventScroll: true })
    const { left, width } = e.currentTarget.getBoundingClientRect()
    e.currentTarget.setPointerCapture(e.pointerId)
    const origin = (e.clientX - left) / width
    begin({ id: e.pointerId, grip, origin, left, width, range })
    if (!grip) select(drawRange(origin, origin))
  }
  function inspect(e: PointerEvent<HTMLDivElement>) {
    const hz = (e.target as HTMLElement).dataset.hz
    if (hz) return setCursor(Number(hz))
    const { left, width } = e.currentTarget.getBoundingClientRect()
    setCursor(frequencyAt((e.clientX - left) / width))
  }
  function pointer(e: PointerEvent<HTMLDivElement>) {
    const active = gesture.current
    if (!active) {
      if (sweep || (e.pointerType === 'mouse' && !e.buttons)) inspect(e)
      return
    }
    if (active instanceof Set || active.id !== e.pointerId) return
    // Always use the original coordinates and range, including after crossing
    // the anchor or returning from outside the captured plot.
    const end = (e.clientX - active.left) / active.width
    select(active.grip ? moveRange(active.range, active.grip, (end - active.origin) * span) : drawRange(active.origin, end))
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    const active = gesture.current
    if (!active || active instanceof Set || active.id !== e.pointerId) return
    if (e.type === 'pointerup') pointer(e)
    finish()
  }
  function slider(grip: Grip, label: string, value: number, min: number, max: number) {
    return <div role="slider" tabIndex={0} data-grip={grip} aria-label={label} title={label} aria-describedby={`${hint} ${readout}`}
      aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
      aria-valuetext={grip === 'band' ? `${number(lowHz)} to ${number(highHz)} Hz` : `${number(value)} Hz`}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setCursor(null) }}
      onKeyDown={e => key(e, grip)} />
  }

  return <>
    <EQPlot traces={traces} minTop={minTop} className="ft-track" role="group"
      aria-label={sweep ? 'Correction: select Sweep marks' : `${layerNames[layer]}: select a frequency range`}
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
        {editor && <ManualPoints {...editor} curve={curve} top={top} />}
      </>}
    </EQPlot>
    <div className="ft-caption">
      {!sweep && <>
        {layers}
        <small id={hint}>{solo ? 'Release to hear the full mix again.'
          : layer === 'preference' ? 'Balance and Fine tune only. You still hear the full mix.'
          : layer === 'manual' ? 'Adjust changes Preference, not your manual filters.'
          : layer === 'correction' ? `Adjust changes Preference, not your ${hasBase ? 'starting EQ' : 'Sweep corrections'}.`
          : 'Drag the top handle to move the range without resizing it.'}</small>
      </>}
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
      {sweep?.actions}
    </div>
  </>
}

export function FineTune({ onRangeChange, onTry, upperHz, setLayer, hasBase, hasCorrection, presets, review,
  filters, onFilters, manualOpen, setManualOpen, withoutManual, ...plot }: PlotProps & ManualProps & {
  onTry: () => void; upperHz?: number; setLayer?: (layer: Scope) => void; hasBase: boolean; hasCorrection: boolean
  presets: React.ReactNode; review: Review
}) {
  const [selected, select] = useState(0)
  const { range, ready, solo, layer } = plot
  const available = useMemo(() => {
    const spots = []
    const visible = reviewableMarks(review.marks, upperHz)
    for (const [i, mark] of review.marks.entries()) {
      if (visible[i]) spots.push({ i, hz: center(mark) })
    }
    return spots.sort((a, b) => a.hz - b.hz)
  }, [review.marks, upperHz])
  const canCheck = review.changed || available.length > 0
  const sweep = useSweepMarks(review, layer === 'correction' && canCheck, ready, available)
  const editable = layer === 'both' || layer === 'manual'
  const manualReference = (manualOpen || !plot.before) && layer === 'both' && filters.some(f => f.enabled && f.gain !== 0)
  const editor = { filters, onFilters, selected, select }
  const hint = useId()
  const [draft, setDraft] = useState<{ lowHz: string; highHz: string } | null>(null)
  const low = Number(draft?.lowHz ?? range.lowHz), high = Number(draft?.highHz ?? range.highHz)
  const outside = upperHz !== undefined && low >= upperHz
  const midpoint = Math.sqrt(range.lowHz * range.highHz)
  const example = sounds.find(s => s.lowHz === range.lowHz && s.highHz === range.highHz)
  const sound = example ?? sounds.findLast(s => midpoint >= s.lowHz)!
  const warning = !Number.isInteger(low) || !Number.isInteger(high) || low < floorHz || high > ceilingHz || high < floorHz
    ? `Enter whole numbers from ${floorHz} to ${number(ceilingHz)} Hz.`
    : low > ceilingHz / minRatio ? `Start at or below ${number(Math.floor(ceilingHz / minRatio))} Hz.`
    : high < low * minRatio ? `End the range at ${number(Math.ceil(low * minRatio))} Hz or higher.` : ''

  function change(next: ChoiceRange) {
    setDraft(null)
    onRangeChange(next)
  }
  // Allow either field to be edited first, without sweeping the audio through
  // the partial numbers typed on the way to an exact frequency.
  function commit() {
    if (draft && !warning) change({ lowHz: low, highHz: high })
  }
  function field(edge: 'lowHz' | 'highHz', label: string) {
    return <label>{label}
      <input type="number" inputMode="numeric" min={floorHz} max={ceilingHz} value={draft?.[edge] ?? range[edge]}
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

  return <section className="ft" aria-label="Fine tune" data-layer={layer} data-review={!!sweep || undefined} data-solo={solo || undefined}>
    {canCheck && setLayer && <div className="ft-modes" role="group" aria-label="Fine tune mode">
      <button aria-pressed={!sweep} onClick={() => { if (sweep) setLayer('both') }}>
        <Icon name="peak" size={20} />Adjust a range
      </button>
      <button aria-pressed={!!sweep} onClick={() => {
        if (manualOpen) setManualOpen(false)
        setLayer('correction')
      }}>
        <Icon name="wave" size={20} />Review sweep marks
      </button>
    </div>}
    <p className="ft-guidance">{sweep ? sweep.guidance : <>
      <strong>Does anything still sound off?</strong>{' '}
      {ready ? <>Drag on the graph to hear a range alone. Choose <b>Adjust</b> to compare changes to your preference in the full mix.</>
        : 'Choose music above to hear a range alone and compare changes in the full mix.'}
    </>}</p>
    {!sweep && <div className="ft-detail">
      <select aria-label="Choose an example sound" aria-describedby={hint} value={example?.name ?? ''} onChange={e => {
        const { lowHz, highHz } = sounds.find(s => s.name === e.currentTarget.value)!
        change({ lowHz, highHz })
      }}>
        <option value="" disabled>Custom</option>
        <optgroup label="Example ranges">
          {sounds.map(({ name, lowHz, highHz }) => <option key={name} value={name}>
            {name} · {lowHz >= 1000 ? `${lowHz / 1000}–${highHz / 1000} kHz` : `${lowHz}–${number(highHz)} Hz`}
          </option>)}
        </optgroup>
      </select>
      <div className="ft-bounds">{field('lowHz', 'From')}{field('highHz', 'To')}</div>
      <p id={hint} role="status">{warning ? <span className="ft-warning">{warning}</span>
        : outside ? <>Start below {number(upperHz)} Hz or raise the upper EQ limit in Settings.</>
        : solo ? 'Solo is quieter—don’t turn up the volume.'
        : <>Listen for {sound.cue}</>}</p>
      <button className="primary ft-adjust" disabled={!ready || !!warning || outside} onClick={onTry}>
        Adjust {number(range.lowHz)}–{number(range.highHz)} Hz <Icon name="next" size={16} />
      </button>
    </div>}
    <FrequencyPlot key={sweep ? 'review' : 'range'} {...plot} onRangeChange={change} sweep={sweep} layers={layers} hasBase={hasBase}
      before={manualReference ? withoutManual : plot.before} manualReference={manualReference}
      minTop={filters.length && editable ? 10 : 0} editor={manualOpen && editable ? editor : undefined} />
    {sweep ? sweep.list : <>
      {presets}
      <ManualFilters {...editor} manualOpen={manualOpen} upperHz={upperHz} setManualOpen={open => {
        if (open && !editable) setLayer?.('both')
        setManualOpen(open)
      }} />
    </>}
  </section>
}
