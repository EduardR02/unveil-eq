import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { baseline, models } from './baseline'
import { saveFile } from './session'
import { Icon } from './ui'
import { stale } from './sessionStore'
import { startingLabel } from './startingEQ'
import { deleteActive, duplicate, importSession, newSession, recover, sessionJSON, switchSession, type Library } from './sessions'
import './sessions.css'

type Props = {
  library: Library
  apply: (next: Library, rename?: boolean) => Promise<boolean>
  headphones: () => void
  pending: boolean
  warning?: string
  damaged?: string
}

export function Sessions({ library, apply, headphones, pending, warning, damaged }: Props) {
  const { active, others } = library
  const { session, legacyModel, title } = active
  const { name, marks, choices, originalEQ } = session
  const [form, setForm] = useState<'new' | 'rename' | 'delete'>()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [known, setKnown] = useState<string>()
  const file = useRef<HTMLInputElement>(null)
  const live = useRef(true)
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  useEffect(() => {
    if (!legacyModel || legacyModel !== name || session.base.length || originalEQ?.base.length) return
    models().then(names => { if (names.includes(name)) setKnown(name) }, () => setError('Couldn’t check the old AutoEq model list.'))
  }, [name, legacyModel, session.base, originalEQ])

  async function read(source?: File) {
    setError('')
    setLoading(true)
    try {
      if (source && source.size > 2 * 1024 * 1024) throw Error('Session file too large.')
      const next = source ? importSession(library, await source.text())
        : recover(library, { name, base: Array.from(await baseline(name)), startingTarget: 'AutoEq' })
      if (live.current) apply(next)
    } catch {
      setError(source ? 'Couldn’t import that file. Choose a session JSON saved from Unveil EQ.'
        : 'Couldn’t load the old AutoEq curve. Your session is unchanged.')
    } finally { setLoading(false) }
  }

  const duplicateTitle = others.some(entry => entry.title === draft.trim()) || (form === 'new' && title === draft.trim())
  return <fieldset className="sessions" disabled={pending || loading}>
    {warning && <p role="alert">{warning} {warning !== stale && 'Download your session before leaving.'}</p>}
    {damaged !== undefined && <button onClick={() => saveFile('original-session.json', damaged)}>Download original data</button>}
    {error && <p role="alert">{error}</p>}
    {form === 'delete' ? <>
      <h3>Delete “{title}”?</h3>
      <p>This removes the session and its tuning from this browser. You can’t undo this.</p>
      <div className="row wrap">
        <button autoFocus onClick={() => setForm(undefined)}>Cancel</button>
        <button className="danger" onClick={() => apply(deleteActive(library))}>Delete session</button>
      </div>
    </> : form ? <form className="stack" onSubmit={async event => {
      event.preventDefault()
      if (!draft.trim() || duplicateTitle) return
      setError('')
      if (form === 'new') {
        if (!await apply(newSession(library, draft))) setError('Couldn’t create the session.')
      } else if (await apply({ ...library, active: { ...active, title: draft.trim() } }, true)) {
        setForm(undefined)
      } else setError('The session name hasn’t changed. Your draft is below.')
    }}>
      <label>{form === 'new' ? 'New session name' : 'Rename session'}
        <input autoFocus type="text" required value={draft} onChange={event => setDraft(event.target.value)} onFocus={event => event.target.select()} />
      </label>
      {duplicateTitle && <small role="alert">A session already has that name.</small>}
      <div className="row wrap">
        <button type="button" className="ghost" onClick={() => { setError(''); setForm(undefined) }}>Cancel</button>
        <button type="submit" className="primary" disabled={!draft.trim() || duplicateTitle}>{form === 'new' ? 'Create session' : 'Save name'}</button>
      </div>
    </form> : <>
      <div>
        <div className="sessionActions">
          {others.length ? <label className="button sessionPicker">
            <span aria-hidden>{title}</span><Icon name="chevron" size={16} />
            <select aria-label="Switch session" value={active.id} onChange={event => {
              const entry = others.find(item => item.id === Number(event.target.value))
              if (entry) apply(switchSession(library, entry))
            }}>
              {[active, ...others].map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </label> : <h3>{title}</h3>}
          <button className="ghost" onClick={() => { setDraft(title); setForm('rename') }}>Rename</button>
        </div>
        <small>{marks.length} Sweep {marks.length === 1 ? 'mark' : 'marks'} · {choices.length} listening {choices.length === 1 ? 'choice' : 'choices'}</small>
      </div>
      <div className="sessionActions">
        <button onClick={() => { setDraft(''); setForm('new') }}>New session</button>
        <button onClick={() => apply(duplicate(library))}>Duplicate</button>
      </div>
      <div className="sessionGroup">
        <div className="sessionActions">
          <button onClick={headphones}>Starting sound</button>
          <small>{name && `${name} · `}{startingLabel(session)}</small>
        </div>
        <div className="sessionActions">
          <button onClick={() => apply(duplicate(library, true))}>Retry Balance</button>
          <small>Keep your Sweep and starting sound in a new session without listening choices.</small>
        </div>
        {originalEQ?.base.length ? <div className="sessionRecovery">
          <h3>Previous starting sound{originalEQ.name && ` · ${originalEQ.name}`}</h3>
          <small>This restores only the starting EQ. Your copy keeps your current marks and listening choices.</small>
          <button onClick={() => apply(recover(library, originalEQ))}>Open copy with previous EQ</button>
        </div> : known === name && <div className="sessionRecovery">
          <h3>Earlier AutoEq for {name}</h3>
          <small>No previous EQ was saved. Try the old AutoEq curve with your current marks and choices. It may not match what you heard before.</small>
          <button onClick={() => read()}>Reconstruct in a copy</button>
        </div>}
      </div>
      <div className="sessionGroup">
        <div className="sessionActions">
          <input ref={file} type="file" hidden accept=".json,application/json" onChange={event => {
            const source = event.target.files?.[0]
            event.target.value = ''
            if (source) read(source)
          }} />
          <button className="ghost" onClick={() => file.current?.click()}>Import JSON</button>
          <button className="ghost" onClick={() => saveFile(`${title.replace(/[^\p{L}\p{N} -]/gu, '_')}.json`, sessionJSON(active))}>Download session</button>
          <button className="ghost" onClick={() => setForm('delete')}>Delete</button>
        </div>
        <small>{!warning && 'Sessions are saved in this browser. '}JSON includes settings and tuning, not music. Imports open as new sessions.</small>
      </div>
    </>}
  </fieldset>
}
