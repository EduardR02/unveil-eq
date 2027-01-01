import { memo, useCallback, useEffectEvent, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { position } from './EQPlot'
import { at, clamp, index, N, OCT, type Curve } from './grid'
import { manualLimits, maxManualFilters, type ManualFilter } from './manual'
import { number } from './session'
import { Icon, reveal } from './ui'

export type ManualProps = {
  filters: ManualFilter[]; onFilters: (next: ManualFilter[], preview?: boolean) => void
  manualOpen: boolean; setManualOpen: (open: boolean) => void
  panels: HTMLDivElement | null
}

export type Editor = Pick<ManualProps, 'filters' | 'onFilters'> & { selected: number; select: (i: number) => void }

type Kind = ManualFilter['type']
const kinds = [
  { type: 'PK', name: 'Peak', freq: 1000, q: 1, shape: 'M1 14C8 14 7 3 12 3S16 14 23 14' },
  { type: 'LSC', name: 'Low shelf', freq: 120, q: .7071, shape: 'M1 4H7C14 4 10 14 17 14H23' },
  { type: 'HSC', name: 'High shelf', freq: 6000, q: .7071, shape: 'M1 14H7C14 14 10 4 17 4H23' },
] as const
const fields = [
  { key: 'freq', label: 'Frequency · Hz', digits: 2 },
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
  pending?: ManualFilter[]; frame?: number
}

export function ManualPoints({ enabled, curve, top, filters, onFilters, selected, select }: Editor & { enabled: boolean; curve: Curve; top: number }) {
  const drag = useRef<Drag | null>(null)
  const emit = useRef(onFilters)
  emit.current = onFilters

  function cancel() {
    const active = drag.current
    drag.current = null
    if (active?.frame !== undefined) cancelAnimationFrame(active.frame)
    if (active?.original) emit.current(active.original)
  }
  const interrupt = useEffectEvent(cancel)
  useLayoutEffect(() => {
    if (!enabled) return
    window.addEventListener('blur', interrupt)
    return () => { window.removeEventListener('blur', interrupt); interrupt() }
  }, [enabled])

  function start(e: PointerEvent<HTMLButtonElement>, i: number) {
    e.stopPropagation()
    if (!e.isPrimary || e.button !== 0 || drag.current) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    const { width, height } = e.currentTarget.parentElement!.getBoundingClientRect()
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
    if (commit) {
      drag.current = null
      if (active.frame !== undefined) {
        cancelAnimationFrame(active.frame)
        active.frame = undefined
      }
      active.pending = undefined
    }
    if (!active.original && Math.max(Math.abs(dx), Math.abs(dy)) < 3) return
    // By the first move any exact field blurred by the press has committed.
    const original = active.original ??= filters
    const f = original[active.i], last = active.last?.[active.i] ?? f
    const hz = dx ? clamp(Math.round(f.freq * 2 ** (dx * active.octavesPerPixel)), freq.min, freq.max) : f.freq
    const db = dy ? clamp(+(f.gain + dy * active.dbPerPixel).toFixed(1), gain.min, gain.max) : f.gain
    if (hz !== last.freq || db !== last.gain) {
      active.last = replace(original, active.i, { freq: hz, gain: db })
      if (!commit) {
        active.pending = active.last
        if (active.frame === undefined) {
          active.frame = requestAnimationFrame(() => {
            if (drag.current !== active) return
            active.frame = undefined
            const next = active.pending
            active.pending = undefined
            if (next) emit.current(next, true)
          })
        }
      }
    }
    if (commit && active.last) emit.current(active.last)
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
      ? { freq: clamp(+(f.freq * 2 ** (dx / (e.shiftKey ? 3 : 12))).toFixed(2), freq.min, freq.max) }
      : { gain: clamp(+(f.gain + dy * (e.shiftKey ? 1 : .1)).toFixed(3), gain.min, gain.max) }))
  }
  function lost(e: PointerEvent) {
    if (drag.current?.id === e.pointerId) cancel()
  }

  return filters.map((f, i) => f.enabled && <button key={i} className="mf-point" aria-pressed={i === selected}
    style={{ left: position(index(f.freq)), top: `${50 - at(curve, f.freq) * 50 / top}%` }}
    aria-label={`Filter ${i + 1}, ${f.type}, ${f.freq} Hz, ${f.gain} dB`}
    title="Drag or use the arrow keys to change frequency and gain"
    onFocus={() => select(i)} onClick={() => select(i)} onKeyDown={e => key(e, i)} onBlur={cancel}
    onPointerDown={e => start(e, i)} onPointerMove={move} onPointerUp={move}
    onPointerCancel={lost} onLostPointerCapture={lost}><span>{i + 1}</span></button>)
}

