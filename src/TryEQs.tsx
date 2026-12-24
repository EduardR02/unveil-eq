import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { EQPlot } from './EQPlot'
import { listMinimum, type SharedDetail, type SharedList, type SharedSummary } from './sharedEQ'
import { deleteEQ, eqLink, getEQ, likeEQ, listEQs, listOtherEQs, reportEQ, SharedError } from './sharedAPI'
import { adjusted, graphCurve, graphDistance, tryOn, type TriedEQ } from './sharedSession'
import { hasDiamond } from './diamond'
import { Icon } from './ui'
import './tryEQs.css'

export function SharedGraph({ graph }: { graph: number[] }) {
  const traces = useMemo(() => [{ tone: 'shared', curve: graphCurve(graph) }], [graph])
  return <div className="te-graph"><EQPlot traces={traces} minTop={6} /></div>
}

export function CopyLink({ id, compact = false }: { id: string; compact?: boolean }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null)
  useEffect(() => {
    if (result !== 'copied') return
    const timer = setTimeout(() => setResult(null), 2000)
    return () => clearTimeout(timer)
  }, [result])
  const url = eqLink(id)
  if (result === 'failed') return <input className="te-link" type="text" readOnly autoFocus aria-label="Link" value={url} onFocus={e => e.currentTarget.select()} />
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setResult('copied')
    } catch { setResult('failed') }
  }
  return <button type="button" className={compact ? 'ghost' : undefined} aria-live="polite" onClick={copy}>
    <Icon name={result ? 'check' : 'copy'} size={16} />{result ? 'Copied' : 'Copy link'}
  </button>
}

// The shape at a glance, on the same scale in every row.
const reach = 8
function Shape({ graph }: { graph: number[] }) {
  const { line, area } = useMemo(() => {
    const line = graph.map((tenths, i) => `${i},${(-Math.max(-reach, Math.min(reach, tenths / 10))).toFixed(1)}`).join(' ')
    return { line, area: `0,0 ${line} ${graph.length - 1},0` }
  }, [graph])
  return <svg className="te-shape" viewBox={`0 ${-reach} ${graph.length - 1} ${reach * 2}`} preserveAspectRatio="none" aria-hidden>
    <polygon points={area} />
    <line x1="0" x2={graph.length - 1} y1="0" y2="0" />
    <polyline points={line} />
  </svg>
}

const playFirst = 'Listen for 3 seconds first.'
const listeners = (count: number) => !count ? 'New' : count === 1 ? '1 listener' : `${count} listeners`

// EQs we can adjust to other headphones. Looks up measurements without loading them.
async function adjustable(eqs: SharedSummary[]) {
  const models = [...new Set(eqs.map(eq => eq.model))], measured = await Promise.all(models.map(hasDiamond))
  return eqs.filter(eq => measured[models.indexOf(eq.model)])
}
class MeasurementError extends Error {}
// Adjusts an EQ to `model`. Without a measurement of both headphones it stays as it is.
async function adjust(detail: SharedDetail, model: string) {
  const eq = await tryOn(detail, model).catch(() => { throw new MeasurementError() })
  if (adjusted(eq) === false) {
    const measured = await Promise.all([hasDiamond(model), hasDiamond(detail.model)]).catch(() => [true])
    if (measured.every(Boolean)) throw new MeasurementError()
  }
  return eq
}

function problem(error: unknown) {
  if (error instanceof MeasurementError) return 'Couldn’t load the headphone measurement.'
  const status = error instanceof SharedError ? error.status : 0
  return status === 404 ? 'This EQ was removed.' : status === 403 ? playFirst
    : status === 429 ? 'Too many requests. Wait a minute and try again.' : 'Something went wrong. Try again.'
}

