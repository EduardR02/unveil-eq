import { useId, useState, useSyncExternalStore } from 'react'
import { models } from './baseline'
import type { Curve } from './grid'
import { newResearchId, type Session } from './session'
import { commentLimit, exportSummary, ratingLabels, tuningPayload, validFeedback, validTuning, type ExportInfo, type Feedback } from './tuningResearch'
import { canSearchSongs } from './SongSearch'
import { cloud, privacySignal } from './traffic'
import { Icon, Modal } from './ui'

const preferenceKey = 'eq.noResearch'
let storageFailed = false

function enabled() {
  if (!cloud || privacySignal || storageFailed) return false
  try { return !localStorage.getItem(preferenceKey) } catch { return false }
}

function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh)
  window.addEventListener(preferenceKey, refresh)
  return () => {
    window.removeEventListener('storage', refresh)
    window.removeEventListener(preferenceKey, refresh)
  }
}

export function useResearchEnabled() {
  return useSyncExternalStore(subscribe, enabled)
}

export function ResearchSetting({ checked, defaultOpen = false }: { checked: boolean; defaultOpen?: boolean }) {
  const hint = useId()
  const details = useId()
  const [open, setOpen] = useState(defaultOpen)
  function toggle() {
    try {
      if (checked) localStorage.setItem(preferenceKey, '1')
      else localStorage.removeItem(preferenceKey)
    } catch { storageFailed = true }
    window.dispatchEvent(new Event(preferenceKey))
  }
  if (privacySignal) return <p className="research">Your browser’s privacy settings turned off research sharing.</p>
  return <div className="research">
    <label><input type="checkbox" checked={checked} onChange={toggle} aria-describedby={hint} />Share my tunings for research</label>
    <p id={hint}>Applies to every full preset you copy or download in this browser.</p>
    <button type="button" className="ghost" aria-expanded={open} aria-controls={details} onClick={() => setOpen(!open)}>
      What gets shared? <Icon name="chevron" size={16} />
    </button>
    <div id={details} hidden={!open}>
      <p>We study how people tune the same headphones. When you export, we save:</p>
      <ul>
        <li>The date and app version</li>
        <li>A random per-session preset ID, to avoid duplicate exports and group later edits of the same preset</li>
        <li>Your headphone model if listed, and starting target</li>
        <li>Sweep settings, marks (including tone or pink noise) and strength estimates</li>
        <li>Listening choices, fine adjustments and whether you finished Balance early</li>
        <li>Upper EQ limit, export mode, filter limit and EQ curves</li>
      </ul>
      <p>If you review sweep marks, we include which marks you checked together, the type and order of each check, how much you kept, and any automatic rebalancing.</p>
      <p>For saved comparisons, we include how many different {canSearchSongs() ? 'files or previews' : 'local files'} you played, whether you used tab audio and how many rounds these counts cover. We can’t identify songs in a shared tab.</p>
      <p>Ratings and comments are only sent through Give feedback. A random code and the preset ID let us match feedback to this tuning if sharing is on when you send it.</p>
      <p>If you start with your own EQ, we note that it was imported and whether it had separate left/right channels, but leave out the headphone model, starting EQ and correction curve. We include how many manual filters are enabled, never their settings. Manual filter settings, music, file names and session names stay on your device. We don’t attach a location or user ID.</p>
      <p>Turning this off stops future sharing in this browser. It doesn’t remove past contributions.</p>
    </div>
  </div>
}

// Only the two submissions for this tuning can share a reference. Nothing persists across page loads.
type Status = 'sending' | 'sent' | 'failed'
type Contribution = { session: Session; ref: string; draft?: Feedback; research?: Status; feedback?: Status }
const contributions = new WeakMap<Session['choices'], Contribution>()
const legacySessionIds = new WeakMap<number[], string>()
const listeners = new Set<() => void>()

function resolveSessionId(session: Session, onSessionId?: (id: string) => void) {
  if (session.researchId) return session.researchId
  let id = legacySessionIds.get(session.base)
  if (!id) {
    id = newResearchId()
    legacySessionIds.set(session.base, id)
  }
  onSessionId?.(id)
  return id
}

function enabledManualCount(session: Session) {
  return session.manual?.reduce((count, filter) => count + Number(filter.enabled), 0) ?? 0
}

function watchContribution(refresh: () => void) {
  listeners.add(refresh)
  return () => { listeners.delete(refresh) }
}

function current(session: Session) {
  const entry = contributions.get(session.choices)
  const last = entry?.session
  return last && last.marks === session.marks && last.upperHz === session.upperHz
    && last.reviews === session.reviews && last.sweepMode === session.sweepMode && last.settings === session.settings
    && last.base === session.base && last.stereo === session.stereo && last.name === session.name && last.startingTarget === session.startingTarget
    && last.pass === session.pass && last.balanceEnd === session.balanceEnd && last.finishedEarly === session.finishedEarly
    && last.fit.mode === session.fit.mode && last.fit.customLimit === session.fit.customLimit
    && enabledManualCount(last) === enabledManualCount(session) ? entry : undefined
}

