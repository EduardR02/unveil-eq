import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import './style.css'
import { Welcome } from './Welcome'
import { Sweep } from './Sweep'
import { Music } from './Music'
import { Export } from './Export'
import { ResearchSetting, useResearchEnabled } from './Research'
import { cloud, useTraffic } from './traffic'
import { useComparison } from './CompareEQ'
import { Guide, Headphones, Icon, Modal, SettingsForm } from './ui'
import { idCurve, player, stages, type Session, type Stage, type Update } from './session'
import { reviewedLayers } from './sweepReview'
import { Sessions } from './SessionManager'
import { changeModel, changeStartingEQ, editSession, hasWork, newSession, sameBase, type Library } from './sessions'
import type { StartingPreset } from './startingEQ'
import { openSessions, stale, writeFailed, type SessionStore } from './sessionStore'
import { preference } from './inference'
import { limitEQ } from './upperEQ'
import { initialVolume } from './audio'
import { add, clamp } from './grid'
import { compactPlan, compile, emptyLayer, response, type FitRequest, type Layer, type Scope } from './peq'
import type { ManualFilter } from './manual'

const titles = { guide: 'What to listen for', headphones: 'Starting sound', settings: 'Settings', sessions: 'Sessions' }
type Dialog = keyof typeof titles
type FitResult = FitRequest & { layer: Layer }
const noFilters: ManualFilter[] = []

function useLayer(target: FitRequest['target'], { fit: { rate, tolerance }, upperHz }: Session, enabled: boolean, maxFilters?: number) {
  const request = useMemo(() => ({ target, rate, tolerance, upperHz, maxFilters }), [target, rate, tolerance, upperHz, maxFilters])
  const [cache, setCache] = useState<FitResult[]>([])
  const [failure, setFailure] = useState<FitRequest | null>(null)
  const failed = failure === request
  const layer = useMemo(() => {
    if (!target.some(Boolean)) return emptyLayer
    // Undo and returning from Sweep can recreate identical immutable curves.
    // Check every sample before exposing a previous fit, even before effects run.
    return cache.find(entry => entry.rate === rate && entry.tolerance === tolerance && entry.upperHz === upperHz &&
      entry.maxFilters === maxFilters && (entry.target === target || target.every((v, i) => v === entry.target[i])))?.layer
  }, [cache, target, rate, tolerance, upperHz, maxFilters])
  useEffect(() => {
    if (!enabled || layer || failed) return
    let worker: Worker | undefined
    let cancelled = false
    function fail() { if (!cancelled) setFailure(request) }
    try {
      worker = new Worker('./fit.worker.js', { type: 'module' })
      worker.onmessage = ({ data }: MessageEvent<Layer>) => {
        if (cancelled) return
        setCache(previous => {
          const recent = [{ ...request, layer: data }, ...previous]
          if (recent.length > 4) recent.length = 4
          return recent
        })
      }
      worker.onerror = worker.onmessageerror = fail
      worker.postMessage(request)
    } catch { fail() }
    return () => {
      cancelled = true
      worker?.terminate()
    }
  }, [enabled, request, layer, failed])
  return { layer, failed, retry: () => setFailure(null) }
}

