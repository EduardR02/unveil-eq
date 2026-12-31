import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import './style.css'
import { Welcome } from './Welcome'
import { Sweep } from './Sweep'
import { Music } from './Music'
import { Export } from './Export'
import { ResearchSetting, useResearchEnabled } from './Research'
import { assets, cloud, countAction, useTraffic } from './traffic'
import { useComparison, type SharedProfile } from './CompareEQ'
import { useDiamondReference } from './useDiamondReference'
import { ModelPicker, useKnownModel } from './ModelPicker'
import { TryEQs } from './TryEQs'
import { songSearchOn } from './SongSearch'
import { ownGraph, sharedSession, triedCurve, tryEQs, type TriedEQ } from './sharedSession'
import { hear, linkedEQ } from './sharedAPI'
import { Guide, Icon, Modal, SettingsForm } from './ui'
import { StartingSound } from './StartingSound'
import { idCurve, player, stages, type Session, type Stage, type Update } from './session'
import { reviewedLayers } from './sweepReview'
import { Sessions } from './SessionManager'
import { add as addSession, changeModel, changeStartingEQ, editSession, finishOpening, hasWork, keepsNothing, newSession, rebase, type Library } from './sessions'
import { sameBase, type StartingPreset } from './startingEQ'
import { coalesceSave, openSessions, rememberOpen, stale, writeFailed, type SaveMode, type SessionStore } from './sessionStore'
import { stagePreference, unrefined } from './balanceFlow'
import { preference } from './inference'
import { limitEQ } from './upperEQ'
import { initialVolume } from './audio'
import { add, clamp } from './grid'
import { emptyLayer, exportPlan, prepareFit, type FitLookup, type FitRequest, type FitResult, type Scope } from './peq'
import { createManualLayer, type ManualFilter } from './manual'
import { saveTheme, storedTheme } from './theme'

declare const FIT_WORKER_URL: string | undefined
const fitWorkerUrl = typeof FIT_WORKER_URL !== 'undefined' ? FIT_WORKER_URL : './fit.worker.js'

const titles = { guide: 'What to listen for', headphones: 'Starting sound', settings: 'Settings', sessions: 'Sessions' }
type Dialog = keyof typeof titles
const noFilters: ManualFilter[] = []

const mark = <svg width="28" height="28" viewBox="0 0 40 40" fill="none" aria-hidden>
  <g stroke="var(--mint-line)" strokeWidth="2.6" transform="rotate(26 20 20)">
    <ellipse cx="12" cy="20" rx="8.5" ry="13" /><ellipse cx="20" cy="20" rx="8.5" ry="18" /><ellipse cx="28" cy="20" rx="8.5" ry="13" />
  </g>
</svg>

function ThemeButton() {
  const [theme, setTheme] = useState(storedTheme)
  const next = theme === 'dark' ? 'light' : 'dark'
  return <button className="icon ghost" aria-label={`Switch to ${next} mode`} title={`Switch to ${next} mode`} onClick={() => {
    saveTheme(next)
    setTheme(next)
  }}><Icon name={theme === 'dark' ? 'moon' : 'sun'} size={20} /></button>
}

function useLayer(request: FitRequest | null, enabled: boolean) {
  const [cache, setCache] = useState<FitLookup[]>([])
  const [failure, setFailure] = useState<FitRequest | null>(null)
  const failed = request !== null && failure === request
  const layer = useMemo(() => {
    if (!request) return emptyLayer
    for (const lookup of cache) {
      const match = lookup(request)
      if (match) return match
    }
    return undefined
  }, [cache, request])
  useEffect(() => {
    if (!enabled || !request || layer || failed) return
    let worker: Worker | undefined
    let cancelled = false
    function fail() { if (!cancelled) setFailure(request) }
    try {
      const { job, finish } = prepareFit(cache, request)
      worker = new Worker(fitWorkerUrl, { type: 'module' })
      worker.onmessage = ({ data }: MessageEvent<FitResult>) => {
        if (!cancelled) setCache(finish(data))
      }
      worker.onerror = worker.onmessageerror = fail
      // Clone the checkpoint: cancelling a worker must leave it reusable.
      worker.postMessage(job)
    } catch { fail() }
    return () => {
      cancelled = true
      worker?.terminate()
    }
  }, [cache, enabled, request, layer, failed])
  return { layer, failed, retry: () => setFailure(null) }
}

