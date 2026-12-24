import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { player, stages, type Session, type Stage } from './session'
import { musicEvents } from './listening'
import { canCaptureTab, type TabCaptureNavigator } from './liveMatch'
import { activityDelta, startSource, type Action, type ActivityHistory, type BatchedActivity, type Increment, type Metric } from './activity'
import { normalizeReferrer, type TelemetryContext, type TelemetryPayload } from './telemetry'

declare const CLOUD_BUILD: boolean
export const cloud = typeof CLOUD_BUILD !== 'undefined' && CLOUD_BUILD
// The hosted app also opens at /eq/…. A local copy can be in any folder.
export const assets = cloud ? '/' : './'
const disabled = 'eq.noStats', lastSeen = 'eq.lastVisitDay', historyKey = 'eq.activityDays'
export const privacySignal = cloud && (navigator.doNotTrack === '1' || ('globalPrivacyControl' in navigator && !!navigator.globalPrivacyControl))

export const INITIAL_FLUSH_MS = 4_000
export const PERIODIC_FLUSH_MS = 300_000
export const VISIBILITY_COOLDOWN_MS = 30_000
export const IDLE_TIMEOUT_MS = 300_000
const MAX_FLUSH_SECONDS = 600
const MAX_BATCH_COUNT = 1000

function allowed() {
  if (!cloud || privacySignal) return false
  try { return !localStorage.getItem(disabled) } catch { return false }
}

export function detectContext(
  nav: TabCaptureNavigator = navigator,
  win: Pick<Window, 'matchMedia' | 'innerWidth' | 'location'> = window,
  referrerRaw: string = typeof document !== 'undefined' ? document.referrer : '',
): TelemetryContext {
  const ua = nav.userAgent || ''
  const ipadDesktopUa = (nav.maxTouchPoints ?? 0) > 1 && /Macintosh/i.test(ua)
  const mobileUa = !!nav.userAgentData?.mobile || ipadDesktopUa || /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(ua)
  const coarseNoHover = typeof win.matchMedia === 'function' && win.matchMedia('(hover: none) and (pointer: coarse)').matches
  const coarseNarrow = typeof win.matchMedia === 'function' && win.matchMedia('(pointer: coarse)').matches && win.innerWidth <= 1024
  const device: 'mobile' | 'desktop' = mobileUa || coarseNoHover || coarseNarrow ? 'mobile' : 'desktop'
  const tabAudio = device === 'desktop' && canCaptureTab(nav)
  const referrer = normalizeReferrer(referrerRaw, win.location?.origin ?? '')
  return { device, tabAudio, referrer }
}

export type TelemetryBatcher = {
  addVisit(browser: number, visit: number, view: number): void
  addStage(bit: number): void
  addActivity(changes: Increment[]): void
  addMusic(event: string): void
  setContext(context: TelemetryContext): void
  touch(): void
  onVisibility(hidden: boolean): void
  onPageHide(): void
  flush(force?: boolean): boolean
  clear(): void
}

