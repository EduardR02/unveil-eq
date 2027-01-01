import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { EQPlot } from './EQPlot'
import { leastSearch, nameKey, type SharedDetail, type SharedList, type SharedPage, type SharedSummary } from './sharedEQ'
import { CookieError, deleteEQ, eqLink, getEQ, likeEQ, listEQs, loadOwn, reportEQ, SharedError, type ListQuery } from './sharedAPI'
import { heardOf, setHeard, useLocal } from './sharedLocal'
import { adjusted, graphCurve, graphDistance, listenerGraph, loadDiamond, MeasurementError, missingFor, tryHeadphone, tryOn, type TriedEQ } from './sharedSession'
import { diamondModels, hasDiamond } from './diamond'
import { ModelPicker } from './ModelPicker'
import { Icon, Modal } from './ui'
import './tryEQs.css'

export function SharedGraph({ graph }: { graph: number[] }) {
  const traces = useMemo(() => [{ tone: 'shared', curve: graphCurve(graph) }], [graph])
  return <div className="te-graph"><EQPlot traces={traces} minTop={6} /></div>
}

export function CopyLink({ id, name, compact = false }: { id: string; name: string; compact?: boolean }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null)
  useEffect(() => {
    if (result !== 'copied') return
    const timer = setTimeout(() => setResult(null), 2000)
    return () => clearTimeout(timer)
  }, [result])
  const url = eqLink(id, name)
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

// The shape at a glance, on the same scale in every row. Up to `most` dB, it can go beyond its box.
const reach = 8
export function Shape({ graph, most = reach, state }: { graph: number[]; most?: number; state?: 'waiting' | 'late' }) {
  const { line, area } = useMemo(() => {
    const line = graph.map((tenths, i) => `${i},${(-Math.max(-most, Math.min(most, tenths / 10))).toFixed(1)}`).join(' ')
    return { line, area: `0,0 ${line} ${graph.length - 1},0` }
  }, [graph, most])
  return <svg className="te-shape" data-state={state} viewBox={`0 ${-reach} ${graph.length - 1} ${reach * 2}`} preserveAspectRatio="none" aria-hidden>
    <polygon points={area} />
    <line x1="0" x2={graph.length - 1} y1="0" y2="0" />
    <polyline points={line} />
  </svg>
}

const noCurve = [0, 0]
// How it will look on your headphones once you try it. That can take a measurement of each,
// so there's only the line at 0 dB until they're here. Picking it asks again after a failure.
function ListenerShape({ eq, model, own, picked }: { eq: SharedSummary; model: string | null; own: number[] | null; picked: boolean }) {
  const [, setLoaded] = useState(0)
  const missing = model === null ? null : missingFor(eq, model), waiting = eq.graph === noCurve || !missing || missing.length > 0
  const late = useRef(false)
  if (waiting) late.current = true
  useEffect(() => {
    if (!missing?.length) return
    let live = true
    Promise.all(missing.map(loadDiamond)).then(() => { if (live) setLoaded(count => count + 1) }, () => { /* Trying it shows the error. */ })
    return () => { live = false }
  }, [missing?.join('\n'), picked])
  const graph = useMemo(() => waiting ? noCurve : listenerGraph(eq, model!, own), [waiting, eq, model, own])
  return <Shape graph={graph} most={11} state={waiting ? 'waiting' : late.current ? 'late' : undefined} />
}

const playFirst = 'Listen for 3 seconds first.'
const listeners = (count: number) => !count ? 'New' : count === 1 ? '1 listener' : `${count} listeners`

function problem(error: unknown) {
  if (error instanceof MeasurementError || error instanceof CookieError) return error.message
  const status = error instanceof SharedError ? error.status : 0
  return status === 404 ? 'This EQ was removed.' : status === 403 ? playFirst
    : status === 429 ? 'Too many requests. Wait a minute and try again.' : 'Something went wrong. Try again.'
}

