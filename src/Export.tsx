import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { hz, N, type Curve, type Filter } from './grid'
import { ResponsePlot } from './EQPlot'
import { combinedGain, combinedLabel, exportModes, filterLimit, maxCustomFilters, presetFor, scopes, validFilterLimit } from './peq'
import type { Compiled, ExportFit, Layer, Scope } from './peq'
import { db, exportRates, number, saveFile, type Session, type Stage } from './session'
import { useResearch } from './Research'
import { exportSummary } from './tuningResearch'
import { countAction } from './traffic'
import type { Action } from './activity'
import { Icon, UpperLimit, validUpperLimit } from './ui'
import { CompareEQ, type LoadEQ } from './CompareEQ'
import { Publish } from './Publish'
import { channels } from './musicProfile'
import './export.css'

type Props = {
  session: Session; saved: boolean
  title: string; correction: Curve; preference: Curve; manual: Layer; compiled: Compiled | null; failed: boolean
  blocked: boolean; configure: (fit: Session['fit']) => void
  go: (stage: Stage) => void; onImport: LoadEQ | null
  scope: Scope; setScope: (scope: Scope) => void
  upperHz?: number; setUpperHz: (upperHz?: number) => void
  onSessionId?: (id: string) => void
  openEQ?: (id: string) => void // Only where EQs can be published.
  setModel: (name: string) => void // Names the headphones without changing the tuning.
}
type Trace = { label: string; tone: 'fit' | 'target' | 'fit-right' | 'target-right' | 'correction' | 'preference' | 'manual' | 'error'; curve: Curve }

const modes = Object.keys(exportModes) as (keyof typeof exportModes)[]
const exportModeAction: Record<ExportFit['mode'], Action> = {
  balanced: 'export_balanced',
  compact: 'export_compact',
  superCompact: 'export_super_compact',
  precision: 'export_precision',
  custom: 'export_custom',
  editable: 'export_editable',
  split: 'export_split',
}

function CompareFile({ onImport }: { onImport: LoadEQ }) {
  return <details>
    <summary>Compare an EQ file with your tuning<Icon name="chevron" /></summary>
    <CompareEQ onImport={onImport} />
  </details>
}

const types = { PK: 'Peak', LSC: 'Low shelf', HSC: 'High shelf' }
function FilterRows({ filters, label, offset, combined }: { filters: Filter[]; label: string; offset: number; combined?: boolean }) {
  if (!filters.length) return null
  return <tbody>
    <tr><th colSpan={5} scope="rowgroup"><span className={combined ? 'eq-fit' : `eq-${label.toLowerCase()}`}>{label}</span></th></tr>
    {filters.map((filter, i) => <tr key={i}>
      <td>{offset + i + 1}</td>
      <td><span>{types[filter.type]}</span><abbr title={types[filter.type]}>{filter.type}</abbr></td>
      <td>{filter.freq}</td><td>{filter.gain > 0 ? '+' : ''}{filter.gain}</td><td>{filter.q}</td>
    </tr>)}
  </tbody>
}

function LimitForm({ upperHz, setUpperHz, hasManual, imported }: Pick<Props, 'upperHz' | 'setUpperHz'> & { hasManual: boolean; imported: boolean }) {
  const [draft, setDraft] = useState(upperHz)
  const canApply = draft !== upperHz && validUpperLimit(draft)
  return <form onSubmit={event => {
    event.preventDefault()
    if (canApply) setUpperHz(draft)
  }}>
    <UpperLimit value={draft} change={setDraft} manual={hasManual} imported={imported}>
      {draft !== upperHz && <button type="submit" disabled={!canApply}>Apply limit</button>}
    </UpperLimit>
  </form>
}

