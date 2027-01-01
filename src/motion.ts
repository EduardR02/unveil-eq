// Active time, not wall time. One owner per illustration; a paused clock owns no timer or frame.
// A tick returns the delay to its next pose (ms): 0 for the next frame of the screen, or Infinity for a finished scene.
export const fluid = 1000 / 60, drift = 1000 / 20
export function clock(tick: (seconds: number) => number, alarm?: () => Worker | null) {
  let frame = 0, timer = 0, last = -1, due = 0, seconds = 0, running = false
  let sleeper: Worker | null | undefined
  function wake() { frame = requestAnimationFrame(next) }
  function next(now: number) {
    if (last >= 0) seconds += (now - last) / 1000
    last = now
    const interval = tick(seconds)
    if (!running || interval === Infinity) return
    // Keep the original beat through fractional refresh intervals. Never replay a missed frame.
    due = (due && now - due < interval ? due : now) + interval
    const wait = due - performance.now() - 5
    if (wait < 4) return wake()
    // Chained page timers can be delayed by seconds on a busy renderer. During a narrated
    // drawing let the worker wake us at the deadline, without requesting intervening frames.
    if (alarm && sleeper === undefined) {
      sleeper = alarm()
      if (sleeper) {
        sleeper.onmessage = e => { if (e.data === 'wake') wake() }
        sleeper.onerror = () => { sleeper?.terminate(); sleeper = null; wake() }
      }
    }
    if (sleeper) sleeper.postMessage(Date.now() + wait)
    else timer = setTimeout(wake, wait)
  }
  return (on: boolean) => {
    if (on === running) return
    running = on
    if (on) wake()
    else {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      sleeper?.terminate()
      sleeper = undefined
      due = 0
      last = -1
    }
  }
}

const views = new Set<() => void>()
let covers = 0
function sync() { for (const update of views) update() }

/** Each modal blocks everything beneath it, including other dialogs. */
export function cover() {
  if (++covers === 1) sync()
  return () => { if (!--covers) sync() }
}

/**
 * A visible window can be beside another app. Only the tab, viewport and dialogs matter. Once `share` of the node has been
 * in the viewport, any part of it will do.
 */
export function inView(node: Element, change: (visible: boolean) => void, share = 0) {
  let seen = false, active = false, entered = !share
  function update() {
    const next = seen && !covers && document.visibilityState === 'visible'
    if (active !== next) change(active = next)
  }
  const view = new IntersectionObserver(entries => {
    const last = entries.at(-1)!
    entered ||= last.intersectionRatio >= share
    seen = last.isIntersecting && entered
    update()
  }, { threshold: share ? [0, share] : 0 })
  view.observe(node)
  views.add(update)
  if (views.size === 1) document.addEventListener('visibilitychange', sync)
  return () => {
    view.disconnect()
    views.delete(update)
    if (!views.size) document.removeEventListener('visibilitychange', sync)
    if (active) change(false)
  }
}
