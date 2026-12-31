import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react'
import { baseline, models } from './baseline'
import { Progress } from './Progress'
import { saveFile, type Session } from './session'
import { sessionGraph } from './sharedSession'
import { stale } from './sessionStore'
import { deleteSession, duplicate, hasTuning, importSession, newSession, nextSessionTitle, recover, renameSession, retryBalance, sessionJSON, switchSession, type Entry, type Library } from './sessions'
import { startingLabel } from './startingEQ'
import { Shape } from './TryEQs'
import { Icon, Modal } from './ui'
import './sessions.css'

type Props = {
  title: string
  library: Library
  apply: (next: Library, stay?: boolean) => Promise<boolean> // stay keeps the dialog open
  headphones: () => void
  close: () => void
  opening: boolean
  pending: boolean
  warning?: string
  damaged?: string
}
type Form = { kind: 'new' } | { kind: 'rename' | 'delete'; id: number; session: Session }

// Another tab can delete the session, or change the tuning you were asked to delete.
export function stillAsked(form: Form | undefined, entries: Entry[]) {
  if (!form || form.kind === 'new') return form
  const entry = entries.find(entry => entry.id === form.id)
  if (entry && (form.kind === 'rename' || entry.session === form.session)) return form
}

const nameLimit = 100
// The second half of a double-click can land on a button that has just moved under the pointer.
const single = (event: MouseEvent) => event.detail < 2
const graphs = new WeakMap<Session, number[]>()
function graphFor(session: Session) {
  let graph = graphs.get(session)
  if (!graph) graphs.set(session, graph = sessionGraph(session))
  return graph
}

// The headphones and starting EQ, unless the name already says it.
function details({ title, session }: Entry) {
  const label = session.base.length ? startingLabel(session) : ''
  return [session.name, label].filter(text => text && !title.includes(text)).join(' · ') + (session.stereo ? ' · L/R locked' : '')
}

function NameForm({ label, visible, submit, initial, taken, save, cancel }: {
  label: string; visible?: boolean; submit: string; initial: string; taken: (name: string) => boolean; save: (name: string) => void; cancel: () => void
}) {
  const [draft, setDraft] = useState(initial)
  const error = useId(), input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    input.current!.focus()
    input.current!.select()
  }, [])
  const name = draft.trim(), duplicated = taken(name)
  function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (name && !duplicated) save(name)
  }
  return <form className="sn-form" onSubmit={onSubmit}>
    <label>{visible && <span>{label}</span>}
      <input ref={input} type="text" required maxLength={nameLimit} autoComplete="off" aria-label={visible ? undefined : label} value={draft} aria-invalid={duplicated}
        aria-describedby={duplicated ? error : undefined} onChange={event => setDraft(event.target.value)} />
    </label>
    {duplicated && <small id={error} role="alert">A session already has that name.</small>}
    <div className="sn-buttons">
      <button type="button" className="ghost" onClick={cancel}>Cancel</button>
      <button type="submit" className="primary" disabled={!name || duplicated}>{submit}</button>
    </div>
  </form>
}