const Studio = memo(function Studio({ session, title, update, shown, go, open, active, saved, muted }: {
  saved: boolean; muted: boolean
  session: Session; title: string; update: Update; shown: boolean; go: (next: Stage) => void; open: (dialog: Dialog) => void; active: boolean
}) {
  const { fit, upperHz, resume: stage = 'Sweep' } = session
  const base = useMemo(() => session.base.length ? new Float64Array(session.base) : idCurve, [session.base])
  const sweeping = stage === 'Sweep'
  // Sweep owns its live preview, including edits that have not been accepted.
  const baseline = useMemo(() => base === idCurve || sweeping ? null : limitEQ(base, upperHz), [base, sweeping, upperHz])
  const { correction: rawCorrection, compensation } = useMemo(() => sweeping
    ? { correction: idCurve, compensation: idCurve } : reviewedLayers(session, base),
    [sweeping, base, session.marks, session.sweepMode, session.reviews, session.reviews?.length ? session.choices : null, upperHz])
  const corrected = useMemo(() => rawCorrection === base && baseline ? baseline : limitEQ(rawCorrection, upperHz),
    [rawCorrection, base, baseline, upperHz])
  const rawPreference = useMemo(() => preference(session.choices), [session.choices])
  const preferred = useMemo(() => limitEQ(compensation === idCurve ? rawPreference : add(rawPreference, compensation), upperHz),
    [rawPreference, compensation, upperHz])
  // Drag previews share the normal listening path, never the fit workers,
  // saved session or exported preset until the pointer is released.
  const [draft, setDraft] = useState<ManualFilter[]>()
  const editing = active && stage === 'Fine tune'
  useLayoutEffect(() => { if (!editing) setDraft(undefined) }, [editing])
  const filters = (editing && draft) || session.manual || noFilters
  const onFilters = useCallback((next: ManualFilter[], preview = false) => {
    setDraft(preview ? next : undefined)
    if (!preview && next !== session.manual) update({ manual: next.length ? next : undefined })
  }, [session.manual, update])
  const manual = useMemo<Layer>(() => {
    if (!filters.length || sweeping) return emptyLayer
    const enabled = filters.filter(f => f.enabled && f.gain !== 0)
    return enabled.length ? { filters: enabled, gain: response(enabled, fit.rate) } : emptyLayer
  }, [filters, fit.rate, sweeping])
  const compare = stage === 'Compare', exporting = stage === 'Export'
  const listening = stage === 'Balance' || stage === 'Fine tune' || compare
  const needFile = compare || exporting
  const [scope, setScope] = useState<Scope>('both')
  // Only the file and its preview use the budget. Listening always uses the
  // original curves, and uncapped modes keep fitting each layer separately.
  const plan = useMemo(() => needFile && fit.superCompact ? compactPlan(corrected, preferred, manual, scope) : null,
    [needFile, fit.superCompact, corrected, preferred, manual, scope])
  const first = useLayer(fit.superCompact ? plan?.target ?? idCurve : corrected, session, shown && needFile, plan?.maxFilters)
  const second = useLayer(fit.superCompact ? idCurve : preferred, session, shown && needFile)
  // A rename changes the exported header, not the pair being auditioned.
  const exportTitle = exporting ? title : undefined
  const compiled = useMemo(() => {
    if (!needFile || !first.layer || !second.layer) return null
    if (fit.superCompact) return plan?.finish(first.layer, fit.rate, exportTitle) ?? null
    return compile(first.layer, second.layer, fit.rate, exportTitle, manual)
  }, [needFile, first.layer, second.layer, fit.superCompact, plan, fit.rate, exportTitle, manual])
  const blocked = !!fit.superCompact && !!first.layer && !compiled
  const failed = first.failed || second.failed
  function retry() { first.retry(); second.retry() }
  const curves = { correction: corrected, preference: preferred, manual, compiled }
  const comparison = useComparison(corrected, preferred, manual.gain, compiled, baseline, shown ? go : null, scope, !!session.reviews?.length)
  useEffect(() => {
    if (!compare && !exporting) setScope('both')
  }, [compare, exporting])
  return <>
    {(compare || exporting) && failed && <div role="alert" className="notice row wrap">
      <span>Couldn’t fit the EQ. Make sure your browser allows site workers.</span>
      <button onClick={retry}>Try again</button>
    </div>}
    <div hidden={!sweeping}>
      <Sweep active={active && sweeping} {...{ session, update, base, go, open }} />
    </div>
    <div hidden={!listening}>
      <Music active={active && listening} {...{ session, update, compare, comparison, go, rawPreference, compensation, preferred, muted }}
        correction={corrected} filters={filters} onFilters={onFilters} manual={manual.gain} />
    </div>
    {exporting && <Export {...curves} {...{ session, title, upperHz, scope, setScope, go, failed, blocked, saved }} onImport={comparison.onImport}
      setUpperHz={upperHz => update({ upperHz })} configure={fit => update({ fit })} />}
  </>
})