const Studio = memo(function Studio({ session, title, update, shown, go, open, active, saved, muted, trying, tried, sweep, setSweep, onHeard, openEQ, published }: {
  saved: boolean; muted: boolean; trying: boolean; tried: TriedEQ | null; sweep: boolean; setSweep: (on: boolean) => void; onHeard: () => void; openEQ?: (id?: string) => void; published?: ReactNode
  session: Session; title: string; update: Update; shown: boolean; go: (next: Stage) => void; open: (dialog: Dialog) => void; active: boolean
}) {
  // Trying a published EQ borrows Compare without moving the saved step.
  const listeningSession = useMemo<Session>(() => trying ? { ...session, resume: 'Compare' } : session, [session, trying])
  const { fit, upperHz } = session, { resume: stage = 'Sweep' } = listeningSession
  const base = useMemo(() => session.base.length ? new Float64Array(session.base) : idCurve, [session.base])
  const sweeping = stage === 'Sweep'
  // Sweep owns its live preview, including edits that have not been accepted.
  const imported = useMemo(() => session.startingTarget === 'Imported'
    ? { base, stereo: session.stereo && new Float64Array(session.stereo) } : undefined,
    [base, session.stereo, session.startingTarget])
  const baseline = useMemo(() => base === idCurve || sweeping ? null : imported ? base : limitEQ(base, upperHz),
    [base, imported, sweeping, upperHz])
  const { correction: corrected, compensation } = useMemo(() => sweeping || !session.marks.length
    ? { correction: baseline ?? idCurve, compensation: idCurve } : reviewedLayers(session, base, upperHz),
    [baseline, base, session.startingTarget, sweeping, session.marks, session.sweepMode, session.reviews, session.reviews?.length ? session.choices : null, upperHz])
  const { choices, refining } = session, inRounds = refining && stage === 'Balance'
  const rawPreference = useMemo(() => stagePreference({ choices, refining }, stage), [choices, inRounds])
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
    if (!preview && next !== session.manual) {
      update({ manual: next.length ? next : undefined })
      if (next.length) countAction('manual_filter')
    }
  }, [session.manual, update])
  const manualLayer = useMemo(() => createManualLayer(fit.rate), [fit.rate])
  const manual = useMemo(() => sweeping ? emptyLayer : manualLayer(filters), [filters, manualLayer, sweeping])
  const compare = stage === 'Compare', exporting = stage === 'Export'
  const listening = stage === 'Balance' || stage === 'Fine tune' || compare
  const needFile = compare && !trying || exporting
  const [scope, setScope] = useState<Scope>('both')
  // Only the file and its preview use the budget. Listening uses the original curves.
  const plan = useMemo(() => needFile ? exportPlan(corrected, preferred, manual, scope, fit, upperHz, imported) : null,
    [needFile, corrected, preferred, manual, scope, fit, upperHz, imported])
  const first = useLayer(plan?.first ?? null, shown)
  const second = useLayer(plan?.second ?? null, shown)
  // A rename changes the exported header, not the pair being auditioned.
  const exportTitle = exporting ? title : undefined
  const compiled = useMemo(() => plan && first.layer && second.layer
    ? plan.finish(first.layer, second.layer, exportTitle) : null, [plan, first.layer, second.layer, exportTitle])
  const blocked = needFile && !!first.layer && !!second.layer && !compiled
  const failed = first.failed || second.failed
  function retry() { first.retry(); second.retry() }
  const curves = { correction: corrected, preference: preferred, manual, compiled }
  const shared = useMemo<SharedProfile | null>(() => {
    if (!tried) return null
    const { id, name, model, by } = tried.detail, made = !id ? 'Without EQ' : tried.model !== model ? `Made on the ${model}` : by ? '' : model
    const swept = triedCurve(session, tried), plain = triedCurve(session, tried, false)
    const hasSweep = session.marks.some(mark => !mark.excluded) && swept.some((db, i) => db !== plain[i])
    return {
      key: tried, name, swept, curve: sweep ? swept : plain, sweep: hasSweep ? sweep : undefined,
      // Your own model is already named above the list.
      description: [made, by && `by ${by}`.replaceAll(' ', '\u00a0')].filter(Boolean).join(' '),
    }
  }, [tried, sweep, session.marks, session.reviews, session.sweepMode, fit, upperHz])
  const diamond = useDiamondReference(session, baseline, compare && !trying, upperHz)
  const beforeRefinement = useMemo(() => {
    const before = compare && unrefined(choices)
    if (!before) return null
    const raw = preference(before)
    return limitEQ(compensation === idCurve ? raw : add(raw, compensation), upperHz)
  }, [compare, choices, compensation, upperHz])
  const comparison = useComparison(corrected, preferred, manual.gain, compiled, baseline, shown ? go : null, scope, !!session.reviews?.length, compare, imported?.stereo,
    trying ? shared : undefined, diamond, beforeRefinement)
  useEffect(() => {
    if (!compare && !exporting) setScope('both')
  }, [compare, exporting])
  return <>
    {(compare || exporting) && failed && <div role="alert" className="notice row wrap">
      <span>Couldn’t prepare the EQ. If it keeps failing, reload the page.</span>
      <button onClick={retry}>Try again</button>
    </div>}
    <div hidden={!sweeping}>
      <Sweep active={active && sweeping} {...{ session, update, base, go, open }} />
    </div>
    <div hidden={!listening}>
      <Music active={active && listening} {...{ shown, update, compare, comparison, go, rawPreference, compensation, preferred, muted, setSweep, onHeard, published }} tryEQs={openEQ && (() => openEQ())}
        session={listeningSession} correction={corrected} filters={filters} onFilters={onFilters} manual={manual.gain} />
    </div>
    {exporting && <Export {...curves} {...{ session, title, upperHz, scope, setScope, go, failed, blocked, saved, openEQ }} onImport={comparison.onImport}
      setUpperHz={upperHz => update({ upperHz })} configure={fit => update({ fit })} onSessionId={researchId => update({ researchId })} />}
  </>
})

