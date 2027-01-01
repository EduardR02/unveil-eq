import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { sizeCanvas, watchCanvas } from '../canvas'
import { clock, inView } from '../motion'
import { motionWorker } from '../graphics'
import { fanLayer, type Fan } from './fan'

export type Sheet = { ctx: CanvasRenderingContext2D; width: number; stage: number; height: number; token: (name: string) => string; fan: Fan }

/** A canvas in CSS pixels, as wide as the page, on a stage in its middle. Repaints on a new size or theme, and whenever you call the function it returns. */
export function useSheet(paint: (sheet: Sheet) => void) {
  const canvas = useRef<HTMLCanvasElement>(null), sheet = useRef<Sheet | null>(null), painter = useRef(paint)
  const [moving, setMoving] = useState(false)
  const draw = useCallback((rest?: number | null) => {
    const now = sheet.current
    if (!now) return
    if (rest !== undefined) {
      if (rest === null) now.fan.stop()
      else now.fan.rest(rest)
    }
    now.ctx.clearRect(0, 0, now.width, now.height)
    painter.current(now)
  }, [])
  useLayoutEffect(() => { painter.current = paint; draw() })
  useLayoutEffect(() => {
    const node = canvas.current!, ctx = node.getContext('2d')
    if (!ctx) return
    const fan = fanLayer(node, setMoving)
    let tokens: Record<string, string> = {}
    const token = (name: string) => tokens[name] ??= getComputedStyle(node).getPropertyValue(name).trim()
    function measure() {
      const width = node.clientWidth, height = node.clientHeight
      if (!width || !height) { sheet.current = null; return }
      sizeCanvas(node, width, height)
      ctx!.setTransform(node.width / width, 0, 0, node.height / height, 0, 0)
      sheet.current = { ctx: ctx!, width, stage: node.closest<HTMLElement>('.st-stage')!.clientWidth, height, token, fan }
      draw()
    }
    const stop = watchCanvas(node, measure, node.closest('.st-stage')!)
    const theme = new MutationObserver(() => { tokens = {}; draw() })
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    return () => { stop(); theme.disconnect(); fan.close() }
  }, [draw])
  return [canvas, draw, moving] as const
}

const calm = typeof matchMedia === 'undefined' ? null : matchMedia('(prefers-reduced-motion: reduce)')
const watch = (change: () => void) => { calm?.addEventListener('change', change); return () => calm?.removeEventListener('change', change) }
/** Whether someone asked for less motion, which can change at any time. */
export const useStill = () => useSyncExternalStore(watch, () => !!calm?.matches, () => false)

/** Changing the run starts the story again. A null run doesn't even observe the screen. */
export function useFrames(node: RefObject<Element | null>, frame: (seconds: number) => number, run: unknown, moving: boolean) {
  const latest = useRef(frame)
  useLayoutEffect(() => { latest.current = frame })
  const play = useMemo(() => clock(time => latest.current(time), motionWorker), [run])
  useEffect(() => {
    if (run == null || moving) return
    return inView(node.current!, play)
  }, [play, moving])
}

export const between = (t: number, a: number, b: number) => { const x = Math.min(1, Math.max(0, (t - a) / (b - a))); return Math.min(1, x * x * x * (x * (6 * x - 15) + 10)) }
/** Softer than `between`, so that a pen keeps an even pace. */
export const glide = (t: number, a: number, b: number) => { const x = Math.min(1, Math.max(0, (t - a) / (b - a))); return x * x * (3 - 2 * x) }
export const mix = (a: number, b: number, p: number) => a + (b - a) * p