export function createTelemetryBatcher(options: {
  send: (payload: TelemetryPayload) => void
  canSend?: () => boolean
  now?: () => number
  hidden?: boolean
  isActive?: () => boolean
  idleTimeoutMs?: number
}): TelemetryBatcher {
  const canSend = options.canSend ?? (() => true)
  const now = options.now ?? (() => performance.now())
  const idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS
  let browser = 0, visit = 0, view = 0, stagesMask = 0, reached = 0
  let elapsedMs = 0
  let hidden = !!options.hidden
  const startedAt = now()
  let visibleSince: number | null = hidden ? null : startedAt
  let lastActivity = startedAt
  let lastFlush = -Infinity
  let context: TelemetryContext | undefined
  const activity = new Map<Metric, [number, number, number]>()
  const music = new Map<string, number>()

  function harvest(at: number) {
    if (visibleSince === null) return
    if (options.isActive?.()) {
      elapsedMs += Math.max(0, at - visibleSince)
      visibleSince = at
      lastActivity = at
      return
    }
    if (at - lastActivity >= idleTimeoutMs) {
      const idleAt = Math.min(at, lastActivity + idleTimeoutMs)
      elapsedMs += Math.max(0, idleAt - visibleSince)
      visibleSince = null
      return
    }
    elapsedMs += Math.max(0, at - visibleSince)
    visibleSince = at
  }

  function touch() {
    const at = now()
    if (!hidden) {
      harvest(at)
      if (visibleSince === null) visibleSince = at
    }
    lastActivity = at
  }

  function clear() {
    browser = visit = view = stagesMask = 0
    elapsedMs = 0
    context = undefined
    activity.clear()
    music.clear()
  }

  function hasHighValue() {
    return view > 0 || stagesMask > 0 || activity.size > 0 || music.size > 0
  }

  function flush(force = false): boolean {
    if (!canSend()) {
      clear()
      return false
    }
    const at = now()
    harvest(at)
    const seconds = Math.min(MAX_FLUSH_SECONDS, Math.floor(elapsedMs / 1000))
    const dirty = hasHighValue()
    if (!dirty && seconds <= 0) return false
    if (!force && !dirty && at - lastFlush < VISIBILITY_COOLDOWN_MS) return false

    const payload: TelemetryPayload = {}
    if (view || seconds > 0 || stagesMask) {
      payload.visit = [browser, visit, view, seconds, stagesMask]
      if (context) {
        payload.context = context
        context = undefined
      }
      browser = visit = view = stagesMask = 0
      elapsedMs = seconds >= MAX_FLUSH_SECONDS ? 0 : Math.max(0, elapsedMs - seconds * 1000)
    }
    if (activity.size) {
      const rows: BatchedActivity[] = []
      for (const [metric, [actions, browsers, firsts]] of activity) {
        rows.push([metric, actions, browsers, firsts])
      }
      payload.activity = rows
      activity.clear()
    }
    if (music.size) {
      payload.music = [...music.entries()]
      music.clear()
    }
    lastFlush = at
    options.send(payload)
    return true
  }

  return {
    addVisit(b: number, v: number, vw: number) {
      browser = Math.min(1, browser + b)
      visit = Math.min(1, visit + v)
      view = Math.min(1, view + vw)
    },
    addStage(bit: number) {
      touch()
      if (reached & bit) return
      reached |= bit
      stagesMask |= bit
    },
    addActivity(changes: Increment[]) {
      touch()
      // Check before mutating so an action and its start_* rollups stay in one flush.
      const overflow = changes.some(([metric, reach]) => {
        const entry = activity.get(metric)
        if (!entry) return false
        return entry[0] + 1 > MAX_BATCH_COUNT || entry[1] + (reach > 0 ? 1 : 0) > 2 || entry[2] + (reach === 2 ? 1 : 0) > 1
      })
      if (overflow) flush(true)
      let atLimit = false
      for (const [metric, reach] of changes) {
        const entry = activity.get(metric)
        const b = reach > 0 ? 1 : 0
        const f = reach === 2 ? 1 : 0
        if (entry) {
          entry[0] += 1
          entry[1] += b
          entry[2] += f
          if (entry[0] >= MAX_BATCH_COUNT) atLimit = true
        } else {
          activity.set(metric, [1, b, f])
        }
      }
      if (atLimit) flush(true)
    },
    addMusic(event: string) {
      touch()
      const next = (music.get(event) ?? 0) + 1
      if (next > MAX_BATCH_COUNT) {
        flush(true)
        music.set(event, 1)
      } else {
        music.set(event, next)
        if (next >= MAX_BATCH_COUNT) flush(true)
      }
    },
    setContext(value: TelemetryContext) {
      context = value
    },
    touch,
    onVisibility(nextHidden: boolean) {
      const at = now()
      hidden = nextHidden
      if (nextHidden) {
        harvest(at)
        visibleSince = null
        flush(false)
      } else {
        visibleSince = at
        lastActivity = at
      }
    },
    onPageHide() {
      const at = now()
      hidden = true
      harvest(at)
      visibleSince = null
      flush(true)
    },
    flush,
    clear,
  }
}

// Selection and link counts are actions. Play counts are page reaches, so a
// pause, an EQ switch or a moment of silence can't inflate source usage.
const played = new Set<string>()
const started = new WeakSet<number[]>()
let active: Session | undefined
let batcher: TelemetryBatcher | undefined
let unloading = false
const screen = ['open', 'see_sweep', 'see_balance', 'see_fine_tune', 'see_compare', 'see_export'] as const

export function countAction(action: Action) {
  if (!batcher || unloading || !allowed()) return
  // Capture the category before another tab's storage lock can delay the write.
  const source = active && startSource(started, active, action)
  const target = batcher
  function increment() {
    // Recheck after waiting for another tab, including a concurrent opt-out or unload.
    if (batcher !== target || unloading || !allowed()) return
    try {
      const stored = localStorage.getItem(historyKey)
      const seen: ActivityHistory = stored ? JSON.parse(stored) : {}
      const changes = activityDelta(seen, new Date().toISOString().slice(0, 10), action, source)
      if (changes.some(([, reach]) => reach)) localStorage.setItem(historyKey, JSON.stringify(seen))
      target.addActivity(changes)
      // If the tab hid while waiting on the lock, flush immediately so actions aren't stranded.
      if (document.hidden) target.flush(true)
    } catch { /* Storage may be unavailable or full. */ }
  }
  // Serialize just the local read/modify/write, not the network request.
  if (navigator.locks) void navigator.locks.request(historyKey, increment).catch(() => {})
  else increment()
}

