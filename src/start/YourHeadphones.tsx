import { useEffect, useMemo, useRef, useState } from 'react'
import { models } from '../baseline'
import { clamp, index } from '../grid'
import { loadMeasurement } from '../measurement'
import { alphabetical, indexModels, matchModels, type ModelEntry } from '../ModelPicker'
import { Ribbon } from '../Ribbon'
import { keepsNothing } from '../sessions'
import { startingLabel } from '../startingEQ'
import { Icon } from '../ui'
import { artificialEar, earColors, heardAt, levelled, lineInk, paintEars, response, splits, strokeFrom, xOf, type Place, type Response } from './hearing'
import { Picture, pictureOf } from './pictures'
import type { StartProps } from './Start'
import { between, glide, still, useFrames, useSheet, type Sheet } from './useSheet'

// Well known, and drawn here. Anything else is one search away.
const known: [name: string, label: string][] = [
  ['Apple Airpods Pro 2', 'AirPods Pro 2'], ['Sennheiser HD 600', 'HD 600'], ['Sennheiser HD 800 S', 'HD 800 S'],
  ['Beyerdynamic DT 990 Pro', 'DT 990 Pro'], ['Apple AirPods Max', 'AirPods Max'], ['HIFIMAN HE1000 Stealth', 'HE1000 Stealth'],
]
const T = { line: 0.55, drawn: 2.1, fan: 2.2, end: 3.9 }

function Search({ choose }: { choose: (name: string) => void }) {
  const [query, setQuery] = useState(''), [entries, setEntries] = useState<ModelEntry[]>(), [failed, setFailed] = useState(false)
  const [active, setActive] = useState(0)
  const hits = useMemo(() => entries ? matchModels(entries, query, 7) : [], [entries, query])
  const load = () => { if (!entries) models().then(names => { setEntries(indexModels(alphabetical(names))); setFailed(false) }, () => setFailed(true)) }
  const open = !!query.trim() && (!!entries || failed), input = useRef<HTMLInputElement>(null)
  // On a phone the keyboard would cover the pictures.
  useEffect(() => { if (matchMedia('(pointer: fine)').matches) input.current!.focus({ preventScroll: true }) }, [])
  return <div className="sc-search">
    <Icon name="search" size={20} />
    <input type="search" ref={input} value={query} placeholder="Search by brand or model" aria-label="Search headphones" autoComplete="off" spellCheck={false}
      role="combobox" aria-expanded={open} aria-controls="sc-hits" aria-activedescendant={open && hits.length ? `sc-hit-${active}` : undefined}
      onFocus={load} onChange={event => { setQuery(event.target.value); setActive(0); load() }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
        if (step && hits.length) { event.preventDefault(); setActive((active + step + hits.length) % hits.length) }
        if (event.key === 'Enter' && hits[active]) { event.preventDefault(); choose(hits[active]) }
        if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery('') }
      }} />
    {open && <div className="sc-hits" id="sc-hits" role="listbox" aria-label="Matching headphones">
      {hits.map((name, i) => <div key={name} id={`sc-hit-${i}`} role="option" aria-selected={i === active} onPointerEnter={() => setActive(i)} onClick={() => choose(name)}>{name}</div>)}
      {!hits.length && <small role="status">{failed ? 'Couldn’t load the headphone list.' : 'No matches. Try a shorter name or model number.'}</small>}
    </div>}
  </div>
}

