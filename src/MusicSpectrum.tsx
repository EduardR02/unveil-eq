import { memo, useEffect, useRef } from 'react'
import { player } from './session'
import { spectrumBands } from './spectrumBands'
import { clock, fluid, inView } from './motion'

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

  let previous = 0
  const run = clock(seconds => {
    const elapsed = seconds ? (seconds - previous) * 1000 : fluid
    previous = seconds
    ctx.clearRect(0, 0, width, height)
    if (!source.read(left, right)) {
      levels.fill(0)
      return fluid
    }
    update(left, right, elapsed)
    ctx.beginPath()
    ctx.moveTo(0, height)
    for (let i = 0; i < levels.length; i++) ctx.lineTo(i * step, (1 - levels[i]) * height)
    ctx.lineTo(width, height)
    ctx.fill()
    return fluid
  })
  run(true)
  return () => {
    run(false)
    source.close()
    ctx.clearRect(0, 0, width, height)
  }
}

export const MusicSpectrum = memo(function MusicSpectrum() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    let stop: (() => void) | undefined
    // Also suspends analysis when reduced motion hides the canvas.
    return inView(canvas, visible => {
      if (visible) stop = animate(canvas)
      else stop?.()
    })
  }, [])

  // CSS fits the fixed, low-resolution backing store to the plot on resize.
  return <canvas ref={ref} className="eq-spectrum" width={960} height={240} aria-hidden />
})
