import { memo } from 'react'
import { Strands, type Sheet } from './Strands'

// A folded ribbon, not a plot of gain or of measured response. Its geometry stays
// fixed so the listener can track the cursor without competing motion. x from 0 to
// 1000 is the axis; the folds beyond it only carry the drawing off the page.
const strands = Array.from({ length: 39 }, (_, i) => {
  const t = i / 38, s = Math.sin(t * Math.PI), twist = Math.sin(2 * Math.PI * t), u = t - 0.5
  return { thickness: i % 19 ? 1 : 1.6, alpha: 0.8 - 0.46 * s + 0.09 * twist,
    d: `M -640 ${100 + 70*u} C -540 ${100 + 70*u} -440 ${100 - 140*u} -330 ${100 - 140*u}
      C -230 ${100 - 140*u} ${-105 - 40*s} ${93 - 14*t} -20 ${114 - 38*t}
      C ${65 + 40*s} ${135 - 62*t} ${112 + 90*t} ${22 + 153*t - 32*s} ${195 + 80*t + 28*s} ${22 + 153*t - 32*s}
      C ${292 + 54*t} ${22 + 153*t - 32*s} ${302 + 48*t - 50*s} ${151 - 94*t - 23*s} ${395 + 46*t - 24*s} ${151 - 94*t - 23*s}
      C ${466 + 56*t} ${151 - 94*t - 23*s} ${489 + 52*t} ${79 + 83*t + 14*s} ${550 + 46*t} ${79 + 83*t + 14*s}
      C ${643 + 79*t} ${79 + 83*t + 14*s} ${664 - 28*t + 38*s} ${178 - 164*t + 26*twist} ${750 + 26*t + 80*s} ${178 - 164*t + 26*twist}
      C ${847 + 68*s} ${178 - 164*t + 26*twist} ${886 + 18*s} ${62 + 79*t} 1020 ${94 + 21*t}
      C ${1154 - 18*s} ${126 - 37*t} 1230 ${100 + 150*u} 1330 ${100 + 150*u} S 1530 ${100 - 80*u} 1640 ${100 - 80*u}` }
})
const stops = [-412, -20, 135, 427, 676, 853, 1020, 1412]

function paint({ ctx, width, height, left, axis, token }: Sheet) {
  const place = new DOMMatrix([axis / 1000, 0, 0, height / 200, left, 0])
  ctx.strokeStyle = '#000'
  for (const { d, thickness, alpha } of strands) {
    const line = new Path2D()
    line.addPath(new Path2D(d), place)
    ctx.lineWidth = thickness
    ctx.globalAlpha = alpha
    ctx.stroke(line)
  }
  // Then color the lines where they are.
  const color = ctx.createLinearGradient(left - axis * 0.64, 0, left + axis * 1.64, 0)
  stops.forEach((x, i) => color.addColorStop((x + 640) / 2280, token(`--r${i + 1}`)))
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = color
  ctx.fillRect(0, 0, width, height)
  ctx.globalCompositeOperation = 'source-over'
}

export const Ribbon = memo(function Ribbon({ className }: { className?: string }) {
  return <Strands className={className} paint={paint} />
})
