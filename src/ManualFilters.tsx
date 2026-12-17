import { useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { EQPlot, position } from './EQPlot'
import { at, clamp, index, N, OCT, type Curve } from './grid'
import { manualLimits, maxManualFilters, type ManualFilter } from './manual'
import { number } from './session'
import { Icon } from './ui'

export type ManualProps = {
  filters: ManualFilter[]; onFilters: (next: ManualFilter[], preview?: boolean) => void
  manualOpen: boolean; setManualOpen: (open: boolean) => void; withoutManual: Curve
}

type Kind = ManualFilter['type']
const kinds = [
  { type: 'PK', name: 'Peak', freq: 1000, q: 1 },
  { type: 'LSC', name: 'Low shelf', freq: 120, q: .7071 },
  { type: 'HSC', name: 'High shelf', freq: 6000, q: .7071 },
] as const
const fields = [
  { key: 'freq', label: 'Frequency · Hz', digits: 3 },
  { key: 'gain', label: 'Gain · dB', digits: 3 },
  { key: 'q', label: 'Q', digits: 4 },
] as const
const { freq, gain } = manualLimits

// Keep a new point clear of existing ones, including when adding several peaks.
function place(filters: ManualFilter[], preferred: number) {
  if (!filters.some(f => Math.abs(Math.log2(f.freq / preferred)) < .5)) return preferred
  const edges = [freq.min, ...filters.map(f => f.freq), freq.max].sort((a, b) => a - b)
  let widest = 1
  for (let i = 2; i < edges.length; i++) {
    if (edges[i] / edges[i - 1] > edges[widest] / edges[widest - 1]) widest = i
  }
  return Math.round(Math.sqrt(edges[widest] * edges[widest - 1]))
}

function replace(filters: ManualFilter[], i: number, patch: Partial<ManualFilter>) {
  const next = filters.slice()
  next[i] = { ...filters[i], ...patch }
  return next
}

type Drag = {
  id: number; i: number; x: number; y: number; octavesPerPixel: number; dbPerPixel: number
  original?: ManualFilter[]; last?: ManualFilter[]
}

function ManualPlot({ curve, withoutManual, filters, onFilters, selected, select }: Pick<ManualProps, 'filters' | 'withoutManual' | 'onFilters'> & {
  curve: Curve; selected: number; select: (i: number) => void
}) {
  const traces = useMemo(() => [{ curve: withoutManual, tone: 'before' }, { curve, tone: 'saved' }], [withoutManual, curve])
  const plot = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const hint = useId()
  const current = filters[selected]

  function cancel() {
    const active = drag.current
    drag.current = null
    if (active?.original) onFilters(active.original)
  }
  const interrupt = useEffectEvent(cancel)
  useLayoutEffect(() => {
    window.addEventListener('blur', interrupt)
    return () => { window.removeEventListener('blur', interrupt); interrupt() }
  }, [])

  function start(e: PointerEvent<HTMLButtonElement>, i: number, top: number) {
    if (!e.isPrimary || e.button !== 0 || drag.current) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    const { width, height } = plot.current!.getBoundingClientRect()
    // Use deltas from the initial grab, never the summed gain under the pointer.
    // At its corner a shelf contributes half its gain, unlike a peak.
    drag.current = { id: e.pointerId, i, x: e.clientX, y: e.clientY,
      octavesPerPixel: (N - 1) / OCT / width, dbPerPixel: 2 * top / height * (filters[i].type === 'PK' ? 1 : 2) }
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const active = drag.current
    if (!active || active.id !== e.pointerId) return
    const dx = e.clientX - active.x, dy = active.y - e.clientY
    const commit = e.type === 'pointerup'
    if (commit) drag.current = null
    if (!active.original && Math.max(Math.abs(dx), Math.abs(dy)) < 3) return
    // By the first move any exact field blurred by the press has committed.
    const original = active.original ??= filters
    const f = original[active.i], last = active.last?.[active.i] ?? f
    const hz = dx ? clamp(Math.round(f.freq * 2 ** (dx * active.octavesPerPixel)), freq.min, freq.max) : f.freq
    const db = dy ? clamp(+(f.gain + dy * active.dbPerPixel).toFixed(1), gain.min, gain.max) : f.gain
    if (hz !== last.freq || db !== last.gain) {
      active.last = replace(original, active.i, { freq: hz, gain: db })
      if (!commit) onFilters(active.last, true)
    }
    if (commit && active.last) onFilters(active.last)
  }
  function key(e: KeyboardEvent, i: number) {
    if (e.key === 'Escape' && drag.current) { e.preventDefault(); e.stopPropagation(); cancel(); return }
    if (e.altKey || e.ctrlKey || e.metaKey || drag.current) return
    const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    const dy = e.key === 'ArrowDown' ? -1 : e.key === 'ArrowUp' ? 1 : 0
    if (!dx && !dy) return
    e.preventDefault(); e.stopPropagation()
    const f = filters[i]
    onFilters(replace(filters, i, dx
      ? { freq: clamp(+(f.freq * 2 ** (dx / (e.shiftKey ? 3 : 12))).toFixed(3), freq.min, freq.max) }
      : { gain: clamp(+(f.gain + dy * (e.shiftKey ? 1 : .1)).toFixed(3), gain.min, gain.max) }))
  }
  function lost(e: PointerEvent) {
    if (drag.current?.id === e.pointerId) cancel()
  }

  return <>
    <EQPlot ref={plot} traces={traces} minTop={gain.max} className="ft-track mf-plot" role="group" aria-label="Manual filter points">
      {top => filters.map((f, i) => f.enabled && <button key={i} className="mf-point" aria-pressed={i === selected}
        style={{ left: position(index(f.freq)), top: `${50 - at(curve, f.freq) * 50 / top}%` }}
        aria-label={`Filter ${i + 1}, ${f.type}, ${f.freq} Hz, ${f.gain} dB`} aria-describedby={hint}
        onFocus={() => select(i)} onClick={() => select(i)} onKeyDown={e => key(e, i)} onBlur={cancel}
        onPointerDown={e => start(e, i, top)} onPointerMove={move} onPointerUp={move}
        onPointerCancel={lost} onLostPointerCapture={lost}><span>{i + 1}</span></button>)}
    </EQPlot>
    <div className="ft-caption">
      <div className="ft-legend"><span className="ft-legend-before">Without manual filters</span><span>Full EQ</span></div>
      {current && <div className="ft-readout">Filter {selected + 1} <strong>{current.freq} Hz</strong>
        <b>{current.enabled ? `${current.gain > 0 ? '+' : ''}${current.gain} dB` : 'Off'}</b></div>}
    </div>
    <p id={hint}>{!filters.length ? 'Add a peak or shelf, then drag its point or enter exact values.'
      : !filters.some(f => f.enabled) ? 'Turn on a filter to hear it and move its point.'
      : <><span className="ft-drag-hint">Drag a point to change frequency and gain, or enter exact values below.</span>
        <span className="ft-key-hint">Use left and right for frequency, up and down for gain. Hold Shift for larger steps.</span></>}</p>
  </>
}

function FilterRow({ filter, i, selected, select, update, remove }: {
  filter: ManualFilter; i: number; selected: boolean; select: () => void
  update: (patch: Partial<ManualFilter>) => void; remove: () => void
}) {
  const [draft, setDraft] = useState<{ key: keyof typeof manualLimits; text: string; valid: boolean } | null>(null)
  const hint = useId(), name = `Filter ${i + 1}`
  return <div className="mf-row" role="group" aria-label={name} data-selected={selected || undefined}
    data-off={!filter.enabled || undefined} onFocus={select} onPointerDown={select}>
    <span className="mf-index" aria-hidden>{i + 1}</span>
    <label><span>Type</span>
      <select value={filter.type} aria-label={`${name} type`} onChange={e => update({ type: e.currentTarget.value as Kind })}>
        {kinds.map(({ type, name }) => <option key={type} value={type}>{name} · {type}</option>)}
      </select>
    </label>
    <button className="mf-power" role="switch" aria-checked={filter.enabled} aria-label={name}
      onClick={() => update({ enabled: !filter.enabled })}>{filter.enabled ? 'On' : 'Off'}</button>
    <div className="mf-values">
      {fields.map(({ key, label, digits }) => {
        const editing = draft?.key === key, invalid = editing && !draft.valid
        return <label key={key}><span>{label}</span>
          <input type="number" required inputMode={key === 'gain' ? 'text' : 'decimal'} {...manualLimits[key]}
            step={digits === 3 ? .001 : .0001} value={editing ? draft.text : filter[key]}
            aria-label={`${name} ${label}`} aria-invalid={invalid} aria-describedby={invalid ? hint : undefined}
            onFocus={e => e.currentTarget.select()} onChange={e => {
              const { value, validity } = e.currentTarget
              setDraft({ key, text: value, valid: validity.valid })
            }} onBlur={() => {
              if (editing && draft.valid && +draft.text !== filter[key]) update({ [key]: +draft.text })
              setDraft(null)
            }} onKeyDown={e => {
              if (e.key === 'Enter' && !invalid) e.currentTarget.blur()
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDraft(null) }
            }} />
        </label>
      })}
    </div>
    <button className="icon ghost mf-delete" aria-label={`Delete filter ${i + 1}`} title="Delete filter" onClick={remove}>
      <Icon name="trash" size={17} />
    </button>
    {draft && !draft.valid && <small id={hint} role="alert">Enter {manualLimits[draft.key].min} to {manualLimits[draft.key].max},
      up to {draft.key === 'q' ? 4 : 3} decimal places.</small>}
  </div>
}

