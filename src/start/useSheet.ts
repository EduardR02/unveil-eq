import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react'

export type Sheet = { ctx: CanvasRenderingContext2D; width: number; stage: number; height: number; token: (name: string) => string }

/** A canvas in CSS pixels, as wide as the page, on a stage in its middle. Repaints on a new size or theme, and whenever you call the function it returns. */
export function useSheet(paint: (sheet: Sheet) => void) {
  const canvas = useRef<HTMLCanvasElement>(null), sheet = useRef<Sheet | null>(null), painter = useRef(paint)
  const draw = useCallback(() => {
    const now = sheet.current
    if (!now) return
    now.ctx.clearRect(0, 0, now.width, now.height)
    painter.current(now)
  }, [])
  useLayoutEffect(() => { painter.current = paint; draw() })
  useLayoutEffect(() => {
    const node = canvas.current!, ctx = node.getContext('2d')
    if (!ctx) return
    let tokens: Record<string, string> = {}
    const token = (name: string) => tokens[name] ??= getComputedStyle(node).getPropertyValue(name).trim()
    function measure() {
      const width = node.clientWidth, height = node.clientHeight
      if (!width || !height) { sheet.current = null; return }
      const scale = Math.min(3, Math.max(2, devicePixelRatio)), w = Math.round(width * scale), h = Math.round(height * scale)
      if (node.width !== w) node.width = w
      if (node.height !== h) node.height = h
      ctx!.setTransform(w / width, 0, 0, h / height, 0, 0)
      sheet.current = { ctx: ctx!, width, stage: node.closest<HTMLElement>('.st-stage')!.clientWidth, height, token }
      draw()
    }
    const size = new ResizeObserver(measure)
    size.observe(node)
    size.observe(node.closest('.st-stage')!)
    const theme = new MutationObserver(() => { tokens = {}; draw() })
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    measure()
    return () => { size.disconnect(); theme.disconnect() }
  }, [draw])
  return [canvas, draw] as const
}

const calm = typeof matchMedia === 'undefined' ? null : matchMedia('(prefers-reduced-motion: reduce)')
const watch = (change: () => void) => { calm?.addEventListener('change', change); return () => calm?.removeEventListener('change', change) }
/** Whether someone asked for less motion, which can change at any time. */
export const useStill = () => useSyncExternalStore(watch, () => !!calm?.matches, () => false)

/** Calls `frame` with seconds since the start until it returns false. Waits while the tab is hidden or `node` is off
 * the screen. `run` changes to start again. */
export function useFrames(node: RefObject<Element | null>, frame: (seconds: number) => boolean, run: unknown) {
  const latest = useRef(frame)
  useLayoutEffect(() => { latest.current = frame })
  useEffect(() => {
    let id = 0, last = 0, time = 0, going = true
    function next(now: number) {
      // After a break it goes on where it stopped.
      time += last ? Math.min(0.1, (now - last) / 1000) : 0
      last = now
      going = latest.current(time)
      id = going ? requestAnimationFrame(next) : 0
    }
    const screen = new IntersectionObserver(entries => {
      if (!entries.at(-1)!.isIntersecting) { cancelAnimationFrame(id); id = last = 0 }
      else if (going && !id) id = requestAnimationFrame(next)
    })
    screen.observe(node.current!)
    id = requestAnimationFrame(next)
    return () => { screen.disconnect(); cancelAnimationFrame(id) }
  }, [run])
}

export const between = (t: number, a: number, b: number) => { const x = Math.min(1, Math.max(0, (t - a) / (b - a))); return x * x * x * (x * (6 * x - 15) + 10) }
/** Softer than `between`, so that a pen keeps an even pace. */
export const glide = (t: number, a: number, b: number) => { const x = Math.min(1, Math.max(0, (t - a) / (b - a))); return x * x * (3 - 2 * x) }
export const mix = (a: number, b: number, p: number) => a + (b - a) * p