export function Export({ session, saved, title, correction, preference, manual, compiled, failed, blocked, configure, go, onImport, scope, setScope, upperHz, setUpperHz, onSessionId, openEQ, setModel }: Props) {
  const imported = session.startingTarget === 'Imported'
  const canSplit = imported && scope === 'both'
  const stereo = imported && (scope === 'both' || scope === 'correction') ? session.stereo : undefined
  const { rate } = session.fit
  const mode = session.fit.mode === 'split' && !canSplit ? 'precision' : session.fit.mode
  const graphic = mode === 'split' || !!stereo
  const { label } = exportModes[mode]
  const limit = filterLimit(session.fit)
  const [draft, setDraft] = useState<number>()
  const hint = useId()
  const pending = draft !== undefined && draft !== limit
  const invalid = pending && !validFilterLimit(draft)
  function changeMode(mode: ExportFit['mode']) {
    setDraft(undefined)
    const next = { ...session.fit, mode }
    if (mode === 'custom') next.customLimit ??= validFilterLimit(limit) ? limit : exportModes.balanced.limit
    configure(next)
  }
  function commitLimit() {
    if (!validFilterLimit(draft)) return
    if (pending) configure({ ...session.fit, customLimit: draft })
    setDraft(undefined)
  }
  const [publishing, setPublishing] = useState(false)
  const [showLayers, setShowLayers] = useState(false)
  const actions = useRef<HTMLDivElement>(null)
  const guide = useRef<HTMLDetailsElement>(null)
  const filters = useRef<HTMLDetailsElement>(null)
  const [errorView, setErrorView] = useState(false)
  const [raw, setRaw] = useState(false)
  const [clipboard, setClipboard] = useState<{ text: string; copied: boolean } | null>(null)
  const output = useRef<HTMLTextAreaElement>(null)
  const hasCorrection = correction.some(Boolean) || (imported && (!!session.stereo || session.base.some(Boolean)))
  const hasPreference = preference.some(Boolean)
  const hasManual = !!manual.gain
  const hasTuning = hasCorrection || hasPreference
  const flat = !hasTuning && !hasManual
  const research = useResearch(session, correction, preference, scope === 'both' && hasTuning, onSessionId)
  const manualOnly = scope === 'manual' || (scope === 'both' && hasManual && !hasTuning)
  const multipleLayers = (hasCorrection && hasPreference) || (hasTuning && hasManual)
  const canShowLayers = scope === 'both' && multipleLayers
  const canSeparate = scope === 'both' && hasCorrection && hasPreference
  const showMode = !manualOnly || canSplit || mode === 'custom' || blocked
  const modeSummary = mode === 'custom' ? `Custom (${limit} max)` : label
  const layerHint = mode === 'split' ? 'One file with two sections: your starting EQ and the adjustments you added.'
    : manualOnly ? 'Manual filters keep their exact settings.'
    : scope === 'correction' ? 'Correction includes your starting EQ and sweep adjustments.'
    : scope === 'preference' ? session.reviews?.some(review => !review.local)
      ? 'Preference includes Balance, range adjustments and rebalancing from earlier reviews.'
      : 'Preference includes Balance and range adjustments.'
    : canSeparate ? mode === 'editable' ? 'Edit correction and preference independently in the same EQ file.'
      : 'Correction and preference are fitted together.'
    : ''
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
    // The fixed L/R difference is identical in the target and file.
    if (errors) return [{ label: `File − ${label.toLowerCase()}${stereo ? ' (both ears)' : ''}`, tone: 'error', curve: errors.curve }]
    const lines: Trace[] = []
    function plot(curve: Curve, label: string, tone: 'fit' | 'target') {
      if (!stereo) {
        lines.push({ label, tone, curve })
        return
      }
      const pair = channels(curve, stereo)
      lines.push({ label: `${label} L`, tone, curve: pair.curve }, { label: `${label} R`, tone: `${tone}-right`, curve: pair.right! })
    }
    if (preset) plot(preset.gain, 'File', 'fit')
    plot(target, label, 'target')
    if (canShowLayers && showLayers) {
      if (hasCorrection) lines.push({ label: stereo ? 'Correction (avg.)' : 'Correction', tone: 'correction', curve: correction })
      if (hasPreference) lines.push({ label: 'Preference', tone: 'preference', curve: preference })
      if (manual.gain) lines.push({ label: 'Manual', tone: 'manual', curve: manual.gain })
    }
    return lines
  }, [errors, manualOnly, canShowLayers, showLayers, hasCorrection, hasPreference, correction, preference, manual.gain, preset, scope, target, stereo])

  const fitted = preset ? preset.combined.length + preset.correction.length + preset.preference.length : 0
  const count = fitted + (preset?.manual.length ?? 0)
  const text = preset?.text ?? ''
  // The file takes a moment. Everything that comes with it has its place from the first frame.
  const preparing = !flat && !text && !failed && !blocked && !compiled
  const blockedActive = !flat && !text && !failed && blocked && limit !== undefined
  const reportedBlocked = useRef(false)
  useEffect(() => {
    if (blockedActive && !reportedBlocked.current) {
      reportedBlocked.current = true
      countAction('err_export_blocked')
    } else if (!blockedActive) {
      reportedBlocked.current = false
    }
  }, [blockedActive])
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
  function showGuide() {
    if (!guide.current || !actions.current) return
    guide.current.open = true
    // Scroll toward the guide, but stop while Copied is still visible below the sticky header.
    const topBar = document.querySelector('.topBar')
    const header = topBar && getComputedStyle(topBar).position === 'sticky'
      ? Math.max(0, topBar.getBoundingClientRect().bottom) : 0
    const top = Math.min(guide.current.getBoundingClientRect().bottom + 16 - innerHeight,
      actions.current.getBoundingClientRect().top - header - 8)
    if (top > 0) scrollBy({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }
  function exported(method: 'copy' | 'download') {
    showGuide()
    countAction(`${scope === 'both' ? 'full' : 'layer'}_${method}`)
    if (!manualOnly) countAction(exportModeAction[mode])
    research?.onExport(exportSummary(session, scope))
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

  const legend: Omit<Trace, 'curve'>[] = preparing && !manualOnly
    ? [...stereo ? [{ label: 'File L', tone: 'fit' as const }, { label: 'File R', tone: 'fit-right' as const }] : [{ label: 'File', tone: 'fit' as const }], ...traces] : traces
  return <div className="ex" data-preparing={preparing || undefined}>
    <div className="stage-head ex-head">
      <div>
        <h1>{flat ? 'No changes to export' : scope === 'both' ? 'Export EQ' : `Export ${scopes[scope].toLowerCase()}`}</h1>
        {(!flat || upperHz !== undefined) && <p>{flat ? 'Try turning off the upper EQ limit or adjust your tuning.'
          : stereo ? 'Equalizer APO · Your original left/right balance is preserved.'
          : graphic ? 'Equalizer APO · Your starting EQ is included as GraphicEQ.'
          : 'Equalizer APO format for Peace, EasyEffects, Poweramp EQ and more'}</p>}
      </div>
      <div className="ex-actions" ref={actions}>
        {flat ? <>
          <button className="primary" data-step="Sweep" onClick={() => go('Sweep')}><Icon name="wave" />Start Sweep</button>
          <button data-step="Balance" onClick={() => go('Balance')}><Icon name="music" />Try Balance</button>
        </> : <>
          <button className="ghost" aria-label="Back to Compare" onClick={() => go('Compare')}><Icon name="back" /><span>Compare</span></button>
          <button disabled={!text || pending} onClick={copy} aria-live="polite"><Icon name={copied ? 'check' : 'copy'} />{copied ? 'Copied' : 'Copy text'}</button>
          {openEQ && <button className="ex-publish" aria-haspopup="dialog" onClick={() => setPublishing(true)}><Icon name="upload" />Publish</button>}
          <button className="primary" disabled={!text || pending} onClick={download}><Icon name="download" />Download .txt</button>
        </>}
      </div>
      {!flat && saved && <p className="ex-return">
        <Icon name="check" size={16} />
        <span><strong>Saved in this browser.</strong> New EQs take some getting used to, so come back if something still sounds off.</span>
      </p>}
      {!flat && <aside className="ex-support" aria-label={research?.feedback ? 'Support and feedback' : 'Support Unveil EQ'}>
        <p><strong>If your headphones sound better now, I’d&nbsp;appreciate your support.</strong></p>
        <div className="ex-support-actions">
          {research?.feedback}
          <a className="button" href="https://ko-fi.com/eduardsstudio" target="_blank" rel="noopener noreferrer">
            Support on Ko-fi <Icon name="next" size={16} />
          </a>
        </div>
      </aside>}
    </div>
    {preparing && <span className="sr-only" role="status">Preparing EQ…</span>}
    {!flat && !text && !failed && !preparing && <div className="ex-status row wrap" role="status">
      {blocked && limit !== undefined ? <>
        <span role="alert">{manual.filters.length > limit
          ? `${manual.filters.length} manual filters exceed the limit of ${limit}. Raise the limit or disable some in Fine tune.`
          : manual.filters.length === limit
          ? `Manual filters use ${limit === 1 ? 'the only slot' : `all ${limit} slots`}. Raise the limit or disable at least one in Fine tune.`
          : `This preset exceeds the ${limit}-filter limit.`}</span>
        <button onClick={() => changeMode('precision')}>Use Precision</button>
      </> : compiled && <>
        <p>The changes are too small for these settings.</p>
        {scope !== 'both' ? <button onClick={() => setScope('both')}>Use full preset</button>
          : mode !== 'precision' ? <button onClick={() => changeMode('precision')}>Try Precision</button>
          : <button data-step="Balance" onClick={() => go('Balance')}>Tune with Balance</button>}
      </>}
    </div>}

    {!flat && <section className="ex-response" aria-label="Frequency response">
      <div className="ex-toolbar row wrap">
        <div className="ex-key row wrap">
          <div className="ex-legend">{legend.map(t => <span className={`eq-${t.tone}`} key={t.tone}>{t.label}</span>)}</div>
          {errors && <dl className="ex-metrics">
            <div><dt>RMS</dt><dd>{errors.rms.toFixed(2)} dB</dd></div>
            <div><dt>Peak</dt><dd>{errors.peakDb} dB{errors.peakHz !== null && ` at ${number(errors.peakHz)} Hz`}</dd></div>
          </dl>}
        </div>
        {!manualOnly && (preset || preparing || canShowLayers) && <div className="ex-tools row wrap">
          {!errors && canShowLayers && <label className="ex-layers">
            <input type="checkbox" checked={showLayers} onChange={e => setShowLayers(e.target.checked)} />Show layers
          </label>}
          {(preset || preparing) && <div className="seg" role="group" aria-label="Response display">
            <button aria-pressed={!errorView} onClick={() => setErrorView(false)}>Response</button>
            <button aria-pressed={errorView} onClick={() => setErrorView(true)}>Difference</button>
          </div>}
        </div>}
      </div>
      <ResponsePlot traces={traces} precise={!!errors} className="ex-plot" />
    </section>}

    {(!flat || upperHz !== undefined) && <details className="ex-options">
      <summary>
        <span className="ex-options-title"><Icon name="settings" size={17} />{flat ? 'EQ settings' : 'EQ & file settings'}</span>
        <small className="ex-settings-summary">
          {!flat && <span>{scopes[scope]} · {rate / 1000} kHz{showMode && ` · ${modeSummary}`}</span>}
          {invalid && <span role="alert">Check filter count</span>}
          <span>Upper limit: {upperHz === undefined ? 'Off' : `${number(upperHz)} Hz`}</span>
        </small>
        <Icon name="chevron" />
      </summary>
      {!flat && <div className="ex-settings">
        <div className="ex-fields">
          {showMode && <div className="ex-mode">
            <label>Export mode<select value={mode} onChange={e => changeMode(e.target.value as ExportFit['mode'])}>
              {modes.map(key => {
                if (key === 'editable' && !canSeparate && mode !== key) return null
                if (key === 'split' && !canSplit) return null
                const { label, limit } = exportModes[key]
                return <option key={key} value={key}>{label}{limit === undefined ? ''
                  : key === 'precision' ? ' · automatic' : ` · up to ${limit}`}</option>
              })}
            </select></label>
            {mode === 'custom' && <label className="ex-count">Max filters
              <input type="number" inputMode="numeric" min={1} max={maxCustomFilters} step={1} required
                aria-invalid={invalid} aria-describedby={hint} value={Number.isNaN(draft) ? '' : draft ?? limit}
                onFocus={e => e.currentTarget.select()} onChange={e => setDraft(e.currentTarget.valueAsNumber)}
                onBlur={commitLimit} onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                  if (e.key === 'Escape') setDraft(undefined)
                }} />
            </label>}
          </div>}
          {(multipleLayers || scope !== 'both') && <label className="ex-scope">Layers
            <select value={scope} onChange={e => setScope(e.target.value as Scope)}>
              <option value="both">{scopes.both}</option>
              {(hasCorrection || scope === 'correction') && <option value="correction">{scopes.correction}</option>}
              {(hasPreference || scope === 'preference') && <option value="preference">{scopes.preference}</option>}
              {hasManual && <option value="manual">{scopes.manual}</option>}
            </select>
          </label>}
          <label>Sample rate<select value={rate} title="Match the sample rate of your playback device."
            onChange={e => configure({ ...session.fit, rate: +e.target.value })}>
            {exportRates.map(r => <option value={r} key={r}>{r / 1000} kHz</option>)}
          </select></label>
        </div>
        <small id={hint}>{invalid ? <span role="alert">Enter a whole number from 1 to {maxCustomFilters}.</span> : <>
          {layerHint}
          {hasManual && !manualOnly && scope === 'both' && (Number.isFinite(limit)
            ? ' Manual filters count toward the limit.' : ' Manual filters stay separate.')}
        </>}</small>
      </div>}
      <LimitForm key={upperHz} upperHz={upperHz} setUpperHz={setUpperHz} hasManual={hasManual} imported={imported} />
    </details>}

    {(preset || preparing) && <details ref={filters} hidden={pending}>
      <summary onClick={event => { if (!preset) event.preventDefault() }}>Filter details<small>{preset ? <>
        {graphic && `${stereo ? 'Stereo ' : ''}GraphicEQ${count ? ' + ' : ''}`}
        {count > 0 && `${count} ${count === 1 ? 'filter' : 'filters'}`} · Preamp {db(preset.headroom)}
      </> : <span className="ex-late" aria-hidden>Preparing EQ…</span>}</small><Icon name="chevron" /></summary>
      {preset && <div className="ex-output stack">
        {(count > 0 || scope !== 'both') && <div className="row wrap">
          {count > 0 && <div className="seg" role="group" aria-label="Filter format">
            <button aria-pressed={!raw} onClick={() => setRaw(false)}>Table</button>
            <button aria-pressed={raw} onClick={() => setRaw(true)}>APO text</button>
          </div>}
          {graphic && !raw && count > 0
            ? <p>{mode === 'split' ? 'The starting EQ' : 'The left/right difference'} is in the APO text.{scope !== 'both' && ' Use the full preset instead of combining files.'}</p>
            : scope !== 'both' && <p>Use the full preset instead of combining files.</p>}
        </div>}
        {raw || !count ? <>
          {clipboard?.text === text && !copied && <p role="alert">Clipboard unavailable. Copy the selected text manually.</p>}
          <textarea aria-label="Equalizer APO configuration" ref={output} readOnly wrap="off" value={text} onFocus={e => e.currentTarget.select()} />
        </> : <div className="ex-table">
          <table aria-label="Parametric EQ filters">
            <thead><tr><th>#</th><th>Type</th><th>Freq (Hz)</th><th>Gain (dB)</th><th>Q</th></tr></thead>
            <FilterRows filters={preset.combined} label={mode === 'split' ? 'Added adjustments' : combinedLabel} offset={0} combined />
            <FilterRows filters={preset.correction} label="Correction" offset={0} />
            <FilterRows filters={preset.preference} label="Preference" offset={preset.correction.length} />
            <FilterRows filters={preset.manual} label="Manual" offset={fitted} />
          </table>
        </div>}
      </div>}
    </details>}
    {!flat && <details ref={guide} className="ex-guide-steps">
      <summary>Apply the EQ on Windows<Icon name="chevron" /></summary>
      {graphic ? <p className="ex-peace">Use Equalizer APO directly. Other apps may skip the GraphicEQ {stereo ? 'or channel settings' : 'section'}.</p>
        : <p className="ex-peace">Using Peace GUI? Click <strong>Import</strong> and open the downloaded <code>.txt</code> file.</p>}
      <ol>
        <li>Install <a href="https://sourceforge.net/projects/equalizerapo/" target="_blank" rel="noreferrer">Equalizer APO</a>. Select your headphones during setup and restart if prompted.</li>
        <li>Use <strong>Copy text</strong> above or copy the contents of the downloaded file.</li>
        <li>Back up <code>C:\Program Files\EqualizerAPO\config\config.txt</code>. Open the original in Notepad, replace its contents with the copied text and save.</li>
      </ol>
      <p>The file includes a preamp. Turn off other EQs and apply this file only once. Restore your backup to undo.</p>
    </details>}
    {!flat && onImport && <CompareFile onImport={onImport} />}
    {publishing && openEQ && <Publish session={session} setModel={setModel} close={() => setPublishing(false)} openEQ={openEQ} />}
  </div>
}
