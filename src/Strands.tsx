import { useCallback, useLayoutEffect, useRef, type Ref } from 'react'

export type Sheet = {
  ctx: CanvasRenderingContext2D
  /** Drawing area in CSS pixels. The axis is centered in it and starts at `left`. */
  width: number; height: number; left: number; axis: number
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
    current.ctx.clearRect(0, 0, current.width, current.height)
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
      const width = node.clientWidth, height = node.clientHeight
      if (!width || !height) { sheet.current = null; return }
      // Hairlines need more than one sample per pixel, so ordinary screens get twice their own density.
      const scale = devicePixelRatio < 2 ? devicePixelRatio * 2 : Math.min(devicePixelRatio, 3)
      const w = Math.round(width * scale), h = Math.round(height * scale)
      if (node.width !== w) node.width = w
      if (node.height !== h) node.height = h
      ctx!.setTransform(w / width, 0, 0, h / height, 0, 0)
      sheet.current = { ctx: ctx!, width, height, left: (width - axis.offsetWidth) / 2, axis: axis.offsetWidth, token }
      draw()
    }
    const size = new ResizeObserver(measure)
    // Observing device pixels also catches a move to a denser screen or a zoom. Safari only offers the CSS box.
    try { size.observe(node, { box: 'device-pixel-content-box' }) } catch { size.observe(node) }
    size.observe(axis)
    window.addEventListener('resize', measure)
    const theme = new MutationObserver(() => { tokens = {}; draw() })
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    measure()
    return () => {
      size.disconnect()
      theme.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [draw])
  return <div className={`ribbon ${className}`} aria-hidden ref={ref}><canvas ref={canvas} /><span className="ribbon-axis" ref={ruler} /></div>
}