export function Sessions({ title: heading, library, apply, headphones, close, opening, pending, warning, damaged }: Props) {
  const { active, others } = library
  const { session, legacyModel } = active
  const { name, originalEQ } = session
  const entries = useMemo(() => [active, ...others], [active, others])
  const [asked, setForm] = useState<Form>()
  const form = stillAsked(asked, entries)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [known, setKnown] = useState<string>()
  const file = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLDivElement>(null)
  // Where the focus goes once the list has changed.
  const focus = useRef<string>(undefined)
  const live = useRef(true)
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  useLayoutEffect(() => {
    if (!focus.current) return
    const target = body.current?.closest('dialog')?.querySelector<HTMLElement>(focus.current)
    focus.current = undefined
    target?.focus()
  })
  useEffect(() => {
    if (!legacyModel || legacyModel !== name || session.base.length || originalEQ?.base.length) return
    models().then(names => { if (names.includes(name)) setKnown(name) }, () => setError('Couldn’t check the old AutoEq model list.'))
  }, [name, legacyModel, session.base, originalEQ])

  // Buttons stay enabled while a change is saved, or they would flicker and lose the focus.
  const busy = pending || loading
  async function run(next: Library, stay = false, target?: string, failed = '') {
    if (busy) return
    setError('')
    if (await apply(next, stay)) {
      if (!stay || !live.current) return
      focus.current = target
      setForm(undefined)
    } else setError(failed)
  }

  async function read(source?: File) {
    if (busy) return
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
      if (live.current) void apply(next)
    } catch {
      setError(source ? 'Couldn’t import that file. Choose a session JSON saved from Unveil EQ.'
        : 'Couldn’t load the old AutoEq curve. Your session is unchanged.')
    } finally { setLoading(false) }
  }

  function ask(next: Form) {
    setError('')
    setForm(next)
  }
  function cancel() {
    if (!form) return
    focus.current = form.kind === 'new' ? '.sn-new' : `#session-${form.id} .sn-${form.kind}`
    setForm(undefined)
  }
  function remove(entry: Entry) {
    const at = entries.indexOf(entry), next = entries[at + 1] ?? entries[at - 1]
    void run(deleteSession(library, entry.id), true, next && entries.length > 2 ? `#session-${next.id} .sn-delete` : '.sn-new')
  }
  const taken = (id?: number) => (name: string) => entries.some(entry => entry.id !== id && entry.title === name)
  const files = <input ref={file} type="file" hidden accept=".json,application/json" onChange={event => {
    const source = event.target.files?.[0]
    event.target.value = ''
    if (source) void read(source)
  }} />

  function row(entry: Entry) {
    const { id, title, session } = entry, open = entry === active
    const editing = form && form.kind !== 'new' && form.id === id ? form.kind : undefined
    const about = details(entry)
    // Without other sessions, deleting an empty one would only bring up another.
    const removable = entries.length > 1 || hasTuning(session)
    const tools = <div className="sn-tools">
      <button className="icon ghost sn-rename" aria-label={`Rename ${title}`} title="Rename" onClick={() => ask({ kind: 'rename', id, session })}><Icon name="pencil" size={17} /></button>
      {removable && <button className="icon ghost sn-delete" aria-label={`Delete ${title}`} title="Delete"
        onClick={event => { if (hasTuning(session)) ask({ kind: 'delete', id, session }); else if (single(event)) remove(entry) }}><Icon name="trash" size={17} /></button>}
    </div>
    return <li key={id} id={`session-${id}`} data-open={open || undefined} data-editing={editing}>
      <div className="sn-row">
        <Shape graph={graphFor(session)} />
        {editing === 'rename' ? <NameForm label="Rename session" submit="Save name" initial={title} taken={taken(id)} cancel={cancel}
          save={name => name === title ? cancel() : void run(renameSession(library, id, name), true, `#session-${id} .sn-rename`, 'Couldn’t rename the session.')} /> : <>
          <button className="sn-pick" aria-current={open || undefined} onClick={event => { if (single(event)) { if (open) close(); else void run(switchSession(library, entry)) } }}>
            {open && <span className="sn-current">Current session</span>}
            <span className="sn-name"><strong>{title}</strong>{about && <span>{about}</span>}</span>
            <span className="sn-progress"><Progress session={session} /></span>
          </button>
          {!editing && tools}
        </>}
      </div>
      {editing === 'delete' ? <div className="sn-confirm">
        <span id={`delete-${id}`}>Delete this session? You can’t undo this.</span>
        <div className="sn-buttons">
          <button className="ghost" autoFocus aria-describedby={`delete-${id}`} onClick={cancel}>Cancel</button>
          <button className="danger" onClick={event => { if (single(event)) remove(entry) }}>Delete</button>
        </div>
      </div> : open && !editing && <>
        <div className="sn-actions">
          <button className="ghost" onClick={headphones}><Icon name="headphones" size={16} />Starting sound</button>
          {session.choices.length > 0 && <button className="ghost" title="Start a copy with just your starting sound and sweep marks."
            onClick={() => void run(retryBalance(library))}><Icon name="loop" size={16} />Retry Balance</button>}
          <button className="ghost" onClick={() => {
            const next = duplicate(library)
            void run(next, true, `#session-${next.others[0].id} .sn-pick`)
          }}><Icon name="copy" size={16} />Duplicate</button>
          <button className="ghost" onClick={() => saveFile(`${title.replace(/[^\p{L}\p{N} -]/gu, '_')}.json`, sessionJSON(entry))}><Icon name="download" size={16} />Download</button>
        </div>
        {recovery()}
      </>}
    </li>
  }

  function recovery(): ReactNode {
    const filters = !!session.manual?.length
    const checks = session.reviews?.length ? ' Sweep checks stay in this session.' : ''
    if (originalEQ?.base.length) return <div className="sn-recover">
      <p>Restore the previous starting sound{originalEQ.name && ` for ${originalEQ.name}`} and keep your current {filters ? 'marks, listening choices and manual filters' : 'marks and listening choices'}.{checks}</p>
      <button onClick={() => void run(recover(library, originalEQ))}><Icon name="rewind" size={17} />Open copy with previous EQ</button>
    </div>
    return known === name && <div className="sn-recover">
      <p>No previous EQ was saved. Try the old AutoEq curve for {name} with your current marks and choices. It may not match what you heard before.{checks}</p>
      <button onClick={() => void read()}><Icon name="rewind" size={17} />Reconstruct in a copy</button>
    </div>
  }

  return <Modal title={heading} close={close} back={form && cancel} action={!opening &&
    <button className="primary sn-new" disabled={form?.kind === 'new'} onClick={() => ask({ kind: 'new' })}><Icon name="plus" size={17} />New session</button>}>
    {opening ? <p role="status">Loading sessions…</p> : <div className="sn" ref={body} aria-busy={busy}>
      {warning && <p role="alert">{warning} {warning !== stale && 'Download your session before leaving.'}</p>}
      {damaged !== undefined && <button onClick={() => saveFile('original-session.json', damaged)}>
        <Icon name="download" />Download original data
      </button>}
      {error && <p role="alert">{error}</p>}
      {form?.kind === 'new' && <NameForm label="New session name" visible submit="Create session" initial={nextSessionTitle(library)} taken={taken()} cancel={cancel}
        save={name => void run(newSession(library, name), false, undefined, 'Couldn’t create the session.')} />}
      <ul className="sn-list scrolls">{entries.map(row)}</ul>
      <div className="sn-foot">
        {!warning && <small>Sessions are saved in this browser.</small>}
        {files}
        <button className="ghost" onClick={() => file.current?.click()}><Icon name="upload" size={17} />Import session</button>
      </div>
    </div>}
  </Modal>
}
