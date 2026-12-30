import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { baseline, models } from './baseline'
import { saveFile } from './session'
import { Icon } from './ui'
import { stale } from './sessionStore'
import { startingLabel } from './startingEQ'
import { deleteSession, duplicate, importSession, newSession, nextSessionTitle, recover, retryBalance, sessionJSON, switchSession, type Library } from './sessions'
import './sessions.css'

type Props = {
  library: Library
  apply: (next: Library, stay?: boolean) => Promise<boolean>
  headphones: () => void
  pending: boolean
  warning?: string
  damaged?: string
}

function selectName(input: HTMLInputElement | null) {
  input?.select()
}

function SessionAction({ icon, label, onClick, children }: {
  icon: 'headphones' | 'loop' | 'rewind'; label: string; onClick: () => void; children: ReactNode
}) {
  const hint = useId()
  return <button className="ghost sessionAction" aria-label={label} aria-describedby={hint} onClick={onClick}>
    <Icon name={icon} />
    <span>{label}<small id={hint}>{children}</small></span>
    <Icon name="next" size={16} />
  </button>
}

export function Sessions({ library, apply, headphones, pending, warning, damaged }: Props) {
  const { active, others } = library
  const { session, legacyModel, title } = active
  const { name, marks, choices, originalEQ } = session
  const manualCount = session.manual?.length ?? 0
  const reviews = session.reviews?.length ?? 0
  const [form, setForm] = useState<'new' | 'rename' | 'delete'>()
  const [returnTo, setReturnTo] = useState<typeof form>()
  const [draft, setDraft] = useState('')
  const nameError = useId()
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
      // A long session can contain 256 full-resolution EQ directions in plain JSON.
      if (source && source.size > 8 * 1024 * 1024) {
        setError('That session file is over the 8 MB import limit.')
        return
      }
      const next = source ? importSession(library, await source.text())
        : recover(library, { name, base: Array.from(await baseline(name)), startingTarget: 'AutoEq' })
      if (live.current) apply(next)
    } catch {
      setError(source ? 'Couldn’t import that file. Choose a session JSON saved from Unveil EQ.'
        : 'Couldn’t load the old AutoEq curve. Your session is unchanged.')
    } finally { setLoading(false) }
  }

  function changeForm(next?: typeof form) {
    setError('')
    if (next === 'new') setDraft(nextSessionTitle(library))
    if (next === 'rename') setDraft(title)
    if (!next) setReturnTo(form)
    setForm(next)
  }

  const trimmed = draft.trim()
  const duplicateTitle = !!trimmed && ((form === 'new' && title === trimmed) || others.some(entry => entry.title === trimmed))
  return <fieldset className="sessions" disabled={pending || loading}>
    {warning && <p role="alert">{warning} {warning !== stale && 'Download your session before leaving.'}</p>}
    {damaged !== undefined && <button onClick={() => saveFile('original-session.json', damaged)}>
      <Icon name="download" />Download original data
    </button>}
    {error && <p role="alert">{error}</p>}
    {form === 'delete' ? <>
      <h3>Delete “{title}”?</h3>
      <p>This removes the session and its tuning from this browser. You can’t undo this.</p>
      <div className="sessionButtons">
        <button autoFocus onClick={() => changeForm()}>Cancel</button>
        <button className="danger" onClick={() => apply(deleteSession(library, active.id), true).then(done => { if (done) changeForm() })}><Icon name="trash" />Delete session</button>
      </div>
    </> : form ? <form className="stack" onSubmit={async event => {
      event.preventDefault()
      if (!trimmed || duplicateTitle) return
      setError('')
      if (form === 'new') {
        if (!await apply(newSession(library, trimmed))) setError('Couldn’t create the session.')
      } else if (await apply({ ...library, active: { ...active, title: trimmed } }, true)) {
        changeForm()
      } else setError('Couldn’t rename the session.')
    }}>
      <label>{form === 'new' ? 'New session name' : 'Rename session'}
        <input ref={selectName} autoFocus type="text" required value={draft} aria-invalid={duplicateTitle}
          aria-describedby={duplicateTitle ? nameError : undefined} onChange={event => setDraft(event.target.value)} />
      </label>
      {duplicateTitle && <small id={nameError} role="alert">A session already has that name.</small>}
      <div className="sessionButtons">
        <button type="button" className="ghost" onClick={() => changeForm()}>Cancel</button>
        <button type="submit" className="primary" disabled={!trimmed || duplicateTitle}>{form === 'new' ? 'Create session' : 'Save name'}</button>
      </div>
    </form> : <>
      <div className="sessionCurrent">
        <div className="sessionHeading">
          <h3 className="eyebrow">Current session</h3>
          <button className="ghost" autoFocus={returnTo === 'rename'} onClick={() => changeForm('rename')}>Rename</button>
          <button className="ghost icon sessionDelete" aria-label="Delete" title="Delete session"
            autoFocus={returnTo === 'delete'} onClick={() => changeForm('delete')}><Icon name="trash" /></button>
        </div>
        {others.length ? <label className="button sessionTitle sessionPicker">
          <span aria-hidden>{title}</span><Icon name="chevron" />
          <select aria-label="Switch session" value={active.id} onChange={event => {
            const entry = others.find(item => item.id === Number(event.target.value))
            if (entry) apply(switchSession(library, entry))
          }}>
            <option value={active.id}>{title}</option>
            {others.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label> : <strong className="sessionTitle">{title}</strong>}
        <small>
          <strong>{marks.length}</strong> Sweep {marks.length === 1 ? 'mark' : 'marks'} · <strong>{choices.length}</strong> listening {choices.length === 1 ? 'choice' : 'choices'}
          {reviews > 0 && <> · <strong>{reviews}</strong> Sweep {reviews === 1 ? 'check' : 'checks'}</>}
          {manualCount > 0 && <> · <strong>{manualCount}</strong> manual {manualCount === 1 ? 'filter' : 'filters'}</>}
        </small>
        <div className="sessionButtons">
          <button className="primary" autoFocus={returnTo === 'new'} onClick={() => changeForm('new')}><Icon name="plus" />New session</button>
          <button onClick={() => apply(duplicate(library), true)}><Icon name="copy" size={16} />Duplicate</button>
        </div>
      </div>
      <div className="sessionActions">
        <SessionAction icon="headphones" label="Starting sound" onClick={headphones}>
          {name && `${name} · `}{!name && !session.base.length ? 'Choose a headphone model and starting EQ.' : startingLabel(session)}
          {session.startingTarget === 'Imported' && session.stereo && ' · L/R locked'}
        </SessionAction>
        <SessionAction icon="loop" label="Retry Balance" onClick={() => apply(retryBalance(library))}>
          Start a copy with just your starting sound and sweep marks.
        </SessionAction>
        {originalEQ?.base.length ? <SessionAction icon="rewind" label="Open copy with previous EQ" onClick={() => apply(recover(library, originalEQ))}>
          Restore the previous starting sound{originalEQ.name && ` for ${originalEQ.name}`} and keep your current {manualCount ? 'marks, listening choices and manual filters' : 'marks and listening choices'}.
          {reviews > 0 && ' Sweep checks stay in this session.'}
        </SessionAction> : known === name && <SessionAction icon="rewind" label="Reconstruct in a copy" onClick={() => read()}>
          No previous EQ was saved. Try the old AutoEq curve for {name} with your current marks and choices. It may not match what you heard before.
          {reviews > 0 && ' Sweep checks stay in this session.'}
        </SessionAction>}
      </div>
      <div className="sessionFiles">
        <h3>Session files</h3>
        <small>{!warning && 'Sessions are saved in this browser. '}Files include settings and tuning, not music. Imports open as new sessions.</small>
        <div className="sessionButtons">
          <input ref={file} type="file" hidden accept=".json,application/json" onChange={event => {
            const source = event.target.files?.[0]
            event.target.value = ''
            if (source) read(source)
          }} />
          <button className="ghost" onClick={() => file.current?.click()}><Icon name="upload" size={16} />Import session</button>
          <button className="ghost" onClick={() => saveFile(`${title.replace(/[^\p{L}\p{N} -]/gu, '_')}.json`, sessionJSON(active))}>
            <Icon name="download" size={16} />Download session
          </button>
        </div>
      </div>
    </>}
  </fieldset>
}
