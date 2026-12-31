import { memo, useCallback, useEffect, useRef } from 'react'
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
export const Ribbon = memo(function Ribbon({ className }: { className?: string }) {
  const box = useRef<HTMLDivElement>(null), sheet = useRef<Sheet | null>(null), wave = useRef<Wave | null>(null)
  const paint = useCallback((next: Sheet) => {
    sheet.current = next
    if (wave.current) wave.current.fit(next)
    else still(next)
  }, [])
  useEffect(() => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)')
    let seen = false, able = true, later = 0, opened: Wave | null = null
    const visible = () => seen && !document.hidden
    function open() {
      opened = openWave(begin, stop)
      able = !!opened
    }
    function begin() {
      const { canvas } = sheet.current!.ctx
      wave.current = opened!
      wave.current.fit(sheet.current!)
      canvas.after(wave.current.canvas)
      canvas.style.visibility = 'hidden'
      wave.current.run(visible())
    }
    function end() {
      clearTimeout(later)
      later = 0
      opened?.close()
      opened = wave.current = null
    }
    function stop() {
      const turning = wave.current
      end()
      if (!turning) return
      const { ctx, width, height } = sheet.current!
      ctx.clearRect(0, 0, width, height)
      still(sheet.current!)
      ctx.canvas.style.visibility = ''
    }
    function sync() {
      if (calm.matches) return stop()
      // Let the page settle first. After a lost context, this tries again when the ribbon next comes into view.
      if (visible() && able && !later) later = window.setTimeout(open, 500)
      wave.current?.run(visible())
    }
    const view = new IntersectionObserver(entries => {
      seen = entries[entries.length - 1].isIntersecting
      sync()
    })
    view.observe(box.current!)
    document.addEventListener('visibilitychange', sync)
    calm.addEventListener('change', sync)
    return () => {
      view.disconnect()
      document.removeEventListener('visibilitychange', sync)
      calm.removeEventListener('change', sync)
      end()
    }
  }, [])
  return <Strands ref={box} className={className} paint={paint} />
})
