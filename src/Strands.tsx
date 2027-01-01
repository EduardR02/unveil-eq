import { useCallback, useLayoutEffect, useRef, type Ref } from 'react'
import { density, sizeCanvas, watchCanvas } from './canvas'

export type Sheet = {
  ctx: CanvasRenderingContext2D
  /** Drawing area in CSS pixels. The axis is centered in it and starts at `left`. */
  width: number; height: number; left: number; axis: number; scale: number
  /** Read a theme token. */
  token: (name: string) => string
}

/** A bundle of fine lines on a canvas. It draws when its painter, size, pixel density or theme changes, and is idle otherwise. */
export function Strands({ className = '', paint, ref }: { className?: string; paint: (sheet: Sheet) => void; ref?: Ref<HTMLDivElement> }) {
  const canvas = useRef<HTMLCanvasElement>(null), ruler = useRef<HTMLElement>(null)
  const painter = useRef(paint), sheet = useRef<Sheet | null>(null)
  const draw = useCallback(() => {
    const current = sheet.current
    if (!current) return
    if (!current.ctx.canvas.hidden) current.ctx.clearRect(0, 0, current.width, current.height)
    painter.current(current)
  }, [])
  // Paint in the commit that changed the value, so the lines never trail what they show.
  useLayoutEffect(() => { painter.current = paint; draw() }, [paint, draw])
  useLayoutEffect(() => {
    const node = canvas.current!, axis = ruler.current!
    const ctx = node.getContext('2d')
    if (!ctx) return
    let tokens: Record<string, string> = {}
    function token(name: string) { return tokens[name] ??= getComputedStyle(node).getPropertyValue(name).trim() }
    function measure() {
      const width = box.clientWidth, height = box.clientHeight
      if (!width || !height) { sheet.current = null; return }
      const scale = density(width, height, devicePixelRatio < 2 ? devicePixelRatio * 2 : devicePixelRatio)
      if (!node.hidden) {
        sizeCanvas(node, width, height, scale)
        ctx!.setTransform(node.width / width, 0, 0, node.height / height, 0, 0)
      }
      sheet.current = { ctx: ctx!, width, height, left: (width - axis.offsetWidth) / 2, axis: axis.offsetWidth, scale, token }
      draw()
    }
    const box = node.parentElement!
    const stop = watchCanvas(box, measure, axis)
    const theme = new MutationObserver(() => { tokens = {}; draw() })
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    return () => { stop(); theme.disconnect() }
  }, [draw])
  return <div className={`ribbon ${className}`} aria-hidden ref={ref}><canvas ref={canvas} /><span className="ribbon-axis" ref={ruler} /></div>
}
