import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { stages, type Session, type Stage } from './session'
import { musicEvents } from './listening'
import { activityDelta, startSource, type Action, type ActivityHistory } from './activity'

declare const CLOUD_BUILD: boolean
export const cloud = typeof CLOUD_BUILD !== 'undefined' && CLOUD_BUILD
const disabled = 'eq.noStats', lastSeen = 'eq.lastVisitDay', historyKey = 'eq.activityDays'
export const privacySignal = cloud && (navigator.doNotTrack === '1' || ('globalPrivacyControl' in navigator && !!navigator.globalPrivacyControl))

function allowed() {
  if (!cloud || privacySignal) return false
  try { return !localStorage.getItem(disabled) } catch { return false }
}

// Selection and link counts are actions. Play counts are page reaches, so a
// pause, an EQ switch or a moment of silence can't inflate source usage.
const played = new Set<string>()
const started = new WeakSet<number[]>()
let active: Session | undefined
let counting = false
const screen = ['open', 'see_sweep', 'see_balance', 'see_fine_tune', 'see_compare', 'see_export'] as const

export function countAction(action: Action) {
  if (!counting || !allowed()) return
  // Capture the category before another tab's storage lock can delay the write.
  const source = active && startSource(started, active, action)
  function increment() {
    // Recheck after waiting for another tab, including a concurrent opt-out.
    if (!counting || !allowed()) return
    try {
      const stored = localStorage.getItem(historyKey)
      const seen: ActivityHistory = stored ? JSON.parse(stored) : {}
      const changes = activityDelta(seen, new Date().toISOString().slice(0, 10), action, source)
      if (changes.some(([, reach]) => reach)) localStorage.setItem(historyKey, JSON.stringify(seen))
      void fetch('/api/activity', {
        method: 'POST', credentials: 'omit', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes),
      }).catch(() => { /* Best effort; never retry an increment. */ })
    } catch { /* Storage may be unavailable or full. */ }
  }
  // Serialize just the local read/modify/write, not the network request.
  if (navigator.locks) void navigator.locks.request(historyKey, increment).catch(() => {})
  else increment()
}
export function countMusic(event: string) {
  if (!counting || !musicEvents.has(event) || !allowed()) return
  if (event === 'play:file' || event === 'play:tab') {
    countAction(event === 'play:file' ? 'play_file' : 'play_tab')
    if (played.has(event)) return
    played.add(event)
  }
  void fetch('/api/music', {
    method: 'POST', credentials: 'omit', keepalive: true, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(event),
  }).catch(() => { /* Statistics never interrupt listening. */ })
}

type Counter = { enter(stage: Stage): void; stop(): void }

function start(): Counter {
  const today = new Date().toISOString().slice(0, 10)
  const first = localStorage.getItem(lastSeen) !== today
  if (first) localStorage.setItem(lastSeen, today)
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  const visit = first || navigation?.type === 'navigate'
  let last = performance.now(), reached = 0, pending = 0
  function send(browser: number, visit: number, view: number, seconds: number) {
    if (!allowed()) { pending = 0; return }
    void fetch('/api/visit', {
      method: 'POST', credentials: 'omit', keepalive: true, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([browser, visit, view, seconds, pending]),
    }).catch(() => { /* Statistics never interrupt listening. */ })
    pending = 0
  }
  send(+first, +visit, 1, 0)
  counting = true
  countAction('open')
  function flush() {
    const now = performance.now()
    const seconds = Math.min(120, Math.round((now - last) / 1000))
    last = now
    if (pending || seconds > 0) send(0, 0, 0, seconds)
  }
  let timer: number | undefined
  function visibility() {
    if (document.hidden) {
      clearInterval(timer)
      flush()
    } else {
      last = performance.now()
      timer = window.setInterval(flush, 90000)
    }
  }
  if (!document.hidden) visibility()
  document.addEventListener('visibilitychange', visibility)
  return {
    enter(stage: Stage) {
      if (stage === 'Start') return
      const index = stages.indexOf(stage)
      const bit = 1 << (index - 1)
      countAction(screen[index])
      if (reached & bit) return
      pending |= bit
      reached |= bit
    },
    stop() {
      counting = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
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
    function sync(event: StorageEvent) { if (event.key === disabled && event.newValue) setEnabled(false) }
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
        localStorage.setItem(disabled, '1')
        localStorage.removeItem(lastSeen)
        localStorage.removeItem(historyKey)
      } else localStorage.removeItem(disabled)
    } catch { setEnabled(false); return }
    setEnabled(!enabled)
  }
  return { enabled, toggle, privacySignal }
}