export function ManualFilters({ filters, onFilters, manualOpen, setManualOpen, curve, withoutManual, upperHz }:
  ManualProps & { curve: Curve; upperHz?: number }) {
  const panel = useId()
  const [selected, select] = useState(0)
  const enabled = filters.reduce((count, f) => count + Number(f.enabled), 0)
  const full = filters.length >= maxManualFilters
  return <>
    {manualOpen && <ManualPlot {...{ filters, onFilters, curve, withoutManual, selected, select }} />}
    <div className="mu-preset-bar">
      <button className="mu-preset-toggle" aria-expanded={manualOpen} aria-controls={`${panel}-add ${panel}`} onClick={() => setManualOpen(!manualOpen)}>
        Manual filters <Icon name="chevron" size={16} />
      </button>
      {filters.length > 0 && <small>{enabled} of {filters.length} on</small>}
      {!manualOpen && !filters.length && <small>Set frequency, gain and Q directly.</small>}
      <div className="mf-add" id={`${panel}-add`} hidden={!manualOpen} role="group" aria-label="Add filter">
        {kinds.map(({ type, name, freq, q }) => <button key={type} disabled={full} aria-label={`Add ${name.toLowerCase()}`}
          onClick={() => {
            select(filters.length)
            onFilters([...filters, { type, freq: place(filters, freq), gain: 0, q, enabled: true }])
          }}><Icon name="plus" size={15} />{name}</button>)}
      </div>
    </div>
    {upperHz !== undefined && enabled > 0 && <small>Manual filters can extend above the {number(upperHz)} Hz upper EQ limit.</small>}
    <div id={panel} className="mf-list" hidden={!manualOpen || !filters.length}>
      {manualOpen && filters.map((filter, i) => <FilterRow key={i} filter={filter} i={i} selected={i === selected}
        select={() => select(i)} update={patch => onFilters(replace(filters, i, patch))}
        remove={() => {
          select(Math.max(0, Math.min(i, filters.length - 2)))
          onFilters(filters.filter((_, n) => n !== i))
        }} />)}
      {full && <small>All {maxManualFilters} filters are in use.</small>}
    </div>
  </>
}
