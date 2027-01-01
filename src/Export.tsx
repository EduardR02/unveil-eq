import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { hz, N, type Curve, type Filter } from './grid'
import { SoundGraph, type SoundTrace } from './SoundGraph'
import { combinedGain, combinedLabel, exportModes, filterLimit, maxCustomFilters, presetFor, scopes, validFilterLimit } from './peq'
import type { Compiled, ExportFit, Layer, Scope } from './peq'
import { db, exportRates, idCurve, number, saveFile, type Session, type Stage } from './session'
import { useResearch } from './Research'
import { exportSummary } from './tuningResearch'
import { countAction } from './traffic'
import type { Action } from './activity'
import { Icon, UpperLimit, validUpperLimit } from './ui'
import { CompareEQ, type LoadEQ } from './CompareEQ'
import { Publish } from './Publish'
import { channels } from './musicProfile'
import { alignedResponse } from './measurement'
import { useModelName } from './ModelPicker'
import { useMeasurement } from './useMeasurement'
import { correctionFor, diamondTarget } from './diamond'
import { limitEQ } from './upperEQ'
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

/** How to apply the file. Only Equalizer APO itself reads a GraphicEQ section together with the filters. */
function ApplyOnWindows({ graphic, stereo, copied }: { graphic: boolean; stereo: boolean; copied: boolean }) {
  const apo = <li>Install <a href="https://sourceforge.net/projects/equalizerapo/" target="_blank" rel="noreferrer">Equalizer APO</a>. Select your headphones during setup and restart if prompted.</li>
  const byHand = <>
    <li>Use <strong>Copy text</strong> above or copy the contents of the downloaded file.</li>
    <li>Back up <code>C:\Program Files\EqualizerAPO\config\config.txt</code>. Open the original in Notepad, replace its contents with the copied text and save. Restore your backup to undo.</li>
  </>
  return <div className="ex-apply">
    {graphic ? <>
      <p>Use Equalizer APO directly. Other apps may skip the GraphicEQ {stereo ? 'or channel settings' : 'section'}.</p>
      <ol>{apo}{byHand}</ol>
    </> : <>
      <ol>
        {apo}
        <li>Install <a href="https://sourceforge.net/projects/peace-equalizer-apo-extension/" target="_blank" rel="noreferrer">Peace</a>.</li>
        <li>Click <strong>Import</strong> in Peace and open the downloaded <code>.txt</code> file.</li>
      </ol>
      <details open={copied}><summary>Without Peace<Icon name="chevron" size={16} /></summary><ol start={2}>{byHand}</ol></details>
    </>}
    <p>The file includes a preamp. Turn off other EQs and apply this file only once.</p>
  </div>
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
  const more = useRef<HTMLDivElement>(null), gradient = useId()
  const [open, setOpen] = useState<'filters' | 'compare' | 'apply' | null>(null), [pasting, setPasting] = useState(false) // the copied text goes in by hand, and a file through Peace
  const [view, setView] = useState<'eq' | 'headphones' | 'difference'>('eq'), [diamondOn, setDiamondOn] = useState(false), [diamondFailed, setDiamondFailed] = useState(false)
  const { source, enabled, setEnabled, data, error } = useMeasurement(useModelName(session))
  // A different model starts without its measurement.
  const headphones = view === 'headphones' && enabled, showDiamond = diamondOn && enabled
  const response = useMemo(() => data ? alignedResponse(data.curve) : undefined, [data])
  const diamond = useMemo(() => diamondTarget(source), [source])
  useEffect(() => {
    if (!error || headphones || !diamondOn) return
    setDiamondOn(false)
    setEnabled(false)
    setDiamondFailed(true)
  }, [error, headphones, diamondOn])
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
  const text = preset?.text ?? ''
  // The file takes a moment. Everything that comes with it has its place from the first frame.
  const preparing = !flat && !text && !failed && !blocked && !compiled
  // Without a file to compare, the graph shows the EQ until there is one again.
  const comparable = !manualOnly && (!!preset || preparing), difference = comparable && view === 'difference'
  const errors = useMemo(() => {
    if (!difference || manualOnly || !preset || !target) return null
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
  }, [difference, manualOnly, preset, target])
  const diamondLine = useMemo<SoundTrace | null>(() => {
    if (!showDiamond || !diamond || !data || !target) return null
    // Its level is arbitrary, so its mids are as loud as yours.
    const level = target[0] - alignedResponse(target)[0], played = data.curve.map((_, i) => diamond(i))
    const eq = limitEQ(correctionFor(played.map((db, i) => db - data.curve[i])), upperHz)
    return { label: 'PEQdB Diamond', tone: 'diamond', ink: `url(#${gradient})`, gems: true, curve: eq.map(db => db + level), played: alignedResponse(played).map(db => db + level) }
  }, [showDiamond, diamond, data, target, upperHz, gradient])
  const traces = useMemo<SoundTrace[]>(() => {
    if (!target) return []
    const extra = diamondLine ? [diamondLine] : []
    if (manualOnly) return [{ label: 'Manual', tone: 'manual', curve: target, from: idCurve, lead: true }, ...extra]
    const label = scope === 'both' ? 'Tuning' : scope === 'correction' ? 'Correction' : 'Preference'
    // The fixed L/R difference is identical in the target and file.
    if (errors) return [{ label: `File − ${label.toLowerCase()}${stereo ? ' (both ears)' : ''}`, tone: 'error', curve: errors.curve, from: idCurve, lead: true }]
    const lines: SoundTrace[] = [], layers = canShowLayers && showLayers
    function plot(curve: Curve, label: string, tone: 'fit' | 'target') {
      // What the EQ changes is filled in. The tuning is there before the file, and looks the same.
      const more = { lead: tone === 'fit' || !preset, from: tone === 'target' && !layers ? idCurve : undefined }
      if (!stereo) {
        lines.push({ label, tone, curve, ...more })
        return
      }
      const pair = channels(curve, stereo)
      lines.push({ label: `${label} L`, tone, curve: pair.curve, ...more }, { label: `${label} R`, tone: `${tone}-right`, curve: pair.right!, ...more })
    }
    if (preset) plot(preset.gain, 'File', 'fit')
    plot(target, label, 'target')
    if (layers) {
      if (hasCorrection) lines.push({ label: stereo ? 'Correction (avg.)' : 'Correction', tone: 'correction', curve: correction, from: idCurve })
      if (hasPreference) lines.push({ label: 'Preference', tone: 'preference', curve: preference, from: idCurve })
      if (manual.gain) lines.push({ label: 'Manual', tone: 'manual', curve: manual.gain, from: idCurve })
    }
    return [...lines, ...extra]
  }, [errors, manualOnly, diamondLine, canShowLayers, showLayers, hasCorrection, hasPreference, correction, preference, manual.gain, preset, scope, target, stereo])

  const fitted = preset ? preset.combined.length + preset.correction.length + preset.preference.length : 0
  const count = fitted + (preset?.manual.length ?? 0)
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
    if (clipboard.text === text) {
      output.current?.focus()
      output.current?.select()
    }
  }, [clipboard, text])
  function show(next: typeof view) {
    setView(next)
    setEnabled(next === 'headphones' || diamondOn)
  }
  function toggleDiamond() {
    setDiamondFailed(false)
    setDiamondOn(!showDiamond)
    setEnabled(view === 'headphones' || !showDiamond)
  }
  // What to do with the file, where it can be done. Copied stays visible below the sticky header.
  function showSteps(method: 'copy' | 'download') {
    if (!/Windows/.test(navigator.userAgent)) return
    flushSync(() => {
      setOpen('apply')
      setPasting(method === 'copy')
    })
    if (!more.current || !actions.current) return
    const topBar = document.querySelector('.topBar')
    const header = topBar && getComputedStyle(topBar).position === 'sticky'
      ? Math.max(0, topBar.getBoundingClientRect().bottom) : 0
    const top = Math.min(more.current.getBoundingClientRect().bottom + 16 - innerHeight,
      actions.current.getBoundingClientRect().top - header - 8)
    if (top > 0) scrollBy({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }
  function exported(method: 'copy' | 'download') {
    showSteps(method)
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
      setOpen('filters')
      setClipboard({ text, copied: false })
      return
    }
    setClipboard({ text, copied: true })
    exported('copy')
  }

  const key = traces.filter(t => t.tone !== 'diamond') // its button is its key
  const legend: Pick<SoundTrace, 'label' | 'tone'>[] = preparing && !manualOnly
    ? [...stereo ? [{ label: 'File L', tone: 'fit' }, { label: 'File R', tone: 'fit-right' }] : [{ label: 'File', tone: 'fit' }], ...key] : key
  if (headphones && response) legend.push({ label: 'Without EQ', tone: 'plain' })
  const filtersOpen = open === 'filters' && !!preset && !pending
  const toggle = (which: typeof open) => setOpen(open === which ? null : which)
  const heading = flat ? 'No changes to export' : /^Session \d+$/.test(title) ? 'Your headphone EQ' : title
  return <div className="ex" data-preparing={preparing || undefined}>
    <header className="ex-head">
      {!flat && <button className="ghost ex-back" aria-label="Back to Compare" onClick={() => go('Compare')}><Icon name="back" /><span>Compare</span></button>}
      <h1>{scope === 'both' ? 'Export EQ' : `Export ${scopes[scope].toLowerCase()}`}</h1>
      <p className="ex-name" title={heading}>{heading}</p>
      {(!flat || upperHz !== undefined) && <p>{flat ? 'Try turning off the upper EQ limit or adjust your tuning.'
        : stereo ? 'Equalizer APO · Your original left/right balance is preserved.'
        : graphic ? 'Equalizer APO · Your starting EQ is included as GraphicEQ.'
        : 'Equalizer APO format for Peace, EasyEffects, Poweramp EQ and more'}</p>}
    </header>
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
        <div className="ex-tools row wrap">
          {!errors && diamond && <button className="ex-diamond" aria-pressed={showDiamond} aria-label="PEQdB Diamond target" onClick={toggleDiamond}>PEQdB Diamond</button>}
          {!errors && canShowLayers && <label className="ex-layers">
            <input type="checkbox" checked={showLayers} onChange={e => setShowLayers(e.target.checked)} />Show layers
          </label>}
          {(source || comparable) && <div className="seg" role="group" aria-label="Graph view">
            <button aria-pressed={!headphones && !difference} onClick={() => show('eq')}>EQ only</button>
            {source && <button aria-pressed={headphones} onClick={() => show('headphones')}>With headphone response</button>}
            {comparable && <button aria-pressed={difference} onClick={() => show('difference')}>Difference</button>}
          </div>}
        </div>
      </div>
      <svg width="0" height="0" aria-hidden><linearGradient id={gradient} gradientUnits="userSpaceOnUse" x2={N / 16} spreadMethod="reflect">
        <stop stopColor="var(--ice)" /><stop offset=".55" stopColor="var(--ice)" /><stop offset="1" stopColor="var(--ice-deep)" />
      </linearGradient></svg>
      <SoundGraph name={session.name} traces={traces} measured={headphones ? response : undefined} plain="Without EQ" precise={!!errors} />
      {session.name && <p className="ex-source" role="status">{!enabled || difference ? diamondFailed && !difference && !headphones && 'Couldn’t load the measurement. Select PEQdB Diamond to try again.' : data
        ? <>{session.name} · <a href={data.url} target="_blank" rel="noreferrer">{data.source}</a> measurement</>
        : error ?? 'Loading headphone measurement…'}</p>}
    </section>}

    <div className="ex-actions" ref={actions}>
      {flat ? <>
        <button className="primary" data-step="Sweep" onClick={() => go('Sweep')}><Icon name="wave" />Start Sweep</button>
        <button data-step="Balance" onClick={() => go('Balance')}><Icon name="music" />Try Balance</button>
      </> : <>
        <button disabled={!text || pending} onClick={copy} aria-live="polite"><Icon name={copied ? 'check' : 'copy'} />{copied ? 'Copied' : 'Copy text'}</button>
        <button className="primary" disabled={!text || pending} onClick={download}><Icon name="download" />Download .txt</button>
        {openEQ && <button className="ex-publish" aria-haspopup="dialog" onClick={() => setPublishing(true)}><Icon name="upload" />Publish</button>}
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

    {(!flat || upperHz !== undefined) && <section className="ex-panel" aria-label={flat ? 'EQ settings' : 'EQ & file settings'}>
      <div className="ex-options">
        <h2><Icon name="settings" size={17} />{flat ? 'EQ settings' : 'EQ & file settings'}</h2>
        {!flat && <>
          {showMode && <div className="ex-set">
            <label><span>Export mode</span><select value={mode} onChange={e => changeMode(e.target.value as ExportFit['mode'])}>
              {modes.map(key => {
                if (key === 'editable' && !canSeparate && mode !== key) return null
                if (key === 'split' && !canSplit) return null
                const { label, limit } = exportModes[key]
                return <option key={key} value={key}>{label}{limit === undefined ? ''
                  : key === 'precision' ? ' · automatic' : ` · up to ${limit}`}</option>
              })}
            </select></label>
            {mode === 'custom' && <label className="ex-count"><span>Max filters</span>
              <input type="number" inputMode="numeric" min={1} max={maxCustomFilters} step={1} required
                aria-invalid={invalid} aria-describedby={hint} value={Number.isNaN(draft) ? '' : draft ?? limit}
                onFocus={e => e.currentTarget.select()} onChange={e => setDraft(e.currentTarget.valueAsNumber)}
                onBlur={commitLimit} onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                  if (e.key === 'Escape') setDraft(undefined)
                }} />
            </label>}
          </div>}
          <div className="ex-set">
            {(multipleLayers || scope !== 'both') && <label><span>Layers</span>
              <select value={scope} onChange={e => setScope(e.target.value as Scope)}>
                <option value="both">{scopes.both}</option>
                {(hasCorrection || scope === 'correction') && <option value="correction">{scopes.correction}</option>}
                {(hasPreference || scope === 'preference') && <option value="preference">{scopes.preference}</option>}
                {hasManual && <option value="manual">{scopes.manual}</option>}
              </select>
            </label>}
            <small id={hint}>{invalid ? <span role="alert">Enter a whole number from 1 to {maxCustomFilters}.</span> : <>
              {layerHint}
              {hasManual && !manualOnly && scope === 'both' && (Number.isFinite(limit)
                ? ' Manual filters count toward the limit.' : ' Manual filters stay separate.')}
            </>}</small>
          </div>
          <div className="ex-set"><label><span>Sample rate</span><select value={rate} title="Match the sample rate of your playback device."
            onChange={e => configure({ ...session.fit, rate: +e.target.value })}>
            {exportRates.map(r => <option value={r} key={r}>{r / 1000} kHz</option>)}
          </select></label></div>
        </>}
        <LimitForm key={upperHz} upperHz={upperHz} setUpperHz={setUpperHz} hasManual={hasManual} imported={imported} />
      </div>
      {!flat && <div className="ex-more" ref={more}>
        <div className="ex-tabs">
          <button aria-expanded={filtersOpen} disabled={!preset || pending} onClick={() => toggle('filters')}><span>Filter details <small>{preset ? <>
            {graphic && `${stereo ? 'Stereo ' : ''}GraphicEQ${count ? ' + ' : ''}`}
            {count > 0 && `${count} ${count === 1 ? 'filter' : 'filters'}`} · Preamp {db(preset.headroom)}
          </> : preparing && <span className="ex-late" aria-hidden>Preparing EQ…</span>}</small></span><Icon name="chevron" /></button>
          {onImport && <button aria-expanded={open === 'compare'} onClick={() => toggle('compare')}>Compare an EQ file with your tuning<Icon name="chevron" /></button>}
          <button aria-expanded={open === 'apply'} onClick={() => toggle('apply')}>Apply the EQ on Windows<Icon name="chevron" /></button>
        </div>
        {filtersOpen && preset && <div className="ex-open ex-output stack">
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
        {open === 'compare' && onImport && <div className="ex-open"><CompareEQ onImport={onImport} /></div>}
        {open === 'apply' && <div className="ex-open"><ApplyOnWindows copied={pasting} graphic={graphic} stereo={!!stereo} /></div>}
      </div>}
    </section>}
    {publishing && openEQ && <Publish session={session} setModel={setModel} close={() => setPublishing(false)} openEQ={openEQ} />}
  </div>
}
