import { useEffect, useMemo, useRef, useState } from 'react'
import { EQPlot } from './EQPlot'
import { listMinimum, type SharedDetail, type SharedList, type SharedSummary } from './sharedEQ'
import { deleteEQ, eqLink, getEQ, likeEQ, listEQs, reportEQ, SharedError } from './sharedAPI'
import { describe, graphCurve, tryEQs, tryOn, type TriedEQ } from './sharedSession'
import { Icon } from './ui'
import './tryEQs.css'

export function SharedGraph({ graph }: { graph: number[] }) {
  const traces = useMemo(() => [{ tone: 'shared', curve: graphCurve(graph) }], [graph])
  return <div className="te-graph"><EQPlot traces={traces} minTop={6} /></div>
}

export function CopyLink({ id }: { id: string }) {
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
  return <button type="button" aria-live="polite" onClick={copy}>
    <Icon name={result ? 'check' : 'copy'} size={16} />{result ? 'Copied' : 'Copy link'}
  </button>
}

const playFirst = 'Play this EQ for a few seconds first.'
function problem(error: unknown) {
  const status = error instanceof SharedError ? error.status : 0
  return status === 404 ? 'This EQ isn’t available anymore.' : status === 403 ? playFirst
    : status === 429 ? 'Too many requests. Wait a minute and try again.' : 'Something went wrong. Try again.'
}

type Props = {
  model: string | null // null while checking the listener's model
  linked?: string; tried: TriedEQ | null; heard: ReadonlySet<string>; swept: boolean
  compare: (eq: TriedEQ) => void; use: (eq: TriedEQ) => void
  back: () => void; backTo: string
}

// The list scrolls on its own, so a row opened near its end would show nothing new.
function showBody(body: HTMLDivElement | null) {
  body?.closest('li')!.scrollIntoView({ block: 'nearest' })
}

