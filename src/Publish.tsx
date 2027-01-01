import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ModelPicker, useKnownModel } from './ModelPicker'
import type { Session } from './session'
import { byLimit, cleanName, nameKey, nameLimit, graphOf, type PublishError } from './sharedEQ'
import { publishEQ, reloadOwn, SharedError } from './sharedAPI'
import { ownFor, useLocal } from './sharedLocal'
import { curveProblem, publishProblem, toSharedEQ, tryEQs } from './sharedSession'
import { CopyLink, SharedGraph } from './TryEQs'
import { Modal } from './ui'

const nicknameKey = 'eq.nickname'
function savedNickname() {
  try { return localStorage.getItem(nicknameKey) ?? '' } catch { return '' }
}

const problems: Record<PublishError | 'limit' | 'failed', string> = {
  name: 'Choose another name. Links and offensive words aren’t allowed.',
  by: 'Choose another nickname. Links and offensive words aren’t allowed.',
  taken: 'There’s already an EQ with this name for your headphones. Choose another name.',
  curve: curveProblem,
  copy: 'Someone already published this exact EQ.',
  limit: 'Too many requests. Wait a minute and try again.',
  failed: 'Couldn’t publish your EQ. Try again.',
}

export function Publish({ session, setModel, close, openEQ }: { session: Session; setModel: (name: string) => void; close: () => void; openEQ: (id: string) => void }) {
  const checked = useKnownModel(session.name), [picked, setPicked] = useState('')
  // The picker only offers known models. The session gets the choice once it's published, so a wrong one can be corrected.
  const model = picked || checked
  const eq = useMemo(() => ({ ...toSharedEQ(session), model: model ?? session.name }), [session, model])
  const reason = useMemo(() => publishProblem(session, eq), [session, eq])
  const graph = useMemo(() => graphOf(eq), [eq])
  const { mine } = useLocal(), previous = mine.find(eq => eq.model === model)
  const [name, setName] = useState('')
  const [by, setBy] = useState(savedNickname)
  const [error, setError] = useState<keyof typeof problems | null>(null)
  const [sending, setSending] = useState(false)
  const [published, setPublished] = useState<Awaited<ReturnType<typeof publishEQ>>>()
  const hint = useId(), first = useRef(null as HTMLInputElement | null)
  const choosing = !reason && model === ''
  // On a phone, the keyboard would cover the graph.
  useEffect(() => { if (!choosing && matchMedia('(pointer: fine)').matches) first.current?.focus() }, [choosing])

  useEffect(() => {
    if (!reason) reloadOwn().catch(() => { /* Publishing still works without the prefilled name. */ })
  }, [reason])
  const previousName = previous?.name
  useEffect(() => { if (previousName) setName(name => name || previousName) }, [previousName])

  async function submit() {
    const title = cleanName(name, nameLimit), nickname = cleanName(by, byLimit)
    if (!title || !nameKey(title)) return setError('name')
    if (nickname === null) return setError('by')
    setError(null)
    setSending(true)
    // If another tab has published one since this opened, say what this replaces before doing it.
    if (!previous && await reloadOwn().then(() => ownFor(eq.model), () => undefined)) return setSending(false)
    try {
      setPublished(await publishEQ({ name: title, by: nickname, eq }))
      if (picked) setModel(picked)
      try { localStorage.setItem(nicknameKey, nickname) } catch { /* Ask again next time. */ }
    } catch (e) {
      const { status, field } = e instanceof SharedError ? e : { status: 0, field: undefined }
      setError(field && Object.hasOwn(problems, field) ? field : status === 429 ? 'limit' : 'failed')
    }
    setSending(false)
  }

  return <Modal title={published ? 'EQ published' : 'Publish your EQ'} close={close}>
    {published ? <>
      <p>{published.name} · {published.model}</p>
      {!published.mine && <p>Your browser blocks cookies, so you can’t edit or delete this EQ later.</p>}
      <div className="te-published">
        <CopyLink id={published.id} name={published.name} />
        <button className="primary" data-step={tryEQs} autoFocus onClick={() => openEQ(published.id)}>Open {tryEQs}</button>
      </div>
    </> : reason ? <p>{reason}</p> : choosing ? <div className="starting-sound">
      <h3>Your headphones</h3>
      <ModelPicker selected="" choose={setPicked} imported={false} tuning={false} />
    </div> : <form className="te-publish stack" onSubmit={event => {
      event.preventDefault()
      if (!sending) void submit()
    }}>
      <div>
        <h3>{eq.model}</h3>
        <SharedGraph graph={graph} />
      </div>
      <label>Name
        <input ref={first} type="text" required maxLength={nameLimit} placeholder="Warm with soft treble" value={name}
          aria-invalid={error === 'name' || error === 'taken'} aria-describedby={hint} onChange={e => { setName(e.target.value); setError(null) }} />
      </label>
      <label>Nickname (optional)
        <input type="text" maxLength={byLimit} autoComplete="nickname" value={by}
          aria-invalid={error === 'by'} aria-describedby={hint} onChange={e => { setBy(e.target.value); setError(null) }} />
      </label>
      <small id={hint}>{error ? <span role="alert">{problems[error]}</span> : <>
        Everyone can see this. Your sweep isn’t included.
        {previous && ` This replaces “${previous.name}”.`}
      </>}</small>
      <button type="submit" className="primary" data-step={tryEQs} disabled={sending || !model || !name.trim()}>{sending ? 'Publishing…' : 'Publish'}</button>
    </form>}
  </Modal>
}