function update(session: Session, change: Partial<Pick<Contribution, 'draft' | 'research' | 'feedback'>>) {
  const entry = { ...(current(session) ?? { session, ref: newResearchId() }), ...change }
  contributions.set(session.choices, entry)
  if ('draft' in change || 'feedback' in change) {
    for (const refresh of listeners) refresh()
  }
  return entry.ref
}

async function post(path: string, data: unknown) {
  try {
    const response = await fetch(path, {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    })
    return response.status === 204
  } catch { return false }
}

async function sendTuning(session: Session, correction: Curve, preference: Curve, ref: string, exportInfo: ExportInfo, sessionId: string) {
  try {
    const names = session.name && session.startingTarget !== 'Imported' ? await models() : []
    if (!enabled()) return false
    const data = tuningPayload(session, correction, preference, names, ref, exportInfo, sessionId)
    return validTuning(data) && post('/api/tuning', data)
  } catch { return false }
}

const comparisons = [['stock', 'Compared with no EQ'], ['previousEQ', 'Compared with your previous EQ']] as const
const ratings = Object.keys(ratingLabels) as (keyof typeof ratingLabels)[]
const empty: Feedback = { stock: null, previousEQ: null, comment: '' }

function FeedbackButton({ session, link, onSessionId }: { session: Session; link: boolean; onSessionId?: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const entry = useSyncExternalStore(watchContribution, () => current(session))
  const { feedback, draft = empty } = entry ?? {}
  const sending = feedback === 'sending'
  function edit(change: Partial<Feedback>) {
    update(session, { draft: { ...draft, ...change }, feedback: undefined })
  }
  async function submit() {
    if (!entry || sending) return
    const linked = link && enabled()
    const sessionId = linked ? resolveSessionId(session, onSessionId) : null
    const data = { ...draft, comment: draft.comment.trim(), tuningRef: linked ? entry.ref : null, sessionId }
    if (!validFeedback(data)) return
    update(session, { feedback: 'sending' })
    const sent = await post('/api/feedback', data)
    if (current(session)?.ref !== entry.ref) return
    if (sent) {
      setOpen(false)
      update(session, { feedback: 'sent', draft: undefined })
    } else update(session, { feedback: 'failed' })
  }
  if (feedback === 'sent') return <span className="ex-thanks" role="status"><Icon name="check" />Feedback sent</span>
  return <>
    <button className="ex-give" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {sending ? 'Sending feedback…' : feedback === 'failed' ? 'Retry feedback' : 'Give feedback'}
    </button>
    {open && <Modal title="How does your new EQ sound?" close={() => setOpen(false)}>
      <form className="ex-feedback" onSubmit={event => { event.preventDefault(); void submit() }}>
        {comparisons.map(([key, label]) => <div key={key}>
          <strong>{label}</strong>
          <div className="seg" role="group" aria-label={label}>
            {ratings.map(value => <button key={value} type="button" disabled={sending} aria-pressed={draft[key] === value}
              onClick={() => edit({ [key]: draft[key] === value ? null : value })}>{ratingLabels[value]}</button>)}
          </div>
        </div>)}
        <label>
          <span className="row"><strong>Comments</strong>{draft.comment.length > commentLimit * 0.8 && <small>{draft.comment.length} / {commentLimit}</small>}</span>
          <textarea rows={4} maxLength={commentLimit} value={draft.comment} disabled={sending}
            placeholder="What sounds better? What would you still change?"
            onChange={event => edit({ comment: event.target.value })} />
        </label>
        <small>{link && 'Linked to your exported preset. '}Please skip personal details.</small>
        {feedback === 'failed' && <p role="alert">Couldn’t send your feedback. Try again.</p>}
        <button className="primary" disabled={sending || !(draft.stock || draft.previousEQ || draft.comment.trim())}>
          {sending ? 'Sending…' : 'Send feedback'}
        </button>
      </form>
    </Modal>}
  </>
}

export function useResearch(session: Session, correction: Curve, preference: Curve, full: boolean, onSessionId?: (id: string) => void) {
  const checked = useResearchEnabled()
  if (!cloud) return null
  const hasTuning = session.marks.length > 0 || session.choices.length > 0
  function onExport(exportInfo: ExportInfo = exportSummary(session)) {
    const latest = current(session)?.research
    if (!full || !hasTuning || !checked || !enabled() || latest === 'sending' || latest === 'sent') return
    const sessionId = resolveSessionId(session, onSessionId)
    const ref = update(session, { research: 'sending' })
    void sendTuning(session, correction, preference, ref, exportInfo, sessionId).then(sent => {
      if (current(session)?.ref === ref) update(session, { research: sent ? 'sent' : 'failed' })
    })
  }
  return { onExport, feedback: full ? <FeedbackButton session={session} link={checked && hasTuning} onSessionId={onSessionId} /> : null }
}
