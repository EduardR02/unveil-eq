import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { models } from '../baseline'
import { indexedCatalog, matchModels, type ModelEntry } from '../ModelPicker'
import { Ribbon } from '../Ribbon'
import type { Session } from '../session'
import { leavesTuning } from '../sessions'
import { startingLabel } from '../startingEQ'
import { Icon } from '../ui'
import { limitEQ } from '../upperEQ'
import { Heard, useHeard } from './Heard'
import { Picture, pictureOf } from './pictures'

// Well known, and drawn here. Anything else is one search away.
const known: [name: string, label: string][] = [
  ['Apple Airpods Pro 2', 'AirPods Pro 2'], ['Sennheiser HD 600', 'HD 600'], ['Sony WH-1000XM5', 'WH-1000XM5'],
  ['Beyerdynamic DT 990 Pro', 'DT 990 Pro'], ['Apple AirPods Max', 'AirPods Max'], ['HIFIMAN HE1000 Stealth', 'HE1000 Stealth'],
]

function Search({ choose }: { choose: (name: string) => void }) {
  const [query, setQuery] = useState(''), [entries, setEntries] = useState<ModelEntry[]>(), [failed, setFailed] = useState(false)
  const [active, setActive] = useState(0)
  const hits = useMemo(() => entries ? matchModels(entries, query, 7) : [], [entries, query])
  const [closed, setClosed] = useState(false), input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null)
  const loading = useRef(false), gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true } }, [])
  // Once, however often someone types. After a failure the next letter tries again.
  function load() {
    if (entries || loading.current) return
    loading.current = true
    models().then(names => { if (!gone.current) { setEntries(indexedCatalog(names)); setFailed(false) } }, () => setFailed(true)).finally(() => { loading.current = false })
  }
  const open = !closed && !!query.trim() && (!!entries || failed)
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [active])
  // On a phone the keyboard would cover the pictures.
  useEffect(() => { if (matchMedia('(pointer: fine)').matches) input.current!.focus({ preventScroll: true }) }, [])
  return <div className="sc-search" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setClosed(true) }}>
    <Icon name="search" size={20} />
    <input type="search" ref={input} value={query} placeholder="Search by brand or model" aria-label="Search headphones" autoComplete="off" spellCheck={false}
      role="combobox" aria-expanded={open} aria-controls="sc-hits" aria-activedescendant={open && hits.length ? `sc-hit-${active}` : undefined}
      onFocus={() => { setClosed(false); load() }} onChange={event => { setQuery(event.target.value); setActive(0); setClosed(false); load() }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
        if (step && hits.length) { event.preventDefault(); setActive((active + step + hits.length) % hits.length) }
        if (event.key === 'Enter' && hits[active]) { event.preventDefault(); choose(hits[active]) }
        if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery('') }
      }} />
    {open && <div className="sc-hits" id="sc-hits" role="listbox" aria-label="Matching headphones" ref={list} onMouseDown={event => event.preventDefault()}>
      {hits.map((name, i) => <div key={name} id={`sc-hit-${i}`} role="option" aria-selected={i === active} onPointerMove={() => { if (i !== active) setActive(i) }} onClick={() => choose(name)}>{name}</div>)}
      {!hits.length && <small role="status">{failed ? 'Couldn’t load the headphone list.' : 'No matches. Try a shorter name or model number.'}</small>}
    </div>}
  </div>
}

/** The choice of headphones, in place of the start page. */
export function YourHeadphones({ id, session, pick, startingEQ, next, back, covered }: {
  id: number; session: Session; pick: (name: string) => void; startingEQ: () => void; next: ReactNode; back: () => void; covered: boolean
}) {
  const { name, base, startingTarget, upperHz } = session
  const [changing, setChanging] = useState(false)
  useLayoutEffect(() => setChanging(false), [id, name]) // a dialog can change both
  const heading = useRef<HTMLParagraphElement>(null)
  const asking = !name || changing
  const [heard, again] = useHeard(asking ? '' : name)
  // As it plays. An imported EQ keeps its highest frequencies.
  const eq = useMemo(() => base.length ? limitEQ(new Float64Array(base), startingTarget === 'Imported' ? undefined : upperHz) : null, [base, startingTarget, upperHz])
  function choose(next: string) {
    setChanging(false)
    if (next !== name) pick(next)
    requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
  }
  return <section className="st st-c" data-asking={asking || undefined}
    onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) (changing ? setChanging(false) : back()) }}>
    <button type="button" className="ghost sc-back" onClick={changing ? () => setChanging(false) : back}><Icon name="back" size={19} />Back</button>
    <h1>Your headphones</h1>
    <div className="st-lead"><p data-on key={String(asking)} ref={heading} tabIndex={-1}>{asking ? 'Which headphones do you use?' : 'Your ears change the sound.'}</p></div>
    {asking ? <Search key={id} choose={choose} />
      : <button type="button" className="sc-chosen" onClick={() => setChanging(true)}><Icon name="headphones" size={21} /><strong>{name}</strong><small>Change</small></button>}
    {asking ? <div className="st-stage sc-known" role="group" aria-label="Common headphones">
      <Ribbon />
      {known.map(([model, label], i) => <button type="button" key={model} style={{ animationDelay: `${0.12 + i * 0.07}s` }} onClick={() => choose(model)}><Picture of={pictureOf(model)} /><span>{label}</span></button>)}
    </div> : <Heard key={name} loaded={heard} eq={eq} eqName={base.length ? startingLabel(session) : ''} covered={covered} />}
    {!asking && heard.state === 'failed' ? <p className="st-how" role="status">Couldn’t load the measurement. <button type="button" className="sc-again" onClick={again}>Try again</button></p> : <p className="st-how">{asking ? leavesTuning(session) ? 'A different model opens a new session without EQ. Your current tuning stays in Sessions.'
      : 'You can start with an EQ made for your model.'
      : heard.state === 'none' ? 'There’s no measurement of this model, but you don’t need one.' : 'Unveil EQ evens out the loud and quiet spots you mark. Then tune with your own music.'}</p>}
    <p className="st-off">Turn off any other equalizer (EQ) first.</p>
    <div className="st-actions">
      <button type="button" className="st-model" aria-haspopup="dialog" onClick={startingEQ}>
        <Icon name="peak" size={21} />{base.length ? <><span>{startingLabel(session)}</span><small>Change</small></> : <span>Choose a starting EQ <small>(optional)</small></span>}
      </button>
      {next}
    </div>
  </section>
}