const orders = { popular: 'Popular', new: 'New', closest: 'Closest to yours', furthest: 'Furthest from yours' }
type Order = keyof typeof orders
const orderNames = Object.keys(orders) as Order[]
// The server sorts by likes and by date. Popular has your own first, even if others can't see them.
function sorted(eqs: SharedSummary[], mine: SharedSummary[], order: Order, own: number[] | null, complete: boolean) {
  const others = eqs.filter(eq => !mine.some(({ id }) => id === eq.id))
  if (order === 'popular' || !own && order !== 'new') return [...mine, ...others]
  if (order === 'new') {
    // Leave your older ones for when the list gets there.
    const oldest = complete || !eqs.length ? 0 : eqs.at(-1)!.published
    return [...mine.filter(eq => eq.published >= oldest), ...others].sort((a, b) => b.published - a.published)
  }
  const all = [...mine, ...others]
  const distance = new Map(all.map(eq => [eq, graphDistance(eq.graph, own!)])), sign = order === 'closest' ? 1 : -1
  return all.sort((a, b) => sign * (distance.get(a)! - distance.get(b)!))
}

type Pages = SharedPage & Partial<SharedList> & { key: string }
// A list from the server, one page after another. `pages` are the previous list's until this one's first page is here.
function useEQs(query: ListQuery | null, wait = 0) {
  const key = JSON.stringify(query)
  const [pages, setPages] = useState<Pages | null>(null)
  const [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0)
  const loading = useRef<string | null>(null), wanted = useRef(key)
  useEffect(() => {
    wanted.current = key
    setFailed(false)
    if (!query || pages?.key === key) return
    const timer = setTimeout(() => {
      listEQs(query).then(first => { if (wanted.current === key) setPages({ ...first, key }) },
        () => { if (wanted.current === key) setFailed(true) })
    }, wait)
    return () => clearTimeout(timer)
  }, [key, attempt])
  useEffect(() => () => { wanted.current = '' }, [])
  // Stays a page ahead of what's shown, so the next one is there when you ask for it.
  function more() {
    const next = pages?.next
    if (!next || pages.key !== key || loading.current === next) return
    loading.current = next
    listEQs(query!, next).then(page => setPages(pages => {
      if (pages?.next !== next) return pages
      const known = new Set(pages.eqs.map(eq => eq.id)) // One may have moved down since the last page.
      return { ...pages, eqs: [...pages.eqs, ...page.eqs.filter(eq => !known.has(eq.id))], next: page.next }
    }), () => { /* The button asks again. */ }).finally(() => { loading.current = null })
  }
  return { pages, done: pages?.key === key, failed, more, retry: () => setAttempt(attempt + 1) }
}

const pageSize = 10
const edge = 20 // The list fades out this close to its top and bottom.
function List({ eqs, more, load, row }: { eqs: SharedSummary[]; more: boolean; load: () => void; row: (eq: SharedSummary) => ReactNode }) {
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
    {(more || eqs.length > pageSize) && <div className="te-more" ref={buttons}>
      {(more || left > 0) && <button className="ghost" onClick={() => {
        setShown(Math.min(shown, eqs.length) + pageSize)
        if (left < 2 * pageSize) load()
      }}>Show {more ? pageSize : Math.min(left, pageSize)} more</button>}
      {shown > pageSize && <button className="ghost" onClick={() => {
        place.current = buttons.current!.getBoundingClientRect().top
        setShown(pageSize)
      }}>Show fewer</button>}
    </div>}
  </>
}

// Only mounted while open, so nothing is requested when it's closed.
function Others({ model, own, linked, text, setText, row }: {
  model: string; own: SharedSummary[]; linked?: string; text: string; setText: (text: string) => void; row: (eq: SharedSummary) => ReactNode
}) {
  // However it's typed, the same search is only sent once.
  const key = nameKey(text), searching = key.length >= leastSearch
  const { pages, done, failed, more, retry } = useEQs(searching ? { not: model, q: key } : { not: model }, searching ? 300 : 0)
  const { deleted } = useLocal()
  const searched = !!pages && 'q' in JSON.parse(pages.key), asked = useRef('')
  if (done) asked.current = text.trim()
  // Without a search, your own come first, and the linked one is already at the top.
  const eqs = pages && (searched ? pages.eqs : [...own, ...pages.eqs.filter(eq => eq.id !== linked && !own.some(({ id }) => id === eq.id))])
    .filter(eq => !deleted.has(eq.id))
  return <>
    <input type="search" className="te-search" placeholder="Search by headphones or name" aria-label="Search other headphones" maxLength={100}
      value={text} onChange={e => setText(e.target.value)} />
    <div className="te-found" data-searching={!!text || undefined}>{failed ? <div className="te-message" role="alert">
      <p>Couldn’t load the EQs.</p>
      <button onClick={retry}>Try again</button>
    </div> : !eqs ? <p className="te-note te-loading" role="status">Loading EQs…</p>
      : eqs.length ? <List key={pages!.key} more={!!pages!.next} load={more} {...{ eqs, row }} />
      : <p className="te-note" role="status">{searched ? `No EQs match “${asked.current}”.` : 'No EQs for other headphones yet.'}</p>}</div>
  </>
}

