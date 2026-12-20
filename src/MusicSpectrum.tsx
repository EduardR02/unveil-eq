import { memo, useEffect, useRef } from 'react'
import { player } from './session'
import { spectrumBands } from './spectrumBands'

function animate(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx || !player.playingMusic) return
  const source = player.watchSpectrum()
  const left = new Float32Array(source.fftSize / 2), right = new Float32Array(left.length)
  const { levels, update } = spectrumBands(source.sampleRate, source.fftSize)
  const { width, height } = canvas, step = width / (levels.length - 1)
  const fill = ctx.createLinearGradient(0, 0, 0, height)
  fill.addColorStop(0, 'rgba(204, 222, 235, .29)')
  fill.addColorStop(.6, 'rgba(167, 193, 214, .18)')
  fill.addColorStop(1, 'rgba(141, 168, 189, .05)')
  ctx.fillStyle = fill

  const interval = 1000 / 60
  let next = 0, previous = 0
  const draw = (now: number) => {
    frame = requestAnimationFrame(draw)
    if (now + .5 < next) return
    // Keep the deadline on its original cadence across fractional refresh
    // intervals, but don't try to replay missed frames after a stall.
    next = (now - next >= interval ? now : next) + interval
    const elapsed = previous ? now - previous : interval
    previous = now
    ctx.clearRect(0, 0, width, height)
    if (!source.read(left, right)) {
      levels.fill(0)
      return
    }
    update(left, right, elapsed)
    ctx.beginPath()
    ctx.moveTo(0, height)
    for (let i = 0; i < levels.length; i++) ctx.lineTo(i * step, (1 - levels[i]) * height)
    ctx.lineTo(width, height)
    ctx.fill()
  }

  let frame = requestAnimationFrame(draw)
  return () => {
    cancelAnimationFrame(frame)
    source.close()
    ctx.clearRect(0, 0, width, height)
  }
}

export const MusicSpectrum = memo(function MusicSpectrum() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    let visible = false, stop: (() => void) | undefined
    function sync() {
      if (visible && !document.hidden) stop ??= animate(canvas)
      else {
        stop?.()
        stop = undefined
      }
    }
    // Also suspends analysis when reduced motion hides the canvas.
    const observer = new IntersectionObserver(entries => {
      visible = entries[entries.length - 1].isIntersecting
      sync()
    })
    observer.observe(canvas)
    document.addEventListener('visibilitychange', sync)
    return () => {
      observer.disconnect()
      observer.takeRecords() // Discard pending entries that could restart analysis.
      document.removeEventListener('visibilitychange', sync)
      stop?.()
    }
  }, [])

  // CSS fits the fixed, low-resolution backing store to the plot on resize.
  return <canvas ref={ref} className="eq-spectrum" width={960} height={240} aria-hidden />
})