/** The model's own measurement, and what other ears make of its treble. */
function Heard({ name, missing }: { name: string; missing: () => void }) {
  const [result, setResult] = useState<{ data: Response | null; inEar?: boolean }>()
  const time = useRef(0), painted = useRef(0), out = useRef<HTMLDivElement>(null), same = useRef<HTMLSpanElement>(null), yours = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    loadMeasurement(name, controller.signal).then(({ url, curve }) => {
      time.current = still() ? T.end : 0
      setResult({ data: levelled(response(curve, 4.5)), inEar: /in-ear|earbud/i.test(url) })
    }, () => { if (!controller.signal.aborted) { setResult({ data: null }); missing() } })
    return () => controller.abort()
  }, [name])
  const data = result?.data

  // Where everything goes. Only a new size or another measurement changes it.
  const laid = useRef<{ data: Response; width: number; height: number; from: { x: number; y: number }; place: Place }>(null)
  function lay(data: Response, { width, height, node }: Sheet) {
    if (laid.current?.data === data && laid.current.width === width && laid.current.height === height) return laid.current
    const box = node.getBoundingClientRect(), art = out.current!.getBoundingClientRect(), beside = width > 700
    const from = beside ? { x: art.right - box.x - art.width * 0.17, y: 0 } : { x: art.x - box.x + art.width * 0.12, y: art.y - box.y + art.height * 0.7 }
    const below = art.bottom - box.y
    // Fit any model between the headline and the labels.
    let top = 0, bottom = 0
    const low = beside ? 260 : 420, start = heardAt(data, index(low), artificialEar)
    for (let i = Math.round(index(low)); i < index(19000); i += 4) { const db = data.line[i] - start; top = Math.max(top, db + 2.5); bottom = Math.min(bottom, db - 1) }
    // On wide pages the headphones hang where the line needs them, so that a falling treble has room too.
    const floor = height - 38
    if (beside) {
      from.y = floor * clamp(top / (top - bottom), 0.46, 0.76)
      out.current!.style.top = `${from.y - art.height * 0.72}px`
    } else out.current!.style.top = ''
    const y = beside ? from.y : below + (height - 34 - below) * Math.min(0.72, top / (top - bottom + 1)) + 4
    const perDb = Math.min(beside ? 19 : 11, (beside ? y - 8 : y - below - 2) / top, (height - 40 - y) / -bottom)
    const place: Place = { x0: beside ? from.x : 30, x1: width + (beside ? 0 : 8), low, y: y + perDb * start, perDb }
    // Where ears start to differ.
    const x = xOf(place, splits), left = beside ? from.x + 28 : 12
    Object.assign(same.current!.style, { left: `${left}px`, width: `${x - left - 14}px` })
    Object.assign(yours.current!.style, { left: `${x}px`, right: `${beside ? 24 : 12}px` })
    return laid.current = { data, width, height, from, place }
  }
  function paint(sheet: Sheet) {
    if (!data) return
    const t = time.current, { from, place } = lay(data, sheet), { ctx, width, token } = sheet, beside = width > 700
    const fan = between(t, T.fan, T.end)
    ctx.lineJoin = ctx.lineCap = 'round'
    paintEars(ctx, place, data, fan, fan * (beside ? 1 : 0.85), Math.max(0, t - T.end), earColors(ctx, place, token, width), beside ? 30 : 18)
    // The measurement itself stays readable among them.
    ctx.strokeStyle = lineInk(ctx, place, token('--fg'), 0.62 * fan)
    ctx.lineWidth = beside ? 4 : 3.2
    strokeFrom(ctx, from, place, data, artificialEar, !beside, glide(t, T.line, T.drawn))
    same.current!.style.opacity = String(between(t, T.drawn - 0.5, T.drawn))
    yours.current!.style.opacity = String(between(t, T.fan + 0.2, T.fan + 0.9))
  }
  const [canvas, draw] = useSheet(paint)
  useFrames(out, seconds => {
    if (still() || !data) return false
    time.current = seconds
    // At rest it moves slowly enough for half the frames.
    if (seconds >= T.end && seconds >= painted.current && seconds - painted.current < 0.024) return true
    painted.current = seconds
    draw()
    return true
  }, data)
  return <div className="st-stage sc-heard" data-ready={!!result || undefined} data-none={result && !data || undefined}>
    <div className="sc-from" ref={out}>{result && <Picture of={pictureOf(name, result.inEar)} />}</div>
    <div className="sc-plot" role="img" aria-label={data ? `${name}, measured on an artificial ear. Above about 2 kHz, what you hear depends on your ears.` : undefined}>
      <canvas ref={canvas} />
      <span className="sc-label" ref={same}>Measured on an artificial ear</span>
      <span className="sc-label is-yours" ref={yours}>Depends on your ears</span>
    </div>
  </div>
}

/** The choice of headphones, in place of the start page. */
export function YourHeadphones({ session, pick, choose: startingEQ, begin, back }: StartProps & { back: () => void }) {
  const { name, base } = session
  const [changing, setChanging] = useState(false)
  const [missing, setMissing] = useState('')
  const heading = useRef<HTMLParagraphElement>(null)
  const asking = !name || changing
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
    {asking ? <Search choose={choose} />
      : <div className="sc-chosen"><strong>{name}</strong><button type="button" onClick={() => setChanging(true)}>Change</button></div>}
    {asking ? <div className="st-stage sc-known" role="group" aria-label="Common headphones">
      <Ribbon />
      {known.map(([model, label], i) => <button type="button" key={model} style={{ animationDelay: `${0.12 + i * 0.07}s` }} onClick={() => choose(model)}><Picture of={pictureOf(model)} /><span>{label}</span></button>)}
    </div> : <Heard key={name} name={name} missing={() => setMissing(name)} />}
    <p className="st-how">{asking ? name && !keepsNothing(session) ? 'A different model opens a new session without EQ. Your current tuning stays in Sessions.'
      : 'You can start with an EQ made for your model.'
      : missing === name ? 'There’s no measurement of this model, but you don’t need one.' : 'Unveil EQ evens out the loud and quiet spots you mark. Then tune with your own music.'}</p>
    <p className="st-off">Turn off any other equalizer (EQ) first.</p>
    <div className="st-actions">
      <button type="button" className="st-model" aria-haspopup="dialog" onClick={startingEQ}>
        <Icon name="peak" size={21} />{base.length ? <><span>{startingLabel(session)}</span><small>Change</small></> : <span>Choose a starting EQ <small>(optional)</small></span>}
      </button>
      <button type="button" className="st-next" onClick={begin}>Start tuning<Icon name="next" size={22} /></button>
    </div>
  </section>
}