type Props = {
  model: string | null // null while checking the listener's model
  own: number[] | null // the listener's EQ as a graph, without the sweep
  linked?: string; tried: TriedEQ | null; sweep: boolean
  headphone: TriedEQ | null; setHeadphone: (headphone: TriedEQ) => void // the last one you wanted yours to sound like
  pick: (eq: TriedEQ | null) => void; use: (eq: TriedEQ) => void; chooseHeadphones: () => void
}

export function TryEQs({ model, own, linked, tried, sweep, headphone, setHeadphone, pick, use, chooseHeadphones }: Props) {
  const local = useLocal(), { mine, own: ownIDs, deleted } = local
  const [order, setOrder] = useState<Order>('popular')
  const loaded = useEQs(model ? { model } : null), list = loaded.done && model ? loaded.pages : null
  // Sorting a whole list takes no request. Otherwise the rows stay until the sorted ones are here.
  const sort = !model || !list?.next || order === 'popular' || !own && order !== 'new' ? null : order === 'new' ? 'new' : 'all'
  const sortedEQs = useEQs(sort && { model: model!, sort }), shownList = sort && sortedEQs.done ? sortedEQs : loaded
  const [measured, setMeasured] = useState<{ model: string; is: boolean }>() // whether other EQs can be adjusted to the listener's model
  const [link, setLink] = useState<SharedDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [linkFailed, setLinkFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [search, setSearch] = useState('')
  const [showOthers, setShowOthers] = useState(true)
  const [folded, setFolded] = useState(false)
  const [early, setEarly] = useState<string | null>(null) // the EQ you tried to like before hearing it
  const [loading, setLoading] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [wanted, setWanted] = useState<string | null>(null) // the other headphone, until it's loaded
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ id: string; text: string; retry?: boolean } | null>(null)
  const [asking, setAsking] = useState<'delete' | 'report' | null>(null)
  const cancelled = useRef(false) // with the keyboard, so the focus goes back to where it was
  useEffect(() => { cancelled.current = false })
  const [reported, setReported] = useState<ReadonlySet<string>>(() => new Set())
  const latest = useRef(0)
  useEffect(() => () => { ++latest.current }, [])

  const listed = !!model
  useEffect(() => { if (listed) loadOwn().catch(() => { /* The list still works. */ }) }, [listed])
  useEffect(() => {
    setSearch('')
    if (!model) return
    let live = true
    hasDiamond(model).then(is => { if (live) setMeasured({ model, is }) }, () => { if (live) setMeasured({ model, is: false }) })
    return () => { live = false }
  }, [model])
  useEffect(() => {
    setLink(null)
    setMissing(false)
    setLinkFailed(false)
    if (!linked) return
    let live = true
    getEQ(linked).then(detail => { if (live) setLink(detail) }, error => {
      if (!live) return
      if (error instanceof SharedError && error.status === 404) setMissing(true)
      else setLinkFailed(true)
    })
    return () => { live = false }
  }, [linked, attempt])
  const failed = linkFailed || loaded.failed || sortedEQs.failed

  // Only the last pick counts, even if an earlier one takes longer to load.
  async function choose(id: string, name = '') {
    const request = ++latest.current
    setLoading(id)
    setFolded(false)
    setAsking(null)
    setEarly(null)
    setError(null)
    try {
      const eq = await (id ? tryOn(await getEQ(id), model ?? '') : tryHeadphone(name, model!))
      if (request === latest.current) {
        pick(eq)
        if (!id) {
          setHeadphone(eq)
          setWanted(null)
        }
      }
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
  function like(eq: SharedSummary) {
    if (busy) return
    const { id } = eq, known = heardOf(eq, local)
    if (!known) {
      if (current !== id && loading !== id) void choose(id)
      setEarly(id)
      return
    }
    const { liked, likes = eq.likes } = known
    void send(id, async () => {
      // Show it right away. The server's count follows.
      setHeard(eq, { liked: !liked, likes: Math.max(0, likes + (liked ? -1 : 1)) })
      try { await likeEQ(eq, !liked) } catch (error) {
        setHeard(eq, { liked, likes })
        throw error
      }
    })
  }
  function confirm(id: string, keyboard: boolean) {
    const request = latest.current
    void send(id, async () => {
      if (asking === 'report') {
        await reportEQ(id, local.heard.has(id))
        setReported(previous => new Set(previous).add(id))
        if (keyboard) scroll.current?.querySelector<HTMLElement>('[data-picked] .te-pick')?.focus()
      } else {
        await deleteEQ(id)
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
  // Another headphone is a row too, but nobody published it.
  function row(eq: SharedSummary) {
    const { id, name, by } = eq, known = heardOf(eq, local), mine = ownIDs.has(id)
    const { liked = false, likes = eq.likes, tries = eq.tries } = known ?? {}
    const picked = current === id && tried!.detail.name === name, open = picked && !folded, canLike = !!known
    const about = !id ? 'Without EQ' : eq.model !== model ? mine ? `${eq.model} · Yours` : eq.model : mine ? 'Yours' : by && `by ${by}`
    return <li key={id} data-mine={mine || undefined} data-picked={picked || loading === id || undefined} aria-busy={loading === id || undefined}>
      <div className="te-row">
        <ListenerShape {...{ eq, model, own, picked }} />
        <button className="te-pick" aria-pressed={picked} aria-expanded={picked ? open : undefined} onClick={e => {
          // After a click, leave Space to the player.
          if (e.detail) e.currentTarget.blur()
          if (!picked) return void choose(id, name)
          // Back to this one while another was still loading.
          if (loading !== null) {
            ++latest.current
            setLoading(null)
          }
          setFolded(open && loading === null)
          setAsking(null)
        }}><strong>{name}</strong><small>
          {about && <span>{about}</span>}{id && <span>{listeners(tries)}</span>}
        </small></button>
        {id && (!mine || likes > 0) && <button className="te-like" aria-pressed={liked} data-ready={canLike || undefined} disabled={mine} title={mine || canLike ? undefined : playFirst}
          aria-label={`${liked ? 'Unlike' : 'Like'} ${name}, ${likes} ${likes === 1 ? 'like' : 'likes'}`} onClick={() => like(eq)}>
          <span>{likes || ''}</span><Icon name="heart" size={18} />
        </button>}
      </div>
      {open && tried && <div className="te-actions">
        {asking ? <>
          <span>{asking === 'delete' ? 'Delete this EQ? Its link will stop working.' : 'Report this EQ?'}</span>
          <button className="ghost" autoFocus onClick={e => { cancelled.current = !e.detail; setAsking(null) }}>Cancel</button>
          <button className="danger" disabled={busy} onClick={e => confirm(id, !e.detail)}>{asking === 'delete' ? 'Delete' : 'Report'}</button>
        </> : <>
          <button className="te-use" title={`Open it as a new session${sweep ? ' with your sweep marks' : ''}`} onClick={() => use(tried)}>Use this EQ</button>
          {id && <CopyLink {...{ id, name }} compact />}
          {!id ? null : reported.has(id) ? <small className="te-reported" role="status"><Icon name="check" size={15} />Reported</small>
            : <button key="ask" className="icon ghost" aria-label={mine ? 'Delete' : 'Report'} title={mine ? 'Delete' : 'Report'} autoFocus={cancelled.current}
              onClick={() => setAsking(mine ? 'delete' : 'report')}><Icon name={mine ? 'trash' : 'flag'} size={16} /></button>}
        </>}
      </div>}
      {early === id && !canLike && <p role="status">{playFirst}</p>}
      {open && tried && adjusted(tried) === false && <p>There’s no measurement to adjust this to your headphones, so it plays unchanged.</p>}
      {error?.id === id && <div className="te-error" role="alert">
        <p>{error.text}</p>{error.retry && <button onClick={() => void choose(id, name)}>Try again</button>}
      </div>}
    </li>
  }

  const other = (eq: SharedSummary) => eq.id !== link?.id && !deleted.has(eq.id)
  const yours = mine.filter(other), elsewhere = yours.filter(eq => eq.model !== model)
  const { pages } = shownList, eqs = pages ? pages.eqs.filter(other) : []
  const same = sorted(eqs, yours.filter(eq => eq.model === model), sort && shownList !== sortedEQs ? 'popular' : order, own, !pages?.next)
  const choices = own ? orderNames : orderNames.slice(0, 2)
  const chosen = headphone && headphone.model === model ? headphone.detail : null
  const another = wanted ? { id: '', name: wanted, by: '', model: wanted, published: 0, tries: 0, likes: 0, graph: noCurve } : chosen
  const soundLike = measured?.model === model && measured.is && <>
    <button className="te-others" aria-haspopup="dialog" onClick={e => {
      // After a click, the focus shouldn't come back here from the dialog. Leave Space to the player.
      if (e.detail) e.currentTarget.blur()
      setSearching(true)
    }}>Sound like another headphone<Icon name="headphones" size={16} /></button>
    {another && <ul>{row(another)}</ul>}
  </>
  return <aside className="te" aria-label="Published EQs">
    {model && <button className="te-model" aria-haspopup="dialog" title="Change headphones" onClick={chooseHeadphones}>
      <Icon name="headphones" size={19} /><span>{model}</span><Icon name="chevron" size={16} />
    </button>}
    <div className="te-scroll" ref={scroll} tabIndex={-1}>
      {link && <ul>{row(link)}</ul>}
      {missing && <p className="te-note" role="alert">This EQ was removed.</p>}
      {failed && <div className="te-message" role="alert">
        <p>Couldn’t load the EQs.</p>
        <button onClick={() => {
          if (linkFailed) setAttempt(attempt + 1)
          if (loaded.failed) loaded.retry()
          if (sortedEQs.failed) sortedEQs.retry()
        }}>Try again</button>
      </div>}
      {model === '' ? <div className="te-message">
        <Icon name="headphones" size={40} />
        <h2>Which headphones do you have?</h2>
        <button className="primary" aria-haspopup="dialog" onClick={chooseHeadphones}>Choose headphones</button>
      </div> : failed ? null : !list ? <p className="te-note te-loading" role="status">Loading EQs…</p> : <>
        {same.length > 5 && <select className="te-sort" aria-label="Sort EQs" value={choices.includes(order) ? order : 'popular'} onChange={e => setOrder(e.target.value as Order)}>
          {choices.map(name => <option key={name} value={name}>{orders[name]}</option>)}
        </select>}
        {same.length > 0 && <List key={shownList.pages!.key} eqs={same} more={!!pages?.next} load={shownList.more} row={row} />}
        {!same.length && !link && <div className="te-message">
          <h2>{list.total ? 'No EQs for your headphones yet' : 'No EQs yet'}</h2>
          <p>You can publish yours in Export.</p>
        </div>}
        {!!model && list.others! > 0 && measured?.model === model && (!measured.is
          ? <p className="te-note">We can’t show EQs for other headphones because we have no measurement of yours.</p> : <>
          <button className="te-others" aria-expanded={showOthers} onClick={() => setShowOthers(!showOthers)}>
            Other headphones<Icon name="chevron" size={16} />
          </button>
          {showOthers && <>
            <p className="te-note">We use measurements to adjust these to your headphones. It’s not exact.</p>
            <Others key={model} {...{ model, row }} own={elsewhere} linked={link?.id} text={search} setText={setSearch} />
          </>}
        </>)}
      </>}
    </div>
    {soundLike && <div className="te-foot">{soundLike}</div>}
    {searching && <Modal title="Sound like another headphone" close={() => setSearching(false)}>
      <p>We use measurements for this. It’s not exact.</p>
      <ModelPicker selected="" imported={false} tuning={false} load={async () => (await diamondModels()).filter(name => name !== model)} choose={name => {
        setSearching(false)
        setWanted(name === chosen?.name ? null : name)
        void choose('', name)
      }} />
    </Modal>}
  </aside>
}
