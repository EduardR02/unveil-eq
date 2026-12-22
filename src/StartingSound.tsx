import { useId, useLayoutEffect, useRef, useState } from 'react'
import { diamondSource, hasDiamond } from './diamond'
import { ModelPicker, useModelName } from './ModelPicker'
import { readEQFile } from './musicProfile'
import type { Session, Update } from './session'
import { hasWork } from './sessions'
import { diamondPreset, importedPreset, modelPreset, replaceStartingEQ, restorablePreset, startingLabel, type StartingPreset } from './startingEQ'
import { countAction } from './traffic'
import { Icon } from './ui'
import './startingSound.css'

type Props = {
  session: Session
  update: Update
  dialog: {
    changeDevice: (name: string) => boolean
    switchStartingEQ: (preset: StartingPreset) => boolean
    close: () => void
  }
}

const diamondHint = {
  checking: 'Checking for measurements…',
  ready: 'Uses a measurement of your model to adjust bass, mids and lower treble before you sweep. The adjustment fades out from 4 to 10 kHz.',
  unavailable: 'No compatible measurement for this model.',
  loading: 'Loading the measurement from GitHub…',
  failed: 'Couldn’t load the measurement. Your EQ hasn’t changed. Select PEQdB Diamond to try again.',
}

export async function readClipboardEQ(readText: () => Promise<string>): Promise<
  { text: string } | { manual: true; notice?: { role: 'status'; text: string } }
> {
  let text: string
  try {
    text = await readText()
  } catch {
    return { manual: true }
  }
  if (!text.trim()) return { manual: true, notice: { role: 'status', text: 'Clipboard is empty. Paste your EQ below.' } }
  return { text }
}

function ImportEQ({ session, model, busy, apply }: {
  session: Session; model: string; busy: boolean; apply: (preset: StartingPreset) => void
}) {
  const request = useRef(0)
  const file = useRef<HTMLInputElement>(null)
  const paste = useRef<HTMLTextAreaElement>(null)
  const [help, setHelp] = useState(false)
  const [manual, setManual] = useState(false)
  const [notice, setNotice] = useState<{ role: 'status' | 'alert'; text: string }>()
  const formats = useId()
  const helpId = useId()

  useLayoutEffect(() => {
    setManual(false)
    setHelp(false)
    setNotice(undefined)
    // A model change, another starting EQ or closing the dialog cancels the read.
    return () => { ++request.current }
  }, [session, busy])

  function load(text: string) {
    let preset: StartingPreset
    try {
      preset = importedPreset(text, model)
    } catch (e) {
      setNotice({ role: 'alert', text: e instanceof Error ? e.message : 'Couldn’t read this EQ.' })
      return
    }
    apply(preset)
  }

  async function open(source?: File) {
    const id = ++request.current
    setNotice({ role: 'status', text: 'Reading EQ…' })
    if (source) {
      let text: string
      try {
        text = await readEQFile(source)
      } catch (e) {
        if (id === request.current) setNotice({ role: 'alert', text: e instanceof Error ? e.message : 'Couldn’t open this file.' })
        return
      }
      if (id === request.current) load(text)
      return
    }
    const result = await readClipboardEQ(() => navigator.clipboard.readText())
    if (id !== request.current) return
    if ('text' in result) load(result.text)
    else {
      setNotice(result.notice)
      setManual(true)
    }
  }

  return <section className="preset-import" aria-label="Import EQ">
    <div className="preset-import-title">
      <h3>Use your own EQ <small>(not recommended)</small></h3>
      <button type="button" className="icon ghost" aria-label="Why isn’t importing an EQ recommended?" aria-expanded={help} aria-controls={helpId} onClick={() => setHelp(open => !open)}>
        <Icon name="guide" size={19} />
      </button>
    </div>
    {help && <div id={helpId} className="preset-import-help">
      <p>It’s easier to tell which tuning you prefer if you start with your headphones as they are. Then use <strong>Compare → Add EQ</strong> to listen to your old EQ alongside the new one.</p>
      <p>If you’d rather fine-tune your existing EQ, import it here. Turn it off in any other app or device so you don’t hear it twice.</p>
    </div>}
    {manual ? <form onSubmit={event => { event.preventDefault(); load(paste.current!.value) }}>
      <textarea ref={paste} rows={4} autoFocus required spellCheck={false} aria-label="Paste your EQ" aria-describedby={formats} placeholder="Paste your EQ here" />
      <div className="preset-import-actions">
        <button type="button" onClick={() => { setManual(false); setNotice(undefined) }}>Cancel</button>
        <button type="submit" className="primary">Use EQ</button>
      </div>
    </form> : <div className="preset-import-actions">
      <input ref={file} type="file" hidden accept=".txt,.cfg,.csv" onChange={event => {
        const source = event.target.files?.[0]
        event.target.value = ''
        if (source) void open(source)
      }} />
      <button disabled={busy} aria-describedby={formats} onClick={() => {
        ++request.current
        setNotice(undefined)
        file.current?.click()
      }}><Icon name="upload" size={17} />From file</button>
      <button disabled={busy} aria-describedby={formats} onClick={() => open()}><Icon name="clipboard" size={17} />From clipboard</button>
    </div>}
    <small id={formats}>Equalizer APO (.txt or .cfg), GraphicEQ or correction CSV</small>
    {notice && <small role={notice.role}>{notice.text}</small>}
  </section>
}

