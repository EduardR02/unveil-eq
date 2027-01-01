import { memo, useCallback, useLayoutEffect, useRef } from 'react'
import { sizeCanvas } from './canvas'
import { inView } from './motion'
import { colorStops, fine, gaps, strand, strong } from './ribbonShape'
import { openWave, type Wave } from './ribbonWave'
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

/** Turns slowly while it can be seen. Without WebGL or with reduced motion it is a still drawing. */
export const Ribbon = memo(function Ribbon({ className, paused = false }: { className?: string; paused?: boolean }) {
  const box = useRef<HTMLDivElement>(null), sheet = useRef<Sheet | null>(null), wave = useRef<Wave | null>(null)
  const paint = useCallback((next: Sheet) => {
    sheet.current = next
    if (wave.current) wave.current.fit(next)
    else still(next)
  }, [])
  const pause = useRef<(paused: boolean) => void>(null)
  useLayoutEffect(() => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)')
    let seen = false, blocked = paused, later = 0, opening: Wave | null = null
    function open() {
      later = 0
      if (!seen || blocked || calm.matches || !sheet.current) return
      opening = openWave(() => {
        const current = sheet.current!, node = current.ctx.canvas
        wave.current = opening!
        opening = null
        wave.current.fit(current)
        node.after(wave.current.canvas)
        node.hidden = true
        node.width = node.height = 1
        wave.current.run(true)
      }, stop)
    }
    function cancel() {
      clearTimeout(later)
      opening?.close()
      opening = null
    }
    function stop() {
      cancel()
      if (!wave.current) return
      wave.current.close()
      wave.current = null
      const current = sheet.current!, { ctx, width, height, scale } = current
      sizeCanvas(ctx.canvas, width, height, scale)
      ctx.setTransform(ctx.canvas.width / width, 0, 0, ctx.canvas.height / height, 0, 0)
      still(current)
      ctx.canvas.hidden = false
    }
    function sync() {
      if (calm.matches) return stop()
      const on = seen && !blocked
      if (!on) cancel()
      if (wave.current) wave.current.run(on)
      else if (on) later = window.setTimeout(open, 500)
    }
    pause.current = value => { blocked = value; sync() }
    const leave = inView(box.current!, visible => { seen = visible; sync() })
    calm.addEventListener('change', sync)
    return () => {
      leave()
      calm.removeEventListener('change', sync)
      cancel()
      wave.current?.close()
      wave.current = null
    }
  }, [])
  useLayoutEffect(() => pause.current?.(paused), [paused])
  return <Strands ref={box} className={className} paint={paint} />
})
