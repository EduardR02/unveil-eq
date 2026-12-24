import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { EQPlot } from './EQPlot'
import { listMinimum, type SharedDetail, type SharedList, type SharedSummary } from './sharedEQ'
import { deleteEQ, eqLink, getEQ, likeEQ, listEQs, reportEQ, SharedError } from './sharedAPI'
import { graphCurve, tryOn, type TriedEQ } from './sharedSession'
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

const playFirst = 'Play this EQ for 3 seconds first.'
function problem(error: unknown) {
  const status = error instanceof SharedError ? error.status : 0
  return status === 404 ? 'This EQ isn’t available anymore.' : status === 403 ? playFirst
    : status === 429 ? 'Too many requests. Wait a minute and try again.' : 'Something went wrong. Try again.'
}

type Props = {
  model: string | null // null while checking the listener's model
  linked?: string; tried: TriedEQ | null; heard: ReadonlySet<string>; swept: boolean
  pick: (eq: TriedEQ) => void; use: (eq: TriedEQ) => void; chooseHeadphones: () => void
}

export function TryEQs({ model, linked, tried, heard, swept, pick, use, chooseHeadphones }: Props) {
  const [list, setList] = useState<SharedList | null>(null)
  const [link, setLink] = useState<SharedDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [showOthers, setShowOthers] = useState(false)
  const [loading, setLoading] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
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
    setAsking(null)
    setError(null)
    try {
      let detail = details.current.get(id)
      if (!detail) details.current.set(id, detail = await getEQ(id))
      const eq = await tryOn(detail, model ?? '')
      if (request === latest.current) pick(eq)
    } catch (e) {
      if (request === latest.current) setError({ id, text: problem(e) })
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

  const current = tried?.detail.id
  function row(eq: SharedSummary) {
    const { id, name, by, likes, liked, mine } = eq
    const picked = current === id, canLike = liked || heard.has(id)
    const about = [eq.model !== model && eq.model, mine ? 'Yours' : by && `by ${by}`].filter(Boolean).join(' · ')
    return <li key={id} data-mine={mine || undefined} data-picked={picked || loading === id || undefined}>
      <div className="te-row">
        <Shape graph={eq.graph} />
        <button className="te-pick" aria-pressed={picked} onClick={e => {
          // After a click, leave Space to the player.
          if (e.detail) e.currentTarget.blur()
          void choose(id)
        }}><strong>{name}</strong>{about && <small>{about}</small>}</button>
        <button className="te-like" aria-pressed={liked} disabled={mine || busy || !canLike} title={mine || canLike ? undefined : playFirst}
          aria-label={`${liked ? 'Unlike' : 'Like'} ${name}, ${likes} ${likes === 1 ? 'like' : 'likes'}`} onClick={() => like(eq)}>
          <span>{likes || ''}</span><Icon name="heart" size={18} />
        </button>
      </div>
      {picked && tried && <div className="te-actions">
        {asking ? <>
          <span>{asking === 'delete' ? 'Delete this EQ? Its link will stop working.' : 'Report this EQ?'}</span>
          <button className="ghost" autoFocus onClick={() => setAsking(null)}>Cancel</button>
          <button className="te-danger" disabled={busy} onClick={() => confirm(id)}>{asking === 'delete' ? 'Delete' : 'Report'}</button>
        </> : <>
          <button className="te-use" title="Open it as a new session with your sweep marks" onClick={() => use(tried)}>Use this EQ</button>
          <CopyLink id={id} compact />
          {mine ? <button className="icon ghost" aria-label="Delete" title="Delete" onClick={() => setAsking('delete')}><Icon name="trash" size={16} /></button>
            : <button className="icon ghost" aria-label="Report" title={reported.has(id) ? 'Reported' : 'Report'} disabled={reported.has(id)}
              onClick={() => setAsking('report')}><Icon name="flag" size={16} /></button>}
        </>}
      </div>}
      {error?.id === id && <p role="alert">{error.text}</p>}
    </li>
  }

  const enough = !!list && list.total >= listMinimum
  const eqs = list?.eqs.filter(eq => eq.id !== link?.id && (enough || eq.mine)) ?? []
  const same = eqs.filter(eq => !model || eq.model === model || !enough), others = model && enough ? eqs.filter(eq => eq.model !== model) : []
  const open = showOthers || !same.length && !link
  return <aside className="te" aria-label="Published EQs">
    {model && <button className="te-model" aria-haspopup="dialog" title="Change headphones" onClick={chooseHeadphones}>
      <Icon name="headphones" size={19} /><span>{model}</span><Icon name="chevron" size={16} />
    </button>}
    <div className="te-scroll">
      {link && <ul>{row(link)}</ul>}
      {missing && <p className="te-note" role="alert">The EQ in this link isn’t available anymore.</p>}
      {failed ? <div className="te-message" role="alert">
        <p>Couldn’t load the EQs.</p>
        <button onClick={() => { setFailed(false); setAttempt(attempt + 1) }}>Try again</button>
      </div> : model === '' ? <div className="te-message">
        <Icon name="headphones" size={40} />
        <h2>Which headphones do you have?</h2>
        <p>You’ll see EQs made on the same model.</p>
        <button className="primary" aria-haspopup="dialog" onClick={chooseHeadphones}>Choose headphones</button>
      </div> : !list ? <p className="te-note" role="status">Loading EQs…</p> : <>
        {same.length > 0 && <ul>{same.map(row)}</ul>}
        {!enough ? <div className="te-message">
          <h2>Not enough EQs yet</h2>
          <p>We’re waiting for more people to publish theirs. Once there are enough, you can try them here.</p>
          <p>To add yours, click <strong>Publish</strong> in Export.</p>
        </div> : !same.length && !link && <div className="te-message">
          <h2>No EQs for your headphones yet</h2>
          <p>To add yours, click <strong>Publish</strong> in Export.</p>
        </div>}
        {others.length > 0 && <>
          <button className="te-others" aria-expanded={open} onClick={() => setShowOthers(!open)}>
            Other headphones <small>{others.length}</small><Icon name="chevron" size={16} />
          </button>
          {open && <>
            <p className="te-note">Adjusted for the difference between the two headphones. Less accurate than an EQ made on yours.</p>
            <ul>{others.map(row)}</ul>
          </>}
        </>}
      </>}
    </div>
    {swept && !!model && (enough || !!link) && <small className="te-foot">Your own sweep corrections are added to each EQ.</small>}
  </aside>
}