const FilterRow = memo(function FilterRow({ filter, i, selected, select, edit }: {
  filter: ManualFilter; i: number; selected: boolean; select: Editor['select']
  edit: (i: number, patch: Partial<ManualFilter> | null) => void
}) {
  const [draft, setDraft] = useState<{ key: keyof typeof manualLimits; text: string; valid: boolean } | null>(null)
  const hint = useId(), name = `Filter ${i + 1}`
  function update(patch: Partial<ManualFilter>) { edit(i, patch) }
  function focus() { select(i) }
  return <div className="mf-row" role="group" aria-label={name} data-selected={selected || undefined}
    data-off={!filter.enabled || undefined} onFocus={focus} onPointerDown={focus}>
    <span className="mf-index" aria-hidden>{i + 1}</span>
    <label><span>Type</span>
      <select value={filter.type} aria-label={`${name} type`} onChange={e => update({ type: e.currentTarget.value as Kind })}>
        {kinds.map(({ type, name }) => <option key={type} value={type}>{name}</option>)}
      </select>
    </label>
    <button className="ghost mf-power" role="switch" aria-checked={filter.enabled} aria-label={name}
      onClick={() => update({ enabled: !filter.enabled })}>{filter.enabled ? 'On' : 'Off'}</button>
    <div className="mf-values">
      {fields.map(({ key, label, digits }) => {
        const editing = draft?.key === key, invalid = editing && !draft.valid
        return <label key={key}><span>{label}</span>
          <input type="number" required inputMode={key === 'gain' ? 'text' : 'decimal'} {...manualLimits[key]}
            step={`1e-${digits}`} value={editing ? draft.text : filter[key]}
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
    <button className="icon ghost mf-delete" aria-label={`Delete filter ${i + 1}`} title="Delete filter" onClick={() => edit(i, null)}>
      <Icon name="trash" size={17} />
    </button>
    {draft && !draft.valid && <small id={hint} role="alert">Enter {manualLimits[draft.key].min} to {manualLimits[draft.key].max},
      up to {fields.find(f => f.key === draft.key)!.digits} decimal places.</small>}
  </div>
})

export const ManualFilters = memo(function ManualFilters({ filters, onFilters, manualOpen, setManualOpen, panels, selected, select, upperHz }:
  Editor & ManualProps & { upperHz?: number }) {
  const panel = useId()
  // An unchanged row can skip drag previews, but its next edit must still
  // preserve the latest values of every other row.
  const current = useRef(filters)
  useLayoutEffect(() => { current.current = filters }, [filters])
  const edit = useCallback((i: number, patch: Partial<ManualFilter> | null) => {
    const list = current.current
    if (patch) return onFilters(replace(list, i, patch))
    select(Math.max(0, Math.min(i, list.length - 2)))
    onFilters(list.filter((_, n) => n !== i))
  }, [onFilters, select])
  const enabled = filters.reduce((count, f) => count + Number(f.enabled), 0)
  const full = filters.length >= maxManualFilters
  return <>
    <div className="mu-preset-bar">
      <button className="mu-preset-toggle" aria-expanded={manualOpen} aria-controls={`${panel}-add ${panel}`} title="Not recommended. Use Adjust a range instead." onClick={() => {
        setManualOpen(!manualOpen)
        if (!manualOpen) reveal(filters.length ? panel : `${panel}-add`)
      }}>
        Manual filters <Icon name="chevron" size={16} />
      </button>
      {filters.length > 0 && <small>{enabled} of {filters.length} on</small>}
    </div>
    {panels && createPortal(<>
    <div className="mf-tools" hidden={!manualOpen} id={`${panel}-add`}>
      <div className="mf-add" role="group" aria-label="Add filter">
        <span>Add</span>
        {kinds.map(({ type, name, freq, q, shape }) => <button key={type} className="ghost" disabled={full} aria-label={`Add ${name.toLowerCase()}`}
          onClick={() => {
            select(filters.length)
            onFilters([...filters, { type, freq: place(filters, freq), gain: 0, q, enabled: true }])
          }}>
            <svg width="24" height="18" viewBox="0 0 24 18" aria-hidden="true">
              <path d={shape} stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" fill="none" />
            </svg>{name}
          </button>)}
      </div>
      {!!filters.length && <small>Drag a point on the graph or edit its values here.</small>}
    </div>
    <div id={panel} className="mf-list" hidden={!manualOpen || !filters.length}>
      {manualOpen && filters.map((filter, i) => <FilterRow key={i} filter={filter} i={i} selected={i === selected}
        select={select} edit={edit} />)}
      {full && <small>All {maxManualFilters} filters are in use.</small>}
      {upperHz !== undefined && enabled > 0 && <small>Manual filters can extend above the {number(upperHz)} Hz upper EQ limit.</small>}
    </div>
    </>, panels)}
  </>
})
