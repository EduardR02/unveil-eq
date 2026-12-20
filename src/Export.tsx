import { useEffect, useMemo, useRef, useState } from 'react'
import { hz, N, type Curve, type Filter } from './grid'
import { ResponsePlot } from './EQPlot'
import { combinedGain, combinedLabel, compactLimit, presetFor, scopes, type Compiled, type Layer, type Scope } from './peq'
import { db, number, saveFile, superCompactFit, type Session, type Stage } from './session'
import { useResearch } from './Research'
import { countAction } from './traffic'
import { Icon, UpperLimit, validUpperLimit } from './ui'
import { CompareEQ, type LoadEQ } from './CompareEQ'
import './export.css'

type Props = {
  session: Session; saved: boolean
  title: string; correction: Curve; preference: Curve; manual: Layer; compiled: Compiled | null; failed: boolean
  blocked: boolean; configure: (fit: Session['fit']) => void
  go: (stage: Stage) => void; onImport: LoadEQ | null
  scope: Scope; setScope: (scope: Scope) => void
  upperHz?: number; setUpperHz: (upperHz?: number) => void
}
type Trace = { label: string; tone: 'fit' | 'target' | 'correction' | 'preference' | 'manual' | 'error'; curve: Curve }

const rates = [44100, 48000, 88200, 96000, 192000]
const tolerances = [
  { value: 0.15, label: 'Precision' },
  { value: 0.25, label: 'Balanced' },
  { value: 0.5, label: 'Compact' },
]

function CompareFile({ onImport, flat = false }: { onImport: LoadEQ; flat?: boolean }) {
  return <details>
    <summary>Compare an EQ file with {flat ? 'the original track' : 'your tuning'}<Icon name="chevron" /></summary>
    <CompareEQ onImport={onImport} />
  </details>
}

const types = { PK: 'Peak', LSC: 'Low shelf', HSC: 'High shelf' }
function FilterRows({ filters, label, offset }: { filters: Filter[]; label: string; offset: number }) {
  if (!filters.length) return null
  return <tbody>
    <tr><th colSpan={5} scope="rowgroup"><span className={label === combinedLabel ? 'eq-fit' : `eq-${label.toLowerCase()}`}>{label}</span></th></tr>
    {filters.map((filter, i) => <tr key={i}>
      <td>{offset + i + 1}</td>
      <td><span>{types[filter.type]}</span><abbr title={types[filter.type]}>{filter.type}</abbr></td>
      <td>{filter.freq}</td><td>{filter.gain > 0 ? '+' : ''}{filter.gain}</td><td>{filter.q}</td>
    </tr>)}
  </tbody>
}

function LimitForm({ upperHz, setUpperHz, hasManual }: Pick<Props, 'upperHz' | 'setUpperHz'> & { hasManual: boolean }) {
  const [draft, setDraft] = useState(upperHz)
  const canApply = draft !== upperHz && validUpperLimit(draft)
  return <form onSubmit={event => {
    event.preventDefault()
    if (canApply) setUpperHz(draft)
  }}>
    <UpperLimit value={draft} change={setDraft} manual={hasManual}>
      <button type="submit" disabled={!canApply}>Apply limit</button>
    </UpperLimit>
  </form>
}