function App({ store, opening = false }: { store: SessionStore; opening?: boolean }) {
  const [library, setLibrary] = useState(store.library)
  const preview = useRef(opening)
  const { session, title } = library.active
  const current = useRef(library)
  const [warning, setWarning] = useState(store.warning)
  const [unsaved, setUnsaved] = useState(false)
  const [pending, setPending] = useState(false)
  const [device, setDevice] = useState(0)
  const generation = useRef(0)
  // Leave the studio unmounted on first visit. Returning to Start hides it
  // instead, so a paused sweep, a loaded song and a comparison survive.
  const [studio, setStudio] = useState<'closed' | 'open' | 'hidden'>(() => cloud && linkedEQ(location.pathname) ? 'hidden' : 'closed')
  const stage: Stage = studio === 'open' ? session.resume ?? 'Sweep' : 'Start'
  // Trying published EQs isn't a step. It covers the current one until you leave.
  const [trying, setTrying] = useState(() => cloud && !!linkedEQ(location.pathname))
  const [linked, setLinked] = useState(() => linkedEQ(location.pathname))
  const [tried, setTried] = useState<TriedEQ | null>(null)
  const [headphone, setHeadphone] = useState<TriedEQ | null>(null) // the last one chosen under Sound like another headphone
  const [sweep, setSweep] = useState(true) // whether published EQs play with your sweep
  const model = useKnownModel(trying ? session.name : '')
  const own = useMemo(() => trying ? ownGraph(session) : null, [trying, session])
  const view = trying ? tryEQs : stage
  const stats = useTraffic(trying ? 'Start' : stage, session)
  const researchEnabled = useResearchEnabled()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [privacyOpen, setPrivacyOpen] = useState(false)
  const privacySection = useRef<HTMLDetailsElement>(null)
  const [visible, setVisible] = useState(!document.hidden)
  const [level, setLevel] = useState(initialVolume)
  const liveLevel = useRef(initialVolume)
  const beforeMute = useRef(initialVolume)
  const main = useRef<HTMLElement>(null)
  const previous = useRef<string>(view)

  const queue = useMemo(() => store.save && coalesceSave(store.save), [store.save])
  // An async edit started during restore must use the writer available when
  // it finishes. Don't publish that writer until inactive rows are attached.
  const enqueue = useRef(queue)
  const saving = useRef(0)
  // Show what other tabs saved, once nothing here is waiting to be saved.
  const adopt = useCallback(() => {
    const adopted = saving.current ? undefined : store.adopt?.(current.current)
    if (!adopted) return
    current.current = adopted.library
    setLibrary(adopted.library)
    setWarning(warning => adopted.conflict ? stale : warning === stale ? undefined : warning)
  }, [store])
  const sync = useCallback(async () => {
    try {
      await store.refresh?.()
      adopt()
    } catch { /* The next save shows the warning. */ }
  }, [store, adopt])
  useEffect(() => {
    function visit() { if (!document.hidden) void sync() }
    window.addEventListener('focus', visit)
    document.addEventListener('visibilitychange', visit)
    return () => {
      window.removeEventListener('focus', visit)
      document.removeEventListener('visibilitychange', visit)
    }
  }, [sync])
  useEffect(() => rememberOpen(library.active.id), [library.active.id])
  const persist = useCallback(async (next: Library, mode: SaveMode) => {
    setUnsaved(true)
    if (!enqueue.current) return true // Opening or temporary; keep edits in this tab.
    saving.current++
    try {
      const saved = await enqueue.current(next, mode).finally(() => { saving.current-- })
      setWarning(undefined)
      if (current.current === saved) setUnsaved(false)
      adopt()
      return true
    } catch (error) {
      setWarning(error instanceof Error && error.message === stale ? stale : writeFailed)
      return false
    }
  }, [adopt])
  useLayoutEffect(() => {
    if (opening || !preview.current) return
    preview.current = false
    const next = finishOpening(store.library, current.current)
    current.current = next
    enqueue.current = queue
    setLibrary(next)
    setWarning(store.warning)
    if (next !== store.library && queue) void persist(next, 'transaction')
  }, [opening, store, queue, persist])
  const update = useCallback<Update>(changes => {
    if (device !== generation.current) return
    // Two edits in one event (for example accepting a mark and moving on)
    // must see each other, even before React commits the next render.
    const next = editSession(current.current, changes)
    const backup = next.others !== current.current.others
    current.current = next
    setLibrary(next)
    void persist(next, backup ? 'transaction' : 'edit')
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
    const stageChanged = previous.current !== view
    // The deck owns all music, including tab audio, until it deactivates.
    if (!player.playingMusic) player.stop()
    if (!stageChanged) return
    previous.current = view
    document.title = `${view} · Unveil EQ`
    // Preserve focus if the new stage moved it to an editor. Safari doesn't
    // focus a tapped button, so focus can still be on main from the last stage.
    const focused = document.activeElement
    if (focused === main.current || !main.current?.contains(focused) || focused?.closest('[hidden]')) {
      main.current?.focus({ preventScroll: true })
      window.scrollTo(0, 0)
    }
  }, [view, dialog, visible])
  const leaveEQs = useCallback(() => {
    setTrying(false)
    setLinked(undefined)
    setTried(null)
    if (linkedEQ(location.pathname)) history.replaceState(null, '', '/')
  }, [])
  const openEQs = useCallback((id?: string) => {
    setLinked(id)
    setTrying(true)
    setStudio(current => current === 'closed' ? 'hidden' : current)
  }, [])
  const onHeard = useCallback(() => { if (tried?.detail.id) void hear(tried.detail) }, [tried])
  const go = useCallback((next: Stage) => {
    // A phone starts audio only from a finished tap, not when a finger goes down to drag.
    // Wake it here, so dragging across the sweep is heard right away.
    if (next === 'Sweep' && navigator.maxTouchPoints) void player.unlock().catch(() => {})
    if (device !== generation.current) return
    leaveEQs()
    if (next === 'Start') {
      setStudio(current => current === 'open' ? 'hidden' : current)
    } else {
      if (next !== session.resume) update({ resume: next })
      setStudio('open')
    }
  }, [device, session.resume, update, leaveEQs])
  const openDialog = useCallback((next: Dialog) => {
    setPrivacyOpen(false)
    setDialog(next)
  }, [])
  function openPrivacy() {
    setPrivacyOpen(true)
    setDialog('settings')
  }
  function close() {
    if (!pending) {
      setPrivacyOpen(false)
      setDialog(null)
    }
  }
  useLayoutEffect(() => {
    if (dialog !== 'settings' || !privacyOpen) return
    const section = privacySection.current
    if (!section) return
    section.open = true
    section.scrollIntoView({ block: 'start' })
    section.querySelector('summary')?.focus({ preventScroll: true })
  }, [dialog, privacyOpen])
  function activate(next: Library, stay = false) {
    player.stop()
    if (stay) setTried(null)
    else leaveEQs()
    current.current = next
    setLibrary(next)
    setDevice(++generation.current)
    setStudio(next.active.session.resume ? 'open' : stay ? 'hidden' : 'closed')
    window.scrollTo(0, 0)
  }
  // Renaming, duplicating or deleting another session leaves the open one and its music in place.
  async function apply(next: Library, stay = false) {
    // Another tab's sessions can join the list after `next` was made from it.
    const before = current.current
    try { next = rebase(library, next, before) } catch { return false }
    // If saving fails, still allow browsing existing sessions for download.
    setPending(true)
    const saved = await persist(next, 'transaction')
    setPending(false)
    if (!saved && !(before.others.includes(next.active) && next.others.includes(before.active))) return false
    if (saved && store.save) setUnsaved(false)
    if (next.active.session === before.active.session) {
      current.current = next
      setLibrary(next)
    } else {
      activate(next, stay && trying)
      if (stay && stage === 'Start' && !trying) setStudio('closed')
    }
    adopt()
    if (!stay) setDialog(null)
    return true
  }
  function changeDevice(name: string) {
    const next = changeModel(current.current, name, stage === 'Sweep')
    activate(next, trying)
    void persist(next, 'transaction')
    return true
  }
  // In Try EQs only the model matters. Naming an unnamed pair keeps its tuning.
  function chooseModel(name: string) {
    const { name: previous, base, startingTarget } = current.current.active.session
    if (!previous && (!base.length || startingTarget === 'Imported')) update({ name })
    else if (name !== previous) changeDevice(name)
    close()
  }
  function switchStartingEQ(preset: StartingPreset) {
    const active = current.current.active.session
    if (sameBase(active, preset) || !hasWork(active)) return false
    const next = changeStartingEQ(current.current, preset, stage === 'Sweep')
    activate(next)
    void persist(next, 'transaction')
    return true
  }
  // Keep the published list (including its graph ranking) out of volume drags.
  const hasSweep = sweep && session.marks.length > 0
  const published = useMemo(() => {
    if (!trying) return null
    function keepEQ(eq: TriedEQ) {
      const next = addSession(current.current, sharedSession(current.current.active.session, eq, sweep), eq.detail.name)
      activate(next)
      void persist(next, 'transaction')
    }
    return <TryEQs {...{ model, own, linked, headphone, setHeadphone }} sweep={hasSweep} tried={tried?.model === model ? tried : null}
      pick={setTried} use={keepEQ} chooseHeadphones={() => openDialog('headphones')} />
  }, [trying, model, own, linked, headphone, sweep, hasSweep, tried, persist, openDialog])
  function sessions() {
    openDialog('sessions')
    void sync()
  }
  function startOver() {
    const next = newSession(current.current, '')
    activate(next)
    void persist(next, 'transaction')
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
        <div className="wordmark">{mark}<span>Unveil EQ</span></div>
        <nav aria-label="Tuning steps">{stages.map(name =>
          <button key={name} data-step={trying && name === 'Compare' ? tryEQs : name} onClick={() => go(name)}
            aria-current={(trying ? name === 'Compare' : stage === name) ? 'step' : undefined}>
            {name}
          </button>)}
          {cloud && <button className="navTry" data-step={tryEQs} aria-current={trying ? 'page' : undefined} onClick={() => openEQs()}>{tryEQs}</button>}
        </nav>
        <div className="appControls">{output}
          <button className="ghost sessionsButton" aria-haspopup="dialog" onClick={sessions}>Sessions</button>
          <button className="icon ghost" aria-label="Settings" title="Settings" aria-haspopup="dialog" onClick={() => openDialog('settings')}><Icon name="settings" size={20} /></button>
          <ThemeButton />
          <a className="button icon ghost" href="https://github.com/EduardR02/unveil-eq" target="_blank" rel="noopener noreferrer"
            title="View source on GitHub" aria-label="View source on GitHub">
            <i className="github" style={{ maskImage: `url(${assets}github.svg)` }} />
          </a>
        </div>
      </div>
    </header>
    <main ref={main} tabIndex={-1} aria-label={view} data-step={view}>
      {warning && <p className="notice" role="alert">{warning} {warning !== stale && 'Download your work in Sessions before leaving.'}</p>}
      {view === 'Start' && <Welcome {...{ session, go, title, startOver }} choose={() => openDialog('headphones')} privacy={openPrivacy} openEQs={cloud ? () => openEQs() : undefined} />}
      {studio !== 'closed' && <div hidden={studio === 'hidden' && !trying}>
        <Studio key={device} {...{ session, title, update, go }} shown={studio === 'open' || trying} open={openDialog} muted={level === 0}
          {...{ trying, sweep, setSweep, onHeard }} tried={trying && tried?.model === model ? tried : null} openEQ={cloud ? openEQs : undefined}
          published={published}
          saved={stage === 'Export' && !!store.save && !unsaved && !warning}
          active={(studio === 'open' || trying) && !dialog && (visible || player.playingLive)} />
      </div>}
    </main>
    {dialog === 'sessions' ? <Sessions {...{ library, apply, opening, pending, warning, close }} title={titles.sessions} damaged={store.damaged}
      headphones={() => openDialog('headphones')} />
    : dialog && <Modal key={dialog} title={trying && dialog === 'headphones' ? 'Your headphones' : titles[dialog]} close={close}>
      {dialog === 'guide' && visible && <><Guide />{output}</>}
      {dialog === 'headphones' && trying ? <div className="starting-sound"><ModelPicker selected={model ?? ''} choose={chooseModel} imported={false} tuning={false} keeps={!keepsNothing(session)} /></div>
        : dialog === 'headphones' && <StartingSound key={device} session={session} update={update} dialog={{ changeDevice, switchStartingEQ, close }} />}
      {dialog === 'settings' && <SettingsForm {...{ session, update, close }} />}
      {cloud && dialog === 'settings' && <details className="stats" ref={privacySection}>
        <summary className="row">Privacy and sharing <Icon name="chevron" size={16} /></summary>
        <ResearchSetting checked={researchEnabled} defaultOpen={privacyOpen} />
        <div className="siteStats">
          {stats.privacySignal ? <p>Site statistics are off because of your browser’s privacy settings.</p>
            : <label><input type="checkbox" checked={stats.enabled} onChange={stats.toggle} />Include my activity in site statistics</label>}
          <p>We count visits, steps opened and time on screen by day and country, along with coarse device type (desktop or mobile), whether tab audio capture is available, and the referring site’s domain (without page paths).</p>
          <p>We also count which starting sound you use (no EQ, PEQdB Diamond, imported or saved EQ), feature actions (such as pink noise sweeps, manual filters, blind tests or export mode) and technical errors (such as audio or file decode failures). These counts are batched periodically and don’t include your EQ, even when research sharing is on.</p>
          <p>To avoid counting you twice, this browser remembers the last day you used each feature. Turning statistics off clears those dates and discards any unsent counts. We don’t store user IDs or IP addresses in the statistics.</p>
          <p>Music counts cover files, {songSearchOn && 'song previews, '}tab playback, captured loops and clicks on featured tracks and the playlist. We don’t collect file names, tab titles or browsing history.</p>
          <p>Loading a headphone measurement requests it from GitHub.</p>
          {songSearchOn && <p>Song searches and previews are requested from Apple, which sees your search and IP address.</p>}
          <p>If you publish an EQ, everyone can see it with its name, your nickname and your headphone model. A cookie with a random ID lets you edit or delete it from this browser. With the same cookie, we store which published EQs this browser played, liked or reported, so each counts once.</p>
        </div>
      </details>}
    </Modal>}
  </>
}

const root = createRoot(document.getElementById('root')!)
openSessions(library => {
  // Commit before the next IndexedDB request, even on an already populated v1 store.
  flushSync(() => root.render(<App store={{ library }} opening />))
}).then(store => root.render(<App store={store} />))