const orders = { popular: 'Popular', new: 'New', closest: 'Closest to yours', furthest: 'Furthest from yours' }
type Order = keyof typeof orders
const orderNames = Object.keys(orders) as Order[]
// Popular is the server's order, with your own first.
function sorted(eqs: SharedSummary[], order: Order, own: number[] | null) {
  if (order === 'popular' || !own && order !== 'new') return eqs.toSorted((a, b) => Number(b.mine) - Number(a.mine))
  if (order === 'new') return eqs.toSorted((a, b) => b.day.localeCompare(a.day))
  const distance = new Map(eqs.map(eq => [eq, graphDistance(eq.graph, own!)])), sign = order === 'closest' ? 1 : -1
  return eqs.toSorted((a, b) => sign * (distance.get(a)! - distance.get(b)!))
}

const pageSize = 10
const edge = 20 // The list fades out this close to its top and bottom.
function List({ eqs, row }: { eqs: SharedSummary[]; row: (eq: SharedSummary) => ReactNode }) {
  const [shown, setShown] = useState(pageSize)
  const left = eqs.length - shown
  // Rows disappear above the buttons, so keep the buttons where they were clicked.
  const buttons = useRef<HTMLDivElement>(null), place = useRef<number>(undefined)
  useLayoutEffect(() => {
    if (place.current === undefined) return
    const { top } = buttons.current!.getBoundingClientRect()
    buttons.current!.closest('.te-scroll')!.scrollTop += top - place.current
    place.current = undefined
  }, [shown])
  return <>
    <ul>{eqs.slice(0, shown).map(row)}</ul>
    {eqs.length > pageSize && <div className="te-more" ref={buttons}>
      {left > 0 && <button className="ghost" onClick={() => setShown(shown + pageSize)}>Show {Math.min(left, pageSize)} more</button>}
      {shown > pageSize && <button className="ghost" onClick={() => {
        place.current = buttons.current!.getBoundingClientRect().top
        setShown(pageSize)
      }}>Show fewer</button>}
    </div>}
  </>
}

// Mounted once opened, so nothing is requested before that.
function Others({ model, own, linked, results, setResults, row }: {
  model: string; own: SharedSummary[]; linked?: string; results: Results | null; setResults: (results: Results) => void; row: (eq: SharedSummary) => ReactNode
}) {
  const [text, setText] = useState(results?.text ?? '')
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const query = text.trim(), done = results?.text === query
  useEffect(() => {
    if (done) return
    const request = new AbortController()
    const timer = setTimeout(() => {
      listOtherEQs(model, query, request.signal).then(({ eqs }) => adjustable(eqs)).then(eqs => {
        if (!request.signal.aborted) setResults({ text: query, eqs })
      }, () => { if (!request.signal.aborted) setFailed(true) })
    }, query ? 250 : 0)
    return () => {
      clearTimeout(timer)
      request.abort()
    }
  }, [model, query, done, attempt])
  // Without a search, your own come first, and the linked one is already at the top.
  const eqs = results && (results.text ? results.eqs : [...own, ...results.eqs.filter(eq => !eq.mine && eq.id !== linked)])
  return <>
    <input type="search" className="te-search" placeholder="Search by headphones or name" aria-label="Search other headphones" maxLength={100}
      value={text} onChange={e => { setText(e.target.value); setFailed(false) }} />
    <div className="te-found" data-searching={!!text || undefined}>{failed ? <div className="te-message" role="alert">
      <p>Couldn’t load the EQs.</p>
      <button onClick={() => { setFailed(false); setAttempt(attempt + 1) }}>Try again</button>
    </div> : !eqs ? <p className="te-note te-loading" role="status">Loading EQs…</p>
      : eqs.length ? <List key={results.text} {...{ eqs, row }} />
      : <p className="te-note" role="status">{results.text ? `No EQs match “${results.text}”.` : 'No EQs for other headphones yet.'}</p>}</div>
  </>
}
type Results = { text: string; eqs: SharedSummary[] }

type Props = {
  model: string | null // null while checking the listener's model
  own: number[] | null // the listener's EQ as a graph, without the sweep
  linked?: string; tried: TriedEQ | null; heard: ReadonlyMap<string, number>
  pick: (eq: TriedEQ | null) => void; use: (eq: TriedEQ) => void; chooseHeadphones: () => void
}