export function countMusic(event: string) {
  if (!batcher || unloading || !musicEvents.has(event) || !allowed()) return
  if (event === 'play:file' || event === 'play:tab') {
    countAction(event === 'play:file' ? 'play_file' : 'play_tab')
    if (played.has(event)) return
    played.add(event)
  }
  batcher.addMusic(event)
}

type Counter = { enter(stage: Stage): void; clear(): void; stop(): void }

const interactionEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const

function start(): Counter {
  const today = new Date().toISOString().slice(0, 10)
  const first = localStorage.getItem(lastSeen) !== today
  if (first) localStorage.setItem(lastSeen, today)
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  const visit = first || navigation?.type === 'navigate'
  unloading = false
  const queue = createTelemetryBatcher({
    canSend: allowed,
    hidden: document.hidden,
    isActive: () => player.playing,
    send(payload) {
      void fetch('/api/telemetry', {
        method: 'POST', credentials: 'omit', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => { /* Statistics never interrupt listening. */ })
    },
  })
  queue.addVisit(+first, +visit, 1)
  if (visit) queue.setContext(detectContext())
  batcher = queue
  countAction('open')

  let initialTimer: number | undefined = window.setTimeout(() => {
    initialTimer = undefined
    queue.flush(true)
  }, INITIAL_FLUSH_MS)
  let periodicTimer: number | undefined
  let lastTouch = -Infinity

  function startPeriodic() {
    clearInterval(periodicTimer)
    periodicTimer = window.setInterval(() => { queue.flush(true) }, PERIODIC_FLUSH_MS)
  }
  function onInteract() {
    const now = performance.now()
    if (now - lastTouch < 1000) return
    lastTouch = now
    queue.touch()
  }
  function visibility() {
    if (document.hidden) {
      clearInterval(periodicTimer)
      periodicTimer = undefined
      if (initialTimer !== undefined) {
        clearTimeout(initialTimer)
        initialTimer = undefined
      }
      queue.onVisibility(true)
    } else {
      unloading = false
      queue.onVisibility(false)
      startPeriodic()
    }
  }
  function pageHide() {
    unloading = true
    clearTimeout(initialTimer)
    initialTimer = undefined
    clearInterval(periodicTimer)
    periodicTimer = undefined
    queue.onPageHide()
  }
  function pageShow(event: PageTransitionEvent) {
    unloading = false
    if (event.persisted && !document.hidden) {
      queue.onVisibility(false)
      startPeriodic()
    }
  }
  if (!document.hidden) startPeriodic()
  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('pagehide', pageHide)
  window.addEventListener('pageshow', pageShow)
  for (const type of interactionEvents) window.addEventListener(type, onInteract, { passive: true })
  return {
    enter(stage: Stage) {
      if (stage === 'Start') return
      const index = stages.indexOf(stage)
      countAction(screen[index])
      queue.addStage(1 << (index - 1))
    },
    clear() {
      if (batcher === queue) batcher = undefined
      unloading = false
      clearTimeout(initialTimer)
      initialTimer = undefined
      clearInterval(periodicTimer)
      periodicTimer = undefined
      queue.clear()
    },
    stop() {
      if (batcher === queue) batcher = undefined
      unloading = false
      clearTimeout(initialTimer)
      initialTimer = undefined
      clearInterval(periodicTimer)
      periodicTimer = undefined
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', pageHide)
      window.removeEventListener('pageshow', pageShow)
      for (const type of interactionEvents) window.removeEventListener(type, onInteract)
      queue.clear()
    },
  }
}

export function useTraffic(stage: Stage, session: Session) {
  const [enabled, setEnabled] = useState(allowed)
  const counter = useRef<Counter | undefined>(undefined)
  useLayoutEffect(() => {
    if (!enabled || stage === 'Start') return
    active = session
    return () => { active = undefined }
  }, [enabled, stage, session])
  useEffect(() => {
    if (!enabled) return
    try { counter.current = start() } catch { setEnabled(false); return }
    function sync(event: StorageEvent) {
      if (event.key === disabled && event.newValue) {
        counter.current?.clear()
        setEnabled(false)
      }
    }
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener('storage', sync)
      counter.current?.stop()
      counter.current = undefined
    }
  }, [enabled])
  useEffect(() => { counter.current?.enter(stage) }, [stage, enabled])
  function toggle() {
    try {
      if (enabled) {
        counter.current?.clear()
        localStorage.setItem(disabled, '1')
        localStorage.removeItem(lastSeen)
        localStorage.removeItem(historyKey)
      } else localStorage.removeItem(disabled)
    } catch { setEnabled(false); return }
    setEnabled(!enabled)
  }
  return { enabled, toggle, privacySignal }
}