export function Export({ session, saved, title, correction, preference, manual, compiled, failed, blocked, configure, go, onImport, scope, setScope, upperHz, setUpperHz }: Props) {
  const { rate, tolerance, superCompact } = session.fit
  const [showLayers, setShowLayers] = useState(false)
  const guide = useRef<HTMLDetailsElement>(null)
  const filters = useRef<HTMLDetailsElement>(null)
  const [errorView, setErrorView] = useState(false)
  const [raw, setRaw] = useState(false)
  const [clipboard, setClipboard] = useState<{ text: string; copied: boolean } | null>(null)
  const output = useRef<HTMLTextAreaElement>(null)
  const hasCorrection = correction.some(Boolean), hasPreference = preference.some(Boolean)
  const hasManual = !!manual.gain
  const hasTuning = hasCorrection || hasPreference
  const flat = !hasTuning && !hasManual
  const research = useResearch(session, correction, preference, scope === 'both' && hasTuning)
  const manualOnly = scope === 'manual' || (scope === 'both' && hasManual && !hasTuning)
  const canShowLayers = scope === 'both' && ((hasCorrection && hasPreference) || (hasTuning && hasManual))
  const quality = superCompact ? 'Super Compact' : tolerances.find(t => t.value === tolerance)?.label
  const target = useMemo(() => {
    if (scope === 'correction') return correction
    if (scope === 'preference') return preference
    if (scope === 'manual') return manual.gain
    return combinedGain(hasCorrection ? correction : null, hasPreference ? preference : null, manual.gain) ?? correction
  }, [scope, correction, preference, manual.gain, hasCorrection, hasPreference])

  const preset = useMemo(() => compiled && presetFor(compiled, scope), [compiled, scope])
  const errors = useMemo(() => {
    if (!errorView || manualOnly || !preset || !target) return null
    let sum = 0, peak = 0, peakIndex = 0
    const curve = preset.gain.map((gain, i) => {
      const delta = gain - target[i]
      sum += delta * delta
      const magnitude = Math.abs(delta)
      if (magnitude > peak) {
        peak = magnitude
        peakIndex = i
      }
      return delta
    })
    const peakDb = peak.toFixed(2)
    return { curve, peakDb, peakHz: peakDb === '0.00' ? null : hz(peakIndex), rms: Math.sqrt(sum / N) }
  }, [errorView, manualOnly, preset, target])
  const traces = useMemo<Trace[]>(() => {
    if (!target) return []
    if (manualOnly) return [{ label: 'Manual', tone: 'manual', curve: target }]
    const label = scope === 'both' ? 'Tuning' : scope === 'correction' ? 'Correction' : 'Preference'
    if (errors) return [{ label: `File − ${label.toLowerCase()}`, tone: 'error', curve: errors.curve }]
    const lines: Trace[] = []
    if (preset) lines.push({ label: 'File', tone: 'fit', curve: preset.gain })
    lines.push({ label, tone: 'target', curve: target })
    if (canShowLayers && showLayers) {
      if (hasCorrection) lines.push({ label: 'Correction', tone: 'correction', curve: correction })
      if (hasPreference) lines.push({ label: 'Preference', tone: 'preference', curve: preference })
      if (manual.gain) lines.push({ label: 'Manual', tone: 'manual', curve: manual.gain })
    }
    return lines
  }, [errors, manualOnly, canShowLayers, showLayers, hasCorrection, hasPreference, correction, preference, manual.gain, preset, scope, target])

  const fitted = preset ? preset.combined.length + preset.correction.length + preset.preference.length : 0
  const count = fitted + (preset?.manual.length ?? 0)
  const text = preset?.text ?? ''
  const copied = clipboard?.text === text && clipboard.copied
  useEffect(() => {
    if (!clipboard) return
    if (clipboard.copied) {
      const timer = setTimeout(() => setClipboard(null), 2000)
      return () => clearTimeout(timer)
    }
    if (clipboard.text === text && filters.current) {
      filters.current.open = true
      output.current?.focus()
      output.current?.select()
    }
  }, [clipboard, text])
  function exported(method: 'copy' | 'download') {
    if (guide.current) guide.current.open = true
    countAction(`${scope === 'both' ? 'full' : 'layer'}_${method}`)
    research?.onExport()
  }
  function download() {
    const safeTitle = title.replace(/[^\p{L}\p{N} -]/gu, '_').trim() || 'Unveil EQ'
    saveFile(`${safeTitle}-${scope === 'both' ? 'full' : scope}-${rate}.txt`, text)
    exported('download')
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      setRaw(true)
      setClipboard({ text, copied: false })
      return
    }
    setClipboard({ text, copied: true })
    exported('copy')
  }

  return <div className="ex">
    <div className="stage-head ex-head">
      <div>
        <h1>{flat ? 'No changes to export' : scope === 'both' ? 'Export EQ' : `Export ${scopes[scope].toLowerCase()}`}</h1>
        <p>{!flat ? 'Equalizer APO format for Peace, EasyEffects, Poweramp EQ and more' : upperHz !== undefined
          ? 'Try turning off the upper EQ limit or adjust your tuning.'
          : 'Use Sweep to even out loud notes or Balance to adjust the music by ear.'}</p>
      </div>
      <div className="ex-actions">
        {flat ? <>
          <button className="primary" data-step="Sweep" onClick={() => go('Sweep')}><Icon name="wave" />Start Sweep</button>
          <button data-step="Balance" onClick={() => go('Balance')}><Icon name="music" />Try Balance</button>
        </> : <>
          <button className="ghost" aria-label="Back to Compare" onClick={() => go('Compare')}><Icon name="back" /><span>Compare</span></button>
          <button disabled={!text} onClick={copy} aria-live="polite"><Icon name={copied ? 'check' : 'copy'} />{copied ? 'Copied' : 'Copy text'}</button>
          <button className="primary" disabled={!text} onClick={download}><Icon name="download" />Download .txt</button>
        </>}
      </div>
      {!flat && saved && <p className="ex-return">
        <Icon name="check" size={16} />
        <span><strong>Session saved in this browser.</strong> Listen for a few days and come back anytime to fine-tune your EQ.</span>
      </p>}
      <aside className="ex-support" aria-label="Support Unveil EQ">
        <p><strong>We spend hundreds or even thousands chasing better sound.</strong>
          If you’re enjoying your headphones more, I’d appreciate your support.</p>
        <a className="button" href="https://ko-fi.com/eduardsstudio" target="_blank" rel="noopener noreferrer">
          Support on Ko-fi <Icon name="next" size={16} />
        </a>
      </aside>
      {research && <div className="ex-sharing">{research.control}</div>}
    </div>
    {!flat && !text && !failed && <div className="ex-status row wrap" role="status">
      {blocked ? <>
        <span role="alert">{manual.filters.length > compactLimit
          ? `${manual.filters.length} active manual filters exceed the Super Compact limit of ${compactLimit}. Disable some in Fine tune or switch modes.`
          : manual.filters.length === compactLimit
          ? `Manual filters use all ${compactLimit} slots. Disable at least one in Fine tune to make room for your tuning, or switch modes.`
          : `The fit exceeds the ${compactLimit}-filter limit. Reload the page or switch modes.`}</span>
        <button onClick={() => configure({ rate, tolerance: 0.25 })}>Use Balanced</button>
      </> : !compiled ? 'Preparing EQ…' : <>
        <p>The changes are too small for these settings.</p>
        {scope !== 'both' ? <button onClick={() => setScope('both')}>Use full preset</button>
          : tolerance > 0.15 || superCompact ? <button onClick={() => configure({ rate, tolerance: 0.15 })}>Try Precision</button>
          : <button data-step="Balance" onClick={() => go('Balance')}>Tune with Balance</button>}
      </>}
    </div>}

    <section className="ex-response" aria-label="Frequency response">
      <div className="ex-toolbar row wrap">
        <div className="ex-key row wrap">
          <div className="ex-legend">{traces.map(t => <span className={`eq-${t.tone}`} key={t.tone}>{t.label}</span>)}</div>
          {errors && <dl className="ex-metrics">
            <div><dt>RMS</dt><dd>{errors.rms.toFixed(2)} dB</dd></div>
            <div><dt>Peak</dt><dd>{errors.peakDb} dB{errors.peakHz !== null && ` at ${number(errors.peakHz)} Hz`}</dd></div>
          </dl>}
        </div>
        {!manualOnly && (preset || canShowLayers) && <div className="ex-tools row wrap">
          {!errors && canShowLayers && <label className="ex-layers">
            <input type="checkbox" checked={showLayers} onChange={e => setShowLayers(e.target.checked)} />Show layers
          </label>}
          {preset && <div className="seg" role="group" aria-label="Response display">
            <button aria-pressed={!errorView} onClick={() => setErrorView(false)}>Response</button>
            <button aria-pressed={errorView} onClick={() => setErrorView(true)}>Difference</button>
          </div>}
        </div>}
      </div>
      <ResponsePlot traces={traces} precise={!!errors} className="ex-plot" />
    </section>

    <details className="ex-options">
      <summary>
        <span className="ex-options-title"><Icon name="settings" size={17} />{flat ? 'EQ settings' : 'EQ & file settings'}</span>
        <small className="ex-settings-summary">
          {!flat && <span>{scopes[scope]} · {rate / 1000} kHz{(!manualOnly || superCompact) && ` · ${quality}`}</span>}
          <span>Upper limit: {upperHz === undefined ? 'Off' : `${number(upperHz)} Hz`}</span>
        </small>
        <Icon name="chevron" />
      </summary>
      {!flat && <div className="ex-settings">
        <label>Layers<select value={scope} onChange={e => setScope(e.target.value as Scope)}>
          <option value="both">{scopes.both}</option>
          <option value="correction" disabled={!hasCorrection}>{scopes.correction}</option>
          <option value="preference" disabled={!hasPreference}>{scopes.preference}</option>
          {hasManual && <option value="manual">{scopes.manual}</option>}
        </select><small>{session.reviews?.some(review => !review.local)
          ? 'Correction includes your starting EQ and reviewed sweep. Preference includes Balance, range adjustments and rebalancing from earlier reviews.'
          : 'Correction includes your starting EQ and any changes to sweep marks. Preference includes Balance and range adjustments.'}
          {hasManual && ' Manual filters stay separate.'}</small></label>
        <label>Sample rate<select value={rate} onChange={e => configure({ ...session.fit, rate: +e.target.value })}>
          {rates.map(r => <option value={r} key={r}>{r / 1000} kHz</option>)}
        </select><small>Match the sample rate in Windows Sound settings.</small></label>
        <label>Fit tolerance<select value={superCompact ? 'superCompact' : tolerance}
          onChange={e => configure(e.target.value === 'superCompact' ? { rate, ...superCompactFit } : { rate, tolerance: +e.target.value })}>
          {tolerances.map(t => <option key={t.value} value={t.value}>{t.label} · {t.value.toFixed(2)} dB</option>)}
          <option value="superCompact">Super Compact · {compactLimit} filters max</option>
        </select><small>{manualOnly ? 'Manual filters keep their exact values. Super Compact allows up to 10.'
          : superCompact ? scope === 'both'
            ? 'Correction and preference are fitted together. Each active manual filter keeps its exact settings and uses one of the 10 slots.'
            : 'This layer gets up to 10 filters. Check Difference to see how closely the file matches.'
          : 'Precision can use more filters to follow narrow peaks and dips. Compact favors fewer filters.'}</small></label>
      </div>}
      <LimitForm key={upperHz} upperHz={upperHz} setUpperHz={setUpperHz} hasManual={hasManual} />
    </details>

    {preset && <details ref={filters}>
      <summary>Filter details<small>{count} {count === 1 ? 'filter' : 'filters'} · Preamp {db(preset.headroom)}</small><Icon name="chevron" /></summary>
      <div className="ex-output stack">
        <div className="row wrap">
          <div className="seg" role="group" aria-label="Filter format">
            <button aria-pressed={!raw} onClick={() => setRaw(false)}>Table</button>
            <button aria-pressed={raw} onClick={() => setRaw(true)}>APO text</button>
          </div>
          <p>{scope !== 'both' ? 'Use the full preset instead of combining files.' : 'The preamp leaves room for boosts.'}</p>
        </div>
        {raw ? <>
          {clipboard?.text === text && !copied && <p role="alert">Clipboard unavailable. Copy the selected text manually.</p>}
          <textarea aria-label="Equalizer APO configuration" ref={output} readOnly wrap="off" value={text} onFocus={e => e.currentTarget.select()} />
        </> : <div className="ex-table">
          <table aria-label="Parametric EQ filters">
            <thead><tr><th>#</th><th>Type</th><th>Freq (Hz)</th><th>Gain (dB)</th><th>Q</th></tr></thead>
            <FilterRows filters={preset.combined} label={combinedLabel} offset={0} />
            <FilterRows filters={preset.correction} label="Correction" offset={0} />
            <FilterRows filters={preset.preference} label="Preference" offset={preset.correction.length} />
            <FilterRows filters={preset.manual} label="Manual" offset={fitted} />
          </table>
        </div>}
      </div>
    </details>}
    {!flat && <details ref={guide} className="ex-guide-steps">
      <summary>Apply the EQ on Windows<Icon name="chevron" /></summary>
      <p className="ex-peace">Using Peace GUI? Click <strong>Import</strong> and open the downloaded <code>.txt</code> file.</p>
      <ol>
        <li>Install <a href="https://sourceforge.net/projects/equalizerapo/" target="_blank" rel="noreferrer">Equalizer APO</a>. Select your headphones during setup and restart if prompted.</li>
        <li>Use <strong>Copy text</strong> above or copy the contents of the downloaded file.</li>
        <li>Back up <code>C:\Program Files\EqualizerAPO\config\config.txt</code>. Open the original in Notepad, replace its contents with the copied text and save.</li>
      </ol>
      <p>The file includes a preamp. Turn off other EQs and apply this file only once. Restore your backup to undo.</p>
    </details>}
    {onImport && <CompareFile onImport={onImport} flat={flat} />}
  </div>
}