function App({ store }: { store: SessionStore }) {
  const [library, setLibrary] = useState(store.library)
  const { session, title } = library.active
  const current = useRef(library)
  const [warning, setWarning] = useState(store.warning)
  const [unsaved, setUnsaved] = useState(false)
  const [pending, setPending] = useState(false)
  const [device, setDevice] = useState(0)
  const generation = useRef(0)
  // Leave the studio unmounted on first visit. Returning to Start hides it
  // instead, so a paused sweep, a loaded song and a comparison survive.
  const [studio, setStudio] = useState<'closed' | 'open' | 'hidden'>('closed')
  const stage: Stage = studio === 'open' ? session.resume ?? 'Sweep' : 'Start'
  const stats = useTraffic(stage)
  const researchEnabled = useResearchEnabled()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [visible, setVisible] = useState(!document.hidden)
  const [level, setLevel] = useState(initialVolume)
  const liveLevel = useRef(initialVolume)
  const beforeMute = useRef(initialVolume)
  const main = useRef<HTMLElement>(null)
  const previous = useRef(stage)

  const persist = useCallback(async (next: Library) => {
    setUnsaved(true)
    if (!store.save) return true // Explicitly temporary; keep downloads available.
    try {
      await store.save(next)
      setWarning(undefined)
      if (current.current === next) setUnsaved(false)
      return true
    } catch (error) {
      setWarning(error instanceof Error && error.message === stale ? stale : writeFailed)
      return false
    }
  }, [store])
  const update = useCallback<Update>(changes => {
    if (device !== generation.current) return
    // Two edits in one event (for example accepting a mark and moving on)
    // must see each other, even before React commits the next render.
    const next = editSession(current.current, changes)
    current.current = next
    setLibrary(next)
    void persist(next)
  }, [device, persist])
  useEffect(() => {
    if (!unsaved) return
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  useEffect(() => {
    function hide() { flushSync(() => setVisible(false)) }
    function leave() { player.stop(); hide() }
    function sync() { if (document.hidden) hide(); else setVisible(true) }
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', sync)
      player.stop()
    }
  }, [])
  useLayoutEffect(() => {
    // Let each stage capture its playback cursor in its own layout effect first.
    const stageChanged = previous.current !== stage
    // The deck owns all music, including tab audio, until it deactivates.
    if (!player.playingMusic) player.stop()
    if (!stageChanged) return
    previous.current = stage
    document.title = `${stage} · Unveil EQ`
    // Preserve focus if the new stage moved it to an editor.
    if (!main.current?.contains(document.activeElement) || document.activeElement?.closest('[hidden]')) {
      main.current?.focus({ preventScroll: true })
      window.scrollTo(0, 0)
    }
  }, [stage, dialog, visible])
  const go = useCallback((next: Stage) => {
    if (device !== generation.current) return
    if (next === 'Start') {
      setStudio(current => current === 'open' ? 'hidden' : current)
    } else {
      if (next !== session.resume) update({ resume: next })
      setStudio('open')
    }
  }, [device, session.resume, update])
  function close() { if (!pending) setDialog(null) }
  function activate(next: Library) {
    player.stop()
    current.current = next
    setLibrary(next)
    setDevice(++generation.current)
    setStudio(next.active.session.resume ? 'open' : 'closed')
    window.scrollTo(0, 0)
  }
  async function apply(next: Library, rename = false) {
    // Commit all changes together. If saving fails, still allow browsing
    // existing sessions so every local version is available for download.
    setPending(true)
    const saved = await persist(next)
    setPending(false)
    if (!saved && !(library.others.includes(next.active) && next.others.includes(library.active))) return false
    if (saved && store.save) setUnsaved(false)
    if (rename) {
      current.current = next
      setLibrary(next)
    } else {
      activate(next)
      setDialog(null)
    }
    return true
  }
  function changeDevice(name: string) {
    const next = changeModel(current.current, name, stage === 'Sweep')
    activate(next)
    void persist(next)
    return true
  }
  function switchStartingEQ(preset: StartingPreset) {
    const active = current.current.active.session
    if (sameBase(active.base, preset.base) || !hasWork(active)) return false
    const next = changeStartingEQ(current.current, preset, stage === 'Sweep')
    activate(next)
    void persist(next)
    return true
  }
  function sessions() { setDialog('sessions') }
  function startOver() {
    const next = newSession(current.current, '')
    activate(next)
    void persist(next)
  }
  const volume = useCallback((value: number) => {
    if (value === liveLevel.current) return
    liveLevel.current = value
    if (value) beforeMute.current = value
    player.setVolume(value / 100)
    setLevel(value)
  }, [])
  const volumeWheel = useCallback((control: HTMLDivElement) => {
    let pixels = 0, last = 0
    function wheel(event: WheelEvent) {
      const { deltaMode, deltaY, deltaX, timeStamp } = event
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey ||
        Math.abs(deltaY) <= Math.abs(deltaX) || control.matches(':active')) return
      event.preventDefault()
      // Accumulate small trackpad deltas within a gesture; cap large notches at one step.
      if (deltaMode === WheelEvent.DOM_DELTA_PIXEL) {
        if (timeStamp - last > 200 || pixels * deltaY < 0) pixels = 0
        last = timeStamp
        pixels += deltaY
        if (Math.abs(pixels) < 60) return
      }
      pixels = 0
      volume(clamp(liveLevel.current - Math.sign(deltaY) * (event.shiftKey ? 1 : 2), 0, 100))
    }
    control.addEventListener('wheel', wheel, { passive: false })
    return () => control.removeEventListener('wheel', wheel)
  }, [volume])
  const muteLabel = level ? 'Mute' : 'Unmute'
  const output = <div className="masterLevel" ref={volumeWheel}>
    <button className="icon ghost" aria-label={muteLabel} title={muteLabel} onClick={() => volume(liveLevel.current ? 0 : beforeMute.current)}>
      <Icon name={level ? 'audio' : 'muted'} size={19} />
    </button>
    <input type="range" min={0} max={100} value={level} aria-label="Output volume" aria-valuetext={`${level}%`}
      onChange={event => volume(event.target.valueAsNumber)} />
    <span aria-hidden>{level}%</span>
  </div>
  return <>
    <header className="topBar">
      <div className="masthead">
        <div className="wordmark"><img src="./mark.svg" width="33" height="33" alt="" /><span>Unveil EQ</span></div>
        <nav aria-label="Calibration steps">{stages.map(name =>
          <button key={name} data-step={name} aria-current={stage === name ? 'step' : undefined} onClick={() => go(name)}>
            {name}
          </button>)}</nav>
        <div className="appControls">{output}
          <button className="ghost sessionsButton" aria-haspopup="dialog" onClick={sessions}>Sessions</button>
          <button className="icon ghost" aria-label="Settings" title="Settings" aria-haspopup="dialog" onClick={() => setDialog('settings')}><Icon name="settings" size={20} /></button>
          <a className="button icon ghost" href="https://github.com/EduardR02/unveil-eq" target="_blank" rel="noopener noreferrer"
            title="View source on GitHub" aria-label="View source on GitHub">
            <img src="./github.svg" width="20" height="20" alt="" />
          </a>
        </div>
      </div>
    </header>
    <main ref={main} tabIndex={-1} aria-label={stage} data-step={stage}>
      {warning && <p className="notice" role="alert">{warning} {warning !== stale && 'Download your work in Sessions before leaving.'}</p>}
      {stage === 'Start' && <Welcome {...{ session, go, title, startOver }} choose={() => setDialog('headphones')} />}
      {studio !== 'closed' && <div hidden={studio === 'hidden'}>
        <Studio key={device} {...{ session, title, update, go }} shown={studio === 'open'} open={setDialog} muted={level === 0}
          saved={stage === 'Export' && !!store.save && !unsaved && !warning}
          active={studio === 'open' && !dialog && (visible || player.playingLive)} />
      </div>}
    </main>
    {dialog && <Modal key={dialog} title={titles[dialog]} close={close}>
      {dialog === 'guide' && visible && <><Guide />{output}</>}
      {dialog === 'headphones' && <Headphones key={device} {...{ session, update, close, changeDevice, switchStartingEQ }} />}
      {dialog === 'settings' && <SettingsForm {...{ session, update, close }} />}
      {cloud && dialog === 'settings' && <details className="stats">
        <summary className="row">Privacy and sharing <Icon name="chevron" size={16} /></summary>
        <ResearchSetting checked={researchEnabled} />
        <div className="siteStats">
          {stats.privacySignal ? <p>Site statistics are off because of your browser’s privacy settings.</p>
            : <label><input type="checkbox" checked={stats.enabled} onChange={stats.toggle} />Include my activity in site statistics</label>}
          <p>We count visits, steps opened and time on screen by day and country. We also count actions like playing a sweep, comparing EQs, copying presets and starting downloads. These counts don’t include your EQ, even when research sharing is on.</p>
          <p>To avoid counting you twice, this browser remembers the last day you used each feature. Turning statistics off clears those dates. We don’t store user IDs or IP addresses in the statistics.</p>
          <p>Music counts cover files, tab playback and clicks on featured tracks and the playlist. We don’t collect file names, tab titles or browsing history.</p>
          <p>Loading a headphone measurement requests it from GitHub.</p>
        </div>
      </details>}
      {dialog === 'sessions' && <Sessions {...{ library, apply, pending, warning }} damaged={store.damaged}
        headphones={() => setDialog('headphones')} />}
    </Modal>}
  </>
}

const root = createRoot(document.getElementById('root')!)
openSessions().then(store => root.render(<App store={store} />))