export function StartingSound({ session, update, dialog }: Props) {
  const { base, startingTarget } = session
  const model = useModelName(session)
  const active = !!base.length
  const diamond = active && startingTarget === 'Diamond'
  const imported = startingTarget === 'Imported'
  const restore = restorablePreset(session, model)
  const savedDiamond = model && restore?.startingTarget === 'Diamond' ? restore : undefined
  const [search, setSearch] = useState(false)
  const [status, setStatus] = useState<keyof typeof diamondHint>('checking')
  const request = useRef(0)
  const group = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const choosing = search || (!model && !active)
  const wasChoosing = useRef(choosing)
  useLayoutEffect(() => {
    if (wasChoosing.current && !choosing) heading.current?.focus()
    wasChoosing.current = choosing
  }, [choosing])

  useLayoutEffect(() => {
    if (!model || diamond || savedDiamond) { setStatus('ready'); return }
    const id = ++request.current
    setStatus('checking')
    hasDiamond(model).then(available => {
      if (id === request.current) setStatus(available ? 'ready' : 'unavailable')
    }, () => {
      if (id === request.current) {
        countAction('err_measurement_fetch')
        setStatus('failed')
      }
    })
    // A different model, stage or external preset change supersedes pending work.
    return () => { ++request.current }
  }, [model, diamond, savedDiamond, base, session.resume])

  function apply(preset: StartingPreset) {
    if (dialog.switchStartingEQ(preset)) return
    const current = active && model && !startingTarget ? 'AutoEq' : startingTarget
    update(replaceStartingEQ(session, preset, current))
  }

  function choose(name: string) {
    if (!model && imported) update({ name })
    else if (!model) apply(modelPreset(name))
    else if (model !== name && !dialog.changeDevice(name)) return
    setSearch(false)
  }

  async function enableDiamond() {
    if (!model) return
    if (savedDiamond) { apply(savedDiamond); return }
    const id = ++request.current
    setStatus('loading')
    try {
      const preset = await diamondPreset(model)
      if (id !== request.current) return
      if (preset) apply(preset)
      else setStatus('unavailable')
    } catch {
      if (id === request.current) {
        countAction('err_measurement_fetch')
        setStatus('failed')
      }
    }
  }

  const busy = status === 'loading'
  const hint = savedDiamond ? 'Restore your saved EQ without downloading the measurement again.' : diamondHint[status]
  return <div className="starting-sound">
    {choosing ? <>
      <ModelPicker selected={model || ''} choose={choose} imported={imported} />
      {search && !model && <button onClick={() => setSearch(false)}>Back</button>}
    </> : <>
      <div className="preset-model">
        <h3 ref={heading} tabIndex={-1}>{session.name || (imported ? 'No model selected' : 'Starting sound')}</h3>
        {(model || imported) && <button className="ghost" disabled={busy} onClick={() => setSearch(true)}>{model ? 'Change model' : 'Choose model'}</button>}
      </div>
      {model === null ? <small role="status">Checking your saved model…</small> : <>
        <div className="preset-options" role="radiogroup" aria-label="Starting sound">
          <label>
            <input type="radio" name={group} checked={!active} disabled={busy} onChange={() => apply(modelPreset(model))} />
            No starting EQ
          </label>
          {active && !diamond && <label>
            <input type="radio" name={group} checked readOnly disabled={busy} />
            {imported ? <span>Imported EQ<small>{session.stereo
              ? 'Left and right differences are locked. New adjustments apply to both ears.'
              : 'New adjustments build on your EQ.'} Turn it off elsewhere so it doesn’t play twice.</small></span>
              : model ? 'Saved AutoEq' : 'Saved EQ'}
          </label>}
          {model && <label>
            <input type="radio" name={group} checked={diamond} disabled={status !== 'ready' && status !== 'failed'} onChange={enableDiamond} />
            <span>PEQdB Diamond<small role="status">{diamond ? diamondHint.ready : hint}</small></span>
          </label>}
        </div>
        {model && <details className="preset-about">
          <summary>What is PEQdB Diamond?</summary>
          <p><a href={diamondSource} target="_blank" rel="noreferrer">PEQdB Diamond</a> is a target curve based on listening tests. Choosing a headphone model alone doesn’t change the sound. If you select this target, we download a <a href="https://github.com/jaakkopasanen/AutoEq/tree/7ae0f56d53074872b028649617a22bbb4232feb7/measurements" target="_blank" rel="noreferrer">measurement of your model</a> from AutoEq and use it to calculate a starting EQ.</p>
          <p>In the upper treble, even a small change in fit can move a peak or dip. We smooth the correction and gradually reduce it above 4 kHz. From 10 kHz up, the starting EQ leaves the sound unchanged.</p>
          <p>You’ll hear that starting EQ during the sweep and can adjust the overall balance with music afterwards. We use AutoEq’s measurements, not its presets. <a href="./autoeq-license.txt" target="_blank" rel="noreferrer">AutoEq license</a></p>
        </details>}
      </>}
    </>}
    {!search && model !== null && <ImportEQ session={session} model={model} busy={busy} apply={apply} />}
    {!search && hasWork(session) && <small>Changing the starting EQ opens a new session. Your current tuning stays in Sessions.</small>}
    {restore && !savedDiamond && !search && <button className="ghost" disabled={busy} onClick={() => apply(restore)}>
      Restore {startingLabel(restore)}{!model && restore.name && ` (${restore.name})`}
    </button>}
    {!search && <button className={choosing ? '' : 'primary'} disabled={busy} onClick={dialog.close}>
      {choosing ? 'Continue without a model' : 'Done'}
    </button>}
  </div>
}