export function TryEQs({ model, linked, tried, heard, swept, compare, use, back, backTo }: Props) {
  const [list, setList] = useState<SharedList | null>(null)
  const [link, setLink] = useState<SharedDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ id: string; text: string } | null>(null)
  const [asking, setAsking] = useState<'delete' | 'report' | null>(null)
  const [reported, setReported] = useState<ReadonlySet<string>>(() => new Set())
  const details = useRef(new Map<string, SharedDetail>())
  const latest = useRef(0)
  useEffect(() => () => { ++latest.current }, [])

  useEffect(() => {
    if (model === null) return
    const request = new AbortController()
    listEQs(model, request.signal).then(setList, () => { if (!request.signal.aborted) setFailed(true) })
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
      setOpen(linked)
    }, error => {
      if (request.signal.aborted) return
      if (error instanceof SharedError && error.status === 404) setMissing(true)
      else setFailed(true)
    })
    return () => request.abort()
  }, [linked, attempt])

  function toggle(id: string) {
    setOpen(open === id ? null : id)
    setAsking(null)
    setError(null)
  }
  // Only the last Compare or Use counts, even if an earlier EQ takes longer to load.
  async function load(id: string, next: (eq: TriedEQ) => void) {
    const request = ++latest.current
    setBusy(id)
    setError(null)
    try {
      let detail = details.current.get(id)
      if (!detail) details.current.set(id, detail = await getEQ(id))
      const eq = await tryOn(detail, model ?? '')
      if (request === latest.current) next(eq)
    } catch (e) {
      if (request === latest.current) setError({ id, text: problem(e) })
    }
    if (request === latest.current) setBusy(null)
  }
  async function send(id: string, action: () => Promise<void>) {
    setBusy(id)
    setError(null)
    try { await action() } catch (e) { setError({ id, text: problem(e) }) }
    setBusy(null)
  }
  function like({ id, liked }: SharedSummary) {
    void send(id, async () => {
      const changes = { ...await likeEQ(id, !liked), liked: !liked }
      setList(list => list && { ...list, eqs: list.eqs.map(eq => eq.id === id ? { ...eq, ...changes } : eq) })
      setLink(link => link?.id === id ? { ...link, ...changes } : link)
    })
  }
  function confirm(id: string) {
    void send(id, async () => {
      if (asking === 'report') {
        await reportEQ(id)
        setReported(previous => new Set(previous).add(id))
      } else {
        await deleteEQ(id)
        setList(list => list && { ...list, eqs: list.eqs.filter(eq => eq.id !== id) })
        setLink(link => link?.id === id ? null : link)
      }
      setAsking(null)
    })
  }

  function row(eq: SharedSummary, showModel = true) {
    const { id, name, by, likes, liked, mine } = eq
    const waiting = busy === id, canLike = liked || heard.has(id)
    return <li key={id} data-current={tried?.detail.id === id || undefined}>
      <button className="te-row" aria-expanded={open === id} onClick={() => toggle(id)}>
        <span className="te-name"><strong>{name}</strong>{by && <small>by {by}</small>}</span>
        <small className="te-about">{showModel && <span>{eq.model}</span>}<span>{describe(eq.bands)}</span></small>
        <small className="te-likes">{likes > 0 && `${likes} ${likes === 1 ? 'like' : 'likes'}`}</small>
        <Icon name="chevron" size={16} />
      </button>
      {open === id && <div className="te-body" ref={showBody}>
        <SharedGraph graph={eq.graph} />
        {asking ? <div className="te-actions">
          <span>{asking === 'delete' ? 'Delete this EQ? Its link will stop working.' : 'Report this EQ?'}</span>
          <button autoFocus onClick={() => setAsking(null)}>Cancel</button>
          <button className="te-danger" disabled={waiting} onClick={() => confirm(id)}>{asking === 'delete' ? 'Delete' : 'Report'}</button>
        </div> : <div className="te-actions">
          <button className="primary" disabled={waiting || model === null} onClick={e => {
            // After a click, leave Space to the player.
            if (e.detail) e.currentTarget.blur()
            void load(id, compare)
          }}><Icon name="headphones" size={16} />Compare</button>
          {!mine && <button aria-pressed={liked} disabled={waiting || !canLike} title={canLike ? undefined : playFirst} onClick={() => like(eq)}>
            <Icon name="heart" size={16} />{liked ? 'Liked' : 'Like'}</button>}
          <button disabled={waiting || model === null} onClick={() => load(id, use)}>Use this EQ</button>
          <CopyLink id={id} />
          {mine ? <button className="ghost" onClick={() => setAsking('delete')}><Icon name="trash" size={16} />Delete</button>
            : <button className="ghost" disabled={reported.has(id)} onClick={() => setAsking('report')}>
              <Icon name="flag" size={16} />{reported.has(id) ? 'Reported' : 'Report'}</button>}
        </div>}
        {error?.id === id && <p role="alert">{error.text}</p>}
      </div>}
    </li>
  }

  const enough = !!list && list.total >= listMinimum
  const eqs = list?.eqs.filter(eq => eq.id !== link?.id && (enough || eq.mine)) ?? []
  const groups = enough
    ? [{ title: model, eqs: eqs.filter(eq => eq.model === model) }, { title: 'Other headphones', eqs: eqs.filter(eq => eq.model !== model) }]
    : [{ title: 'Published by you', eqs }]
  return <section className="te" aria-label={tryEQs}>
    <header className="stage-head">
      <div>
        <h1>{tryEQs}</h1>
        {swept && <p>Every EQ here plays with your sweep corrections added.</p>}
      </div>
      <button className="ghost" onClick={back}><Icon name="back" size={16} />Back to {backTo}</button>
    </header>
    {failed ? <div className="te-note row wrap" role="alert">
      <span>Couldn’t load the EQs.</span>
      <button onClick={() => { setFailed(false); setAttempt(attempt + 1) }}>Try again</button>
    </div> : <>
      {missing && <p className="te-note" role="alert">The EQ in this link isn’t available anymore.</p>}
      {!list ? <p className="te-note" role="status">Loading EQs…</p>
        : !enough ? <div className="te-list te-empty">
          <h2>Not enough EQs yet</h2>
          <p>We’re waiting for more people to publish theirs. Once there are enough, you can try them here.</p>
          <p>To add yours, click <strong>Publish</strong> in Export.</p>
        </div> : model === '' && <p className="te-note">Choose your headphones on the Start page to see EQs for them first.</p>}
    </>}
    {(link || eqs.length > 0) && <div className="te-list">
      {link && <ul>{row(link)}</ul>}
      {groups.map(({ title, eqs }) => eqs.length > 0 && <section key={title}>
        {(!enough || !!model) && <h2>{title}</h2>}
        <ul>{eqs.map(eq => row(eq, !enough || eq.model !== model))}</ul>
      </section>)}
    </div>}
  </section>
}
