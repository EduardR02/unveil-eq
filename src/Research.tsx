import { useId, useState, useSyncExternalStore } from 'react'
import { models } from './baseline'
import type { Curve } from './grid'
import type { Session } from './session'
import { commentLimit, ratingLabels, tuningPayload, validFeedback, validTuning, type Feedback } from './tuningResearch'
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

export function ResearchSetting({ checked, status }: { checked: boolean; status?: Status }) {
  const hint = useId()
  const details = useId()
  const [open, setOpen] = useState(false)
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
    <p id={hint} role="status" className="research-hint">
      <span aria-hidden={!!status}>Applies to every full preset you copy or download in this browser.</span>
      {status && (status === 'failed'
        ? <span className="research-error">Sharing failed. Copy or download again to retry.</span>
        : <span><span className="research-receipt">{status === 'sent' ? 'Tuning shared.' : 'Sharing…'}</span> Applies to all full presets in this browser.</span>)}
    </p>
    <button type="button" className="ghost" aria-expanded={open} aria-controls={details} onClick={() => setOpen(!open)}>
      What gets shared? <Icon name="chevron" size={16} />
    </button>
    <div id={details} hidden={!open}>
      <p>We study how people tune the same headphones. When you export, we save the date, headphone model if listed, starting target, sweep settings, marks and strength estimates, listening choices, fine adjustments, upper EQ limit and EQ curves.</p>
      <p>If you review Sweep marks, we include which marks you checked together, the type and order of each check, how much you kept or whether you heard a tie, and any automatic rebalancing.</p>
      <p>For saved comparisons, we include how many different local files you played, whether you used tab audio and how many rounds these counts cover. We can’t identify songs in a shared tab.</p>
      <p>Ratings and comments are only sent through Give feedback. A random code lets us match feedback to this tuning if sharing is on when you send it.</p>
      <p>If you start with your own EQ, we leave out the headphone model, starting EQ and correction curve. Manual filters, music, file names and session names stay on your device. We don’t attach a location or user ID.</p>
      <p>Turning this off stops future sharing in this browser. It doesn’t remove past contributions.</p>
    </div>
  </div>
}

// Only the two submissions for this tuning can share a reference. Nothing persists across page loads.
type Status = 'sending' | 'sent' | 'failed'
type Contribution = { session: Session; ref: string; draft?: Feedback; research?: Status; feedback?: Status }
const contributions = new WeakMap<Session['choices'], Contribution>()
const listeners = new Set<() => void>()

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
    && last.pass === session.pass && last.balanceEnd === session.balanceEnd ? entry : undefined
}

function update(session: Session, change: Partial<Pick<Contribution, 'draft' | 'research' | 'feedback'>>) {
  const entry = { ...(current(session) ?? { session, ref: crypto.randomUUID() }), ...change }
  contributions.set(session.choices, entry)
  for (const refresh of listeners) refresh()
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

async function sendTuning(session: Session, correction: Curve, preference: Curve, ref: string) {
  try {
    const names = session.name && session.startingTarget !== 'Imported' ? await models() : []
    if (!enabled()) return false
    const data = tuningPayload(session, correction, preference, names, ref)
    return validTuning(data) && post('/api/tuning', data)
  } catch { return false }
}

const comparisons = [['stock', 'Compared with no EQ'], ['previousEQ', 'Compared with my previous EQ']] as const
const ratings = Object.keys(ratingLabels) as (keyof typeof ratingLabels)[]
const empty: Feedback = { stock: null, previousEQ: null, comment: '' }

function FeedbackButton({ session, link }: { session: Session; link: boolean }) {
  const [open, setOpen] = useState(false)
  const entry = useSyncExternalStore(watchContribution, () => current(session))
  const { feedback, draft = empty } = entry ?? {}
  const sending = feedback === 'sending'
  function edit(change: Partial<Feedback>) {
    update(session, { draft: { ...draft, ...change }, feedback: undefined })
  }
  async function submit() {
    if (!entry || sending) return
    const data = { ...draft, comment: draft.comment.trim(), tuningRef: link && enabled() ? entry.ref : null }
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
        <p>Rate either comparison, leave a comment, or do both.</p>
        {comparisons.map(([key, label]) => <div key={key}>
          <strong>{label}</strong>
          <div className="seg" role="group" aria-label={label}>
            {ratings.map(value => <button key={value} type="button" disabled={sending} aria-pressed={draft[key] === value}
              onClick={() => edit({ [key]: draft[key] === value ? null : value })}>{ratingLabels[value]}</button>)}
          </div>
        </div>)}
        <label>
          <span className="row"><strong>Comments</strong><small>{draft.comment.length} / {commentLimit}</small></span>
          <textarea rows={4} maxLength={commentLimit} value={draft.comment} disabled={sending}
            placeholder="What changed? Is there anything you’d still adjust?"
            onChange={event => edit({ comment: event.target.value })} />
        </label>
        <small>{link ? 'Your feedback will be linked to this tuning if you share it for research.' : 'Your tuning won’t be included.'} Please leave out personal details.</small>
        {feedback === 'failed' && <p role="alert">Couldn’t send your feedback. Please try again.</p>}
        <button className="primary" disabled={sending || !(draft.stock || draft.previousEQ || draft.comment.trim())}>
          {sending ? 'Sending…' : 'Send feedback'}
        </button>
      </form>
    </Modal>}
  </>
}

export function useResearch(session: Session, correction: Curve, preference: Curve, full: boolean) {
  const checked = useResearchEnabled()
  const status = useSyncExternalStore(watchContribution, () => current(session)?.research)
  if (!cloud) return null
  const hasTuning = session.marks.length > 0 || session.choices.length > 0
  function onExport() {
    const latest = current(session)?.research
    if (!full || !hasTuning || !checked || !enabled() || latest === 'sending' || latest === 'sent') return
    const ref = update(session, { research: 'sending' })
    void sendTuning(session, correction, preference, ref).then(sent => {
      if (current(session)?.ref === ref) update(session, { research: sent ? 'sent' : 'failed' })
    })
  }
  return { onExport, control: <>
    <ResearchSetting checked={checked} status={checked && full ? status : undefined} />
    {full && <FeedbackButton session={session} link={checked && hasTuning} />}
  </> }
}