export function TryEQs({ model, own, linked, tried, heard, pick, use, chooseHeadphones }: Props) {
  const [list, setList] = useState<SharedList | null>(null)
  const [measured, setMeasured] = useState(false) // whether other EQs can be adjusted to the listener's model
  const [link, setLink] = useState<SharedDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [others, setOthers] = useState<Results | null>(null)
  const [showOthers, setShowOthers] = useState<boolean | null>(null) // null until you open or close it
  const [order, setOrder] = useState<Order>('popular')
  const [folded, setFolded] = useState(false)
  const [early, setEarly] = useState<string | null>(null) // the EQ you tried to like before hearing it
  const [loading, setLoading] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ id: string; text: string; retry?: boolean } | null>(null)
  const [asking, setAsking] = useState<'delete' | 'report' | null>(null)
  const [rated, setRated] = useState<ReadonlySet<string>>(() => new Set()) // Unliking doesn't ask you to listen again.
  const cancelled = useRef(false) // with the keyboard, so the focus goes back to where it was
  useEffect(() => { cancelled.current = false })
  const [reported, setReported] = useState<ReadonlySet<string>>(() => new Set())
  const details = useRef(new Map<string, SharedDetail>())
  const latest = useRef(0)
  useEffect(() => () => { ++latest.current }, [])

  useEffect(() => {
    // Nothing from before you chose your headphones applies to them.
    setList(null)
    setOthers(null)
    setFailed(false)
    if (!model) return
    const request = new AbortController()
    async function load(model: string) {
      const [list, measured] = await Promise.all([listEQs(model, request.signal), hasDiamond(model)])
      const others = await adjustable(measured ? list.eqs.filter(eq => eq.model !== model) : [])
      if (request.signal.aborted) return
      setMeasured(measured)
      setList({ ...list, eqs: [...list.eqs.filter(eq => eq.model === model), ...others] })
    }
    load(model).catch(() => { if (!request.signal.aborted) setFailed(true) })
    return () => request.abort()
  }, [model, attempt])
  useEffect(() => {
    setLink(null)
    setMissing(false)
    if (!linked) return
    const request = new AbortController()
    getEQ(linked, request.signal).then(detail => {
      details.current.set(linked, detail)
      setLink(detail)
    }, error => {
      if (request.signal.aborted) return
      if (error instanceof SharedError && error.status === 404) setMissing(true)
      else setFailed(true)
    })
    return () => request.abort()
  }, [linked, attempt])

  // Only the last pick counts, even if an earlier one takes longer to load.
  async function choose(id: string) {
    const request = ++latest.current
    setLoading(id)
    setFolded(false)
    setAsking(null)
    setEarly(null)
    setError(null)
    try {
      let detail = details.current.get(id)
      if (!detail) details.current.set(id, detail = await getEQ(id))
      const eq = await adjust(detail, model ?? '')
      if (request === latest.current) pick(eq)
    } catch (e) {
      if (request === latest.current) setError({ id, text: problem(e), retry: !(e instanceof SharedError && e.status === 404) })
    }
    if (request === latest.current) setLoading(null)
  }
  // An EQ opened by its link is ready on B.
  const openLink = useEffectEvent((id: string) => { void choose(id) })
  useEffect(() => { if (link?.id && model !== null) openLink(link.id) }, [link?.id, model])
  async function send(id: string, action: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try { await action() } catch (e) { setError({ id, text: problem(e) }) }
    setBusy(false)
  }
  // The same EQ can be in more than one place.
  function changeLists(change: (eqs: SharedSummary[]) => SharedSummary[]) {
    setList(list => list && { ...list, eqs: change(list.eqs) })
    setOthers(others => others && { ...others, eqs: change(others.eqs) })
  }
  function setLikes(id: string, liked: boolean, likes: number) {
    changeLists(eqs => eqs.map(eq => eq.id === id ? { ...eq, liked, likes } : eq))
    setLink(link => link?.id === id ? { ...link, liked, likes } : link)
  }
  function like({ id, liked, likes }: SharedSummary) {
    if (busy) return
    if (!liked && !heard.has(id) && !rated.has(id)) {
      if (current !== id && loading !== id) void choose(id)
      setEarly(id)
      return
    }
    void send(id, async () => {
      // Show it right away. The server's count follows.
      setLikes(id, !liked, likes + (liked ? -1 : 1))
      try {
        setLikes(id, !liked, (await likeEQ(id, !liked)).likes)
        setRated(previous => new Set(previous).add(id))
      } catch (error) {
        setLikes(id, liked, likes)
        throw error
      }
    })
  }
  function confirm(id: string, keyboard: boolean) {
    const request = latest.current
    void send(id, async () => {
      if (asking === 'report') {
        await reportEQ(id)
        setReported(previous => new Set(previous).add(id))
        if (keyboard) scroll.current?.querySelector<HTMLElement>('[data-picked] .te-pick')?.focus()
      } else {
        await deleteEQ(id)
        changeLists(eqs => eqs.filter(eq => eq.id !== id))
        if (tried?.detail.model !== model) setList(list => list && { ...list, others: list.others - 1 })
        setLink(link => link?.id === id ? null : link)
        if (request === latest.current) pick(null)
        if (keyboard) scroll.current?.focus()
      }
      setAsking(null)
    })
  }

  const current = tried?.detail.id
  // Opening a row makes it taller. Keep all of it in view, without moving the page.
  const scroll = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = scroll.current!, item = box.querySelector('[data-picked]')
    if (!item || folded) return
    const { top, bottom } = box.getBoundingClientRect(), row = item.getBoundingClientRect()
    if (row.top < top + edge) box.scrollTop += row.top - top - edge
    else if (row.bottom > bottom - edge) box.scrollTop += row.bottom - bottom + edge
  }, [current, folded, asking, early])
  function row(eq: SharedSummary) {
    const { id, name, by, likes, liked, mine } = eq
    const picked = current === id, open = picked && !folded, canLike = liked || heard.has(id) || rated.has(id)
    const about = eq.model !== model ? mine ? `${eq.model} · Yours` : eq.model : mine ? 'Yours' : by && `by ${by}`
    return <li key={id} data-mine={mine || undefined} data-picked={picked || loading === id || undefined} aria-busy={loading === id || undefined}>
      <div className="te-row">
        <Shape graph={eq.graph} />
        <button className="te-pick" aria-pressed={picked} aria-expanded={picked ? open : undefined} onClick={e => {
          // After a click, leave Space to the player.
          if (e.detail) e.currentTarget.blur()
          if (!picked) return void choose(id)
          // Back to this one while another was still loading.
          if (loading) {
            ++latest.current
            setLoading(null)
          }
          setFolded(open && !loading)
          setAsking(null)
        }}><strong>{name}</strong><small>
          {about && <span>{about}</span>}<span>{listeners(heard.get(id) ?? eq.tries)}</span>
        </small></button>
        {(!mine || likes > 0) && <button className="te-like" aria-pressed={liked} data-ready={canLike || undefined} disabled={mine} title={mine || canLike ? undefined : playFirst}
          aria-label={`${liked ? 'Unlike' : 'Like'} ${name}, ${likes} ${likes === 1 ? 'like' : 'likes'}`} onClick={() => like(eq)}>
          <span>{likes || ''}</span><Icon name="heart" size={18} />
        </button>}
      </div>
      {open && tried && <div className="te-actions">
        {asking ? <>
          <span>{asking === 'delete' ? 'Delete this EQ? Its link will stop working.' : 'Report this EQ?'}</span>
          <button className="ghost" autoFocus onClick={e => { cancelled.current = !e.detail; setAsking(null) }}>Cancel</button>
          <button className="te-danger" disabled={busy} onClick={e => confirm(id, !e.detail)}>{asking === 'delete' ? 'Delete' : 'Report'}</button>
        </> : <>
          <button className="te-use" title="Open it as a new session with your sweep marks" onClick={() => use(tried)}>Use this EQ</button>
          <CopyLink id={id} compact />
          {reported.has(id) ? <small className="te-reported" role="status"><Icon name="check" size={15} />Reported</small>
            : <button key="ask" className="icon ghost" aria-label={mine ? 'Delete' : 'Report'} title={mine ? 'Delete' : 'Report'} autoFocus={cancelled.current}
              onClick={() => setAsking(mine ? 'delete' : 'report')}><Icon name={mine ? 'trash' : 'flag'} size={16} /></button>}
        </>}
      </div>}
      {early === id && !canLike && <p role="status">{playFirst}</p>}
      {open && tried && adjusted(tried) === false && <p>There’s no measurement to adjust this to your headphones, so it plays unchanged.</p>}
      {error?.id === id && <div className="te-error" role="alert">
        <p>{error.text}</p>{error.retry && <button onClick={() => void choose(id)}>Try again</button>}
      </div>}
    </li>
  }

  const enough = !!list && list.total >= listMinimum
  const eqs = list?.eqs.filter(eq => eq.id !== link?.id && (enough || eq.mine)) ?? []
  const same = eqs.filter(eq => eq.model === model || !enough), elsewhere = eqs.filter(eq => eq.model !== model)
  const open = showOthers ?? (!same.length && !link)
  const choices = own ? orderNames : orderNames.slice(0, 2)
  return <aside className="te" aria-label="Published EQs">
    {model && <button className="te-model" aria-haspopup="dialog" title="Change headphones" onClick={chooseHeadphones}>
      <Icon name="headphones" size={19} /><span>{model}</span><Icon name="chevron" size={16} />
    </button>}
    <div className="te-scroll" ref={scroll} tabIndex={-1}>
      {link && <ul>{row(link)}</ul>}
      {missing && <p className="te-note" role="alert">This EQ was removed.</p>}
      {failed && <div className="te-message" role="alert">
        <p>Couldn’t load the EQs.</p>
        <button onClick={() => { setFailed(false); setAttempt(attempt + 1) }}>Try again</button>
      </div>}
      {model === '' ? <div className="te-message">
        <Icon name="headphones" size={40} />
        <h2>Which headphones do you have?</h2>
        <button className="primary" aria-haspopup="dialog" onClick={chooseHeadphones}>Choose headphones</button>
      </div> : failed ? null : !list ? <p className="te-note te-loading" role="status">Loading EQs…</p> : <>
        {same.length > 5 && <select className="te-sort" aria-label="Sort EQs" value={choices.includes(order) ? order : 'popular'} onChange={e => setOrder(e.target.value as Order)}>
          {choices.map(name => <option key={name} value={name}>{orders[name]}</option>)}
        </select>}
        {same.length > 0 && <List eqs={sorted(same, order, own)} row={row} />}
        {!enough ? <div className="te-message">
          <h2>Waiting for more EQs</h2>
          <p><span>This list opens at {listMinimum} EQs. </span><span>{list.total === 1 ? 'There is 1' : `There are ${list.total}`} so far.</span></p>
          <p>You can publish yours in Export.</p>
        </div> : !same.length && !link && <div className="te-message">
          <h2>No EQs for your headphones yet</h2>
          <p>You can publish yours in Export.</p>
        </div>}
        {enough && !!model && list.others > 0 && (!measured
          ? <p className="te-note">We can’t show EQs for other headphones because we have no measurement of yours.</p> : <>
          <button className="te-others" aria-expanded={open} onClick={() => setShowOthers(!open)}>
            Other headphones<Icon name="chevron" size={16} />
          </button>
          {open && <>
            <p className="te-note">We use measurements to adjust these to your headphones. It’s not exact.</p>
            <Others {...{ model, row }} own={elsewhere} linked={link?.id} results={others} setResults={setOthers} />
          </>}
        </>)}
      </>}
    </div>
  </aside>
}
