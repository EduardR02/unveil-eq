import { useEffect, useRef, useState } from 'react'
import { stages, type Stage } from './session'
import { musicEvents } from './listening'

declare const CLOUD_BUILD: boolean
export const cloud = typeof CLOUD_BUILD !== 'undefined' && CLOUD_BUILD
const disabled = 'eq.noStats', lastSeen = 'eq.lastVisitDay'
export const privacySignal = cloud && (navigator.doNotTrack === '1' || ('globalPrivacyControl' in navigator && !!navigator.globalPrivacyControl))

function allowed() {
  if (!cloud || privacySignal) return false
  try { return !localStorage.getItem(disabled) } catch { return false }
}

// Selection and link counts are actions. Play counts are page reaches, so a
// pause, an EQ switch or a moment of silence can't inflate source usage.
const played = new Set<string>()
let counting = false
export function countMusic(event: string) {
  if (!counting || played.has(event) || !musicEvents.has(event) || !allowed()) return
  if (event.startsWith('play:')) played.add(event)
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
      const bit = 1 << (stages.indexOf(stage) - 1)
      pending |= bit & ~reached
      reached |= bit
    },
    stop() {
      counting = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
    },
  }
}

export function useTraffic(stage: Stage) {
  const [enabled, setEnabled] = useState(allowed)
  const counter = useRef<Counter | undefined>(undefined)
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
      } else localStorage.removeItem(disabled)
    } catch { setEnabled(false); return }
    setEnabled(!enabled)
  }
  return { enabled, toggle, privacySignal }
}
