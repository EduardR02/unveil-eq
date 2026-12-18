import { useId, useLayoutEffect, useRef, useState } from 'react'
import { diamondSource, hasDiamond } from './diamond'
import { ModelPicker, useModelName } from './ModelPicker'
import type { Session, Update } from './session'
import { hasWork } from './sessions'
import { diamondPreset, modelPreset, replaceStartingEQ, restorablePreset, startingLabel, type StartingPreset } from './startingEQ'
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

export function StartingSound({ session, update, dialog }: Props) {
  const { base, startingTarget } = session
  const model = useModelName(session)
  const active = !!base.length
  const diamond = active && startingTarget === 'Diamond'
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
    }, () => { if (id === request.current) setStatus('failed') })
    // A different model, stage or external preset change supersedes pending work.
    return () => { ++request.current }
  }, [model, diamond, savedDiamond, base, session.resume])

  function apply(preset: StartingPreset) {
    if (dialog.switchStartingEQ(preset)) return
    const current = active && model && !startingTarget ? 'AutoEq' : startingTarget
    update(replaceStartingEQ(session, preset, current))
  }

  function choose(name: string) {
    if (!model) apply(modelPreset(name))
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
      if (id === request.current) setStatus('failed')
    }
  }

  const busy = status === 'loading'
  const hint = savedDiamond ? 'Restore your saved EQ without downloading the measurement again.' : diamondHint[status]
  return <div className="starting-sound">
    {choosing ? <ModelPicker selected={model || ''} choose={choose} /> : <>
      <div className="preset-model">
        <h3 ref={heading} tabIndex={-1}>{session.name || 'Starting sound'}</h3>
        {model && <button className="ghost" disabled={busy} onClick={() => setSearch(true)}>Change model</button>}
      </div>
      {model === null ? <small role="status">Checking your saved model…</small> : <>
        <div className="preset-options" role="radiogroup" aria-label="Starting sound">
          <label>
            <input type="radio" name={group} checked={!active} disabled={busy} onChange={() => apply(modelPreset(model))} />
            No starting EQ
          </label>
          {active && !diamond && <label>
            <input type="radio" name={group} checked readOnly disabled={busy} />
            {model ? 'Saved AutoEq' : 'Saved EQ'}
          </label>}
          {model && <label>
            <input type="radio" name={group} checked={diamond} disabled={status !== 'ready' && status !== 'failed'} onChange={enableDiamond} />
            <span>PEQdB Diamond<small role="status">{diamond ? diamondHint.ready : hint}</small></span>
          </label>}
        </div>
        {hasWork(session) && <small>Changing the starting EQ opens a new session. Your current tuning stays in Sessions.</small>}
        {model && <details className="preset-about">
          <summary>What is PEQdB Diamond?</summary>
          <p><a href={diamondSource} target="_blank" rel="noreferrer">PEQdB Diamond</a> is a target curve based on listening tests. Choosing a headphone model alone doesn’t change the sound. If you select this target, we download a <a href="https://github.com/jaakkopasanen/AutoEq/tree/7ae0f56d53074872b028649617a22bbb4232feb7/measurements" target="_blank" rel="noreferrer">measurement of your model</a> from AutoEq and use it to calculate a starting EQ.</p>
          <p>In the upper treble, even a small change in fit can move a peak or dip. We smooth the correction and gradually reduce it above 4 kHz. From 10 kHz up, the starting EQ leaves the sound unchanged.</p>
          <p>You’ll hear that starting EQ during the sweep and can adjust the overall balance with music afterwards. We use AutoEq’s measurements, not its presets. <a href="./autoeq-license.txt" target="_blank" rel="noreferrer">AutoEq license</a></p>
        </details>}
      </>}
    </>}
    {restore && !savedDiamond && !search && <button className="ghost" disabled={busy} onClick={() => apply(restore)}>
      Restore {startingLabel(restore)}{!model && restore.name && ` (${restore.name})`}
    </button>}
    {!search && <button className={choosing ? '' : 'primary'} disabled={busy} onClick={dialog.close}>
      {choosing ? 'Continue without a model' : 'Done'}
    </button>}
  </div>
}
