import { memo, useCallback, useLayoutEffect, useRef } from 'react'
import { sizeCanvas } from './canvas'
import { inView } from './motion'
import { colorStops, fine, gaps, strand, strong } from './ribbonShape'
import { colors, openLayer, type Layer, type Picture } from './graphics'
import { Strands, type Sheet } from './Strands'

const strands = Array.from({ length: gaps + 1 }, (_, i) => {
  const { points: [x, y, ...curves], alpha } = strand(i / gaps)
  return { width: i % (gaps / 2) ? fine : strong, alpha, d: `M ${x} ${y} C ${curves.join(' ')}` }
})

function still({ ctx, width, height, left, axis, token }: Sheet) {
  const place = new DOMMatrix([axis / 1000, 0, 0, height / 200, left, 0])
  ctx.strokeStyle = '#000'
  for (const { d, width, alpha } of strands) {
    const line = new Path2D()
    line.addPath(new Path2D(d), place)
    // Three strokes over each other fade out to the sides like the moving lines do.
    for (let i = 0; i < 3; i++) {
      ctx.lineWidth = 2 * width * Math.acos((2 * i + 1) / 3 - 1) / Math.PI
      ctx.globalAlpha = alpha / 3 / (1 - alpha * i / 3)
      ctx.stroke(line)
    }
  }
  // Then color the lines where they are.
  const color = ctx.createLinearGradient(left - axis * 0.64, 0, left + axis * 1.64, 0)
  colorStops.forEach((x, i) => color.addColorStop((x + 640) / 2280, token(`--r${i + 1}`)))
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = color
  ctx.fillRect(0, 0, width, height)
  ctx.globalCompositeOperation = 'source-over'
}

function picture({ ctx, width, height, left, axis, scale, token }: Sheet): Picture {
  return { kind: 'wave', width, height, left, axis, scale, colors: colors(ctx, colorStops.map((_, i) => token('--r' + (i + 1)))) }
}

/** Turns slowly while it can be seen. Without WebGL or with reduced motion it is a still drawing. */
export const Ribbon = memo(function Ribbon({ className, defer = false }: { className?: string; defer?: boolean }) {
  const box = useRef<HTMLDivElement>(null), sheet = useRef<Sheet | null>(null), wave = useRef<Layer | null>(null)
  const delay = useRef<(defer: boolean) => void>(null)
  const paint = useCallback((next: Sheet) => {
    sheet.current = next
    if (!next.ctx.canvas.hidden) still(next)
    wave.current?.fit(picture(next))
  }, [])
  useLayoutEffect(() => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)')
    let later = 0, seen = false, blocked = defer
    function fallback() {
      wave.current = null
      const { ctx, width, height, scale } = sheet.current!
      if (!ctx.canvas.hidden) return
      sizeCanvas(ctx.canvas, width, height, scale)
      ctx.setTransform(ctx.canvas.width / width, 0, 0, ctx.canvas.height / height, 0, 0)
      still(sheet.current!)
      ctx.canvas.hidden = false
    }
    function open() {
      const current = sheet.current
      if (!current || !seen || blocked || calm.matches) return
      const node = current.ctx.canvas
      wave.current = openLayer(node, picture(current), 0, () => {
        node.hidden = true
        node.width = node.height = 1
      }, fallback)
    }
    function sync() {
      clearTimeout(later)
      // Never compile during playback. An existing surface can keep drifting without a main-thread tick.
      const on = seen && !calm.matches
      if (wave.current) {
        if (calm.matches || ((!on || blocked) && !sheet.current!.ctx.canvas.hidden)) {
          wave.current.close()
          fallback()
        } else wave.current.run(on)
      } else if (on && !blocked) later = window.setTimeout(open, 500)
    }
    delay.current = value => { blocked = value; sync() }
    const leave = inView(box.current!, visible => { seen = visible; sync() })
    calm.addEventListener('change', sync)
    return () => {
      leave()
      calm.removeEventListener('change', sync)
      clearTimeout(later)
      wave.current?.close()
      wave.current = null
    }
  }, [])
  useLayoutEffect(() => delay.current?.(defer), [defer])
  return <Strands ref={box} className={className} paint={paint} />
})
