import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { EQPlot, position } from './EQPlot'
import { ceilingHz, drawRange, floorHz, frequencyAt, minRatio, moveRange, type Grip } from './fine-range'
import { at, index, N, OCT, type Curve } from './grid'
import type { ChoiceRange } from './inference'
import { ManualFilters, ManualPoints, type Editor, type ManualProps } from './ManualFilters'
import { Icon } from './ui'
import type { Scope } from './peq'
import { db, number } from './session'
import './fineTune.css'

type PlotProps = {
  layer: Scope
  curve: Curve; before?: Curve; range: ChoiceRange; onRangeChange: (range: ChoiceRange) => void
  solo: boolean; onSoloChange: (solo: boolean) => void; ready: boolean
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

function FrequencyPlot({ curve, before, layer, range, onRangeChange, solo, onSoloChange, ready,
  editor, manualReference, minTop }: PlotProps & {
  manualReference: boolean; minTop: number; editor?: Editor
}) {
  const { lowHz, highHz } = range
  const low = index(lowHz), high = index(highHz)
  const traces = useMemo(() => before ? [{ curve: before, tone: 'before' }, { curve, tone: 'saved' }]
    : [{ curve, tone: 'saved' }], [before, curve])
  const [cursor, setCursor] = useState<number | null>(null)
  const [listened, setListened] = useState(false)
  const frequency = cursor ?? Math.round(Math.sqrt(lowHz * highHz))
  const gain = at(curve, frequency)
  const delta = before && !solo ? gain - at(before, frequency) : undefined
  const gesture = useRef<Drag | Set<string> | null>(null)
  const hint = useId(), readout = useId()

  const finish = useCallback(() => {
    if (!gesture.current) return
    gesture.current = null
    setListened(true)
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
  function pointer(e: PointerEvent<HTMLDivElement>) {
    const active = gesture.current
    if (!active) {
      if (e.pointerType === 'mouse' && !e.buttons) {
        const { left, width } = e.currentTarget.getBoundingClientRect()
        setCursor(frequencyAt((e.clientX - left) / width))
      }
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
    <EQPlot traces={traces} minTop={minTop} className="ft-track" role="group" aria-label={`${layerNames[layer]}: select a frequency range`}
      tabIndex={-1} aria-describedby={hint} onPointerDown={start} onPointerMove={pointer}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onPointerLeave={() => setCursor(null)}
      onBlur={finish} onKeyDown={e => {
        if (e.key === 'Escape' && gesture.current) { e.preventDefault(); finish() }
      }} onKeyUp={e => {
        const active = gesture.current
        if (active instanceof Set && active.delete(e.key) && !active.size) finish()
      }}>
      {top => <>
        <div className="ft-window" style={{ left: position(low), width: position(high - low) }}>
          {slider('lowHz', 'Lower frequency', lowHz, floorHz, Math.floor(highHz / minRatio))}
          {slider('band', 'Move range', lowHz, floorHz, Math.round(ceilingHz * lowHz / highHz))}
          {slider('highHz', 'Upper frequency', highHz, Math.ceil(lowHz * minRatio), ceilingHz)}
        </div>
        {!solo && <div className="ft-guide" aria-hidden data-inspecting={cursor !== null || undefined}
          style={{ left: position(index(frequency)) }}><i style={{ top: `${50 - gain / top * 50}%` }} /></div>}
        {editor && <ManualPoints {...editor} curve={curve} top={top} />}
      </>}
    </EQPlot>
    <div className="ft-caption">
      <p id={hint}>{solo ? 'Release to hear the full mix again.' : listened
        ? <>Choose <strong>Adjust</strong> above the graph to hear more or less of this range.</>
        : 'Drag the top handle to move the range without changing its width.'}</p>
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
  </>
}

export function FineTune({ onRangeChange, onTry, upperHz, setLayer, hasBase, hasCorrection, presets,
  filters, onFilters, manualOpen, setManualOpen, withoutManual, ...plot }: PlotProps & ManualProps & {
  onTry: () => void; upperHz?: number; setLayer?: (layer: Scope) => void; hasBase: boolean; hasCorrection: boolean
  presets: React.ReactNode
}) {
  const [selected, select] = useState(0)
  const { range, ready, solo, layer } = plot
  const editable = layer === 'both' || layer === 'manual'
  const manualReference = (manualOpen || !plot.before) && layer === 'both' && filters.some(f => f.enabled && f.gain !== 0)
  const editor = { filters, onFilters, selected, select }
  const hint = useId()
  const [draft, setDraft] = useState<{ lowHz: string; highHz: string } | null>(null)
  const low = Number(draft?.lowHz ?? range.lowHz), high = Number(draft?.highHz ?? range.highHz)
  const outside = upperHz !== undefined && low >= upperHz
  const center = Math.sqrt(range.lowHz * range.highHz)
  const example = sounds.find(s => s.lowHz === range.lowHz && s.highHz === range.highHz)
  const sound = example ?? sounds.findLast(s => center >= s.lowHz)!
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

  return <section className="ft" aria-label="Fine tune" data-layer={layer} data-solo={solo || undefined}>
    <div className="ft-detail">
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
    </div>
    {setLayer && <div className="ft-layers">
      <div className="seg" role="group" aria-label="Graph view">
        {(['both', 'preference', 'correction', 'manual'] as const).map(key =>
          (key !== 'correction' || hasCorrection) && (key !== 'manual' || filters.length > 0) &&
          <button key={key} aria-pressed={layer === key} onClick={() => {
            if (manualOpen && (key === 'preference' || key === 'correction')) setManualOpen(false)
            setLayer(key)
          }}>{layerNames[key]}</button>)}
      </div>
      <small>{layer === 'both' ? 'You’ll hear the full EQ in every view.'
        : layer === 'preference' ? 'This shows your Balance and Fine tune changes. You still hear the full EQ.'
        : layer === 'manual' ? 'Manual filters only. A/B changes Preference, not these filters.'
        : `${hasBase ? 'Starting EQ and Sweep' : 'Sweep'} only. Fine tune changes Preference, not this curve.`}</small>
    </div>}
    <FrequencyPlot {...plot} onRangeChange={change}
      before={manualReference ? withoutManual : plot.before} manualReference={manualReference}
      minTop={filters.length && editable ? 10 : 0} editor={manualOpen && editable ? editor : undefined} />
    {presets}
    <ManualFilters {...editor} manualOpen={manualOpen} upperHz={upperHz} setManualOpen={open => {
      if (open && !editable) setLayer?.('both')
      setManualOpen(open)
    }} />
  </section>
}
