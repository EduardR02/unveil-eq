import { expect, test } from 'bun:test'
import { clock, cover, inView } from '../src/motion'

test('a slow illustration sleeps between poses, keeps its beat, and excludes paused time', () => {
  const keep = { requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame, setTimeout, clearTimeout, performance }
  let now = 0, wake = 0, timer: (() => void) | undefined, frame: FrameRequestCallback | undefined
  Object.assign(globalThis, {
    performance: { now: () => now },
    requestAnimationFrame(next: FrameRequestCallback) { frame = next; return 1 },
    cancelAnimationFrame() { frame = undefined },
    setTimeout(run: () => void, delay: number) { timer = run; wake = now + delay; return 1 },
    clearTimeout() { timer = undefined },
  })
  const poses: number[] = []
  const run = clock(t => { poses.push(t); return 50 })
  function step(at: number) {
    now = at
    if (timer && wake <= now) { timer(); timer = undefined }
    const next = frame
    frame = undefined
    next?.(now)
  }
  try {
    run(true)
    step(0)
    expect(frame).toBeUndefined()
    step(25)
    step(57)
    step(100)
    expect(poses).toEqual([0, .057, .1])
    run(false)
    expect(timer).toBeUndefined()
    step(4000)
    run(true)
    step(4010)
    step(4060)
    expect(poses.at(-1)).toBeCloseTo(.15)
    step(4670)
    expect(frame).toBeUndefined() // no catch-up burst
    expect(wake).toBeGreaterThan(4700)
  } finally { Object.assign(globalThis, keep) }
})

test('a visible unfocused window animates, but hidden, covered and offscreen drawings sleep', () => {
  const keep = { window: globalThis.window, document: globalThis.document, IntersectionObserver: globalThis.IntersectionObserver }
  const tab = Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false })
  let see: (entries: { isIntersecting: boolean }[]) => void
  Object.assign(globalThis, { window: tab, document: tab, IntersectionObserver: class {
    constructor(callback: typeof see) { see = callback }
    observe() {} disconnect() {}
  } })
  const events: boolean[] = []
  const leave = inView({} as Element, on => events.push(on))
  try {
    see!([{ isIntersecting: true }])
    tab.dispatchEvent(new Event('blur'))
    expect(events).toEqual([true])
    const a = cover(), b = cover()
    b()
    expect(events).toEqual([true, false])
    a()
    tab.visibilityState = 'hidden'; tab.dispatchEvent(new Event('visibilitychange'))
    tab.dispatchEvent(new Event('focus'))
    see!([{ isIntersecting: false }])
    tab.visibilityState = 'visible'; tab.dispatchEvent(new Event('visibilitychange'))
    expect(events).toEqual([true, false, true, false])
    see!([{ isIntersecting: true }])
    expect(events).toEqual([true, false, true, false, true])
  } finally { leave(); Object.assign(globalThis, keep) }
})
