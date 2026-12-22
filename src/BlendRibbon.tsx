import { useCallback } from 'react'
import { clamp } from './grid'
import { Strands, type Sheet } from './Strands'

// Two ribbons share the slider's line. Each is full at its own end and thin at the
// other, and the handle only says how much of each is in the mix. The picture must
// not suggest anything about the sound itself, so both ribbons carry the same
// strands, the same rhythm and the same area, and their total never changes.
const turn = 2 * Math.PI, count = 25, from = -1.3, step = 0.01, samples = 361
type Shape = (t: number, u: number) => number

function settle(t: number) {
  const x = clamp((t - 0.2) / 0.76, 0, 1)
  return 1 - 0.84 * x * x * (3 - 2 * x)
}
function strands(shape: Shape) {
  const lines = Array.from({ length: count }, (_, i) =>
    Float32Array.from({ length: samples }, (_, n) => shape(from + n * step, 2 * i / (count - 1) - 1)))
  // Level the two shapes by the mean spread they show between A and B. At this
  // level their crests just stay inside the canvas.
  let area = 0, seen = 0
  for (let n = 0; n < samples; n++) {
    const t = from + n * step
    if (t < 0 || t > 1) continue
    const column = lines.map(line => line[n])
    area += Math.max(...column) - Math.min(...column)
    seen++
  }
  const level = 0.31 * seen / area
  return lines.map(line => line.map(y => y * level))
}
// Their phases were searched for: equal spread, height and line length, and yet unlike each other's mirror image.
const shapeA: Shape = (t, u) => settle(t) * (54 * Math.sin(turn * 1.3 * t + 0.45 + 0.95 * u) + 26 * u * Math.cos(turn * 1.05 * t + 0.4))
const shapeB: Shape = (t, u) => settle(1 - t) * (54 * Math.sin(turn * 1.3 * t + 5.4 + 0.95 * u) + 26 * u * Math.cos(turn * 1.05 * t + 1.2))
// Worked out for the first slider, not while the app starts.
let ribbons: Record<'a' | 'b', Float32Array[]> | undefined

function ribbon({ ctx, width, height, left, axis, token }: Sheet, lines: Float32Array[], name: string, share: number, least = 0.35) {
  const weight = Number(token(`--${name}-weight`)) || 1
  ctx.strokeStyle = token(`--${name}-line`)
  const middle = height / 2, tall = height * (least + (1 - least) * share)
  const first = Math.max(0, Math.floor((-left / axis - from) / step)), end = Math.min(samples - 1, Math.ceil(((width - left) / axis - from) / step))
  for (let i = 0; i <= count >> 1; i++) {
    // A strand and its opposite look alike, so draw them as one path.
    ctx.beginPath()
    for (const line of new Set([lines[i], lines[count - 1 - i]])) {
      ctx.moveTo(left + axis * (from + first * step), middle + tall * line[first])
      for (let n = first + 1; n <= end; n++) ctx.lineTo(left + axis * (from + n * step), middle + tall * line[n])
    }
    ctx.lineWidth = i ? 1.1 : 1.6
    ctx.globalAlpha = weight * (0.42 + 0.58 * share) * (0.5 + 0.45 * Math.abs(2 * i / (count - 1) - 1))
    ctx.stroke()
  }
}

// Fade the ends into the page by taking away what was drawn there.
function dissolve({ ctx, width, height, left }: Sheet) {
  const edge = Math.min(width * 0.2, left * 1.25)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'destination-out'
  for (const [from, to] of [[0, edge], [width, width - edge]]) {
    const veil = ctx.createLinearGradient(from, 0, to, 0)
    veil.addColorStop(0, '#000')
    veil.addColorStop(1, '#0000')
    ctx.fillStyle = veil
    ctx.fillRect(Math.min(from, to), 0, edge, height)
  }
  ctx.globalCompositeOperation = 'source-over'
}

/** `position` runs from -1 (all A) to 1 (all B). With `amount`, A is silence: B alone grows from a flat line. */
export function BlendRibbon({ position, amount }: { position: number; amount?: boolean }) {
  const paint = useCallback((sheet: Sheet) => {
    const { a, b } = ribbons ??= { a: strands(shapeA), b: strands(shapeB) }
    if (!amount) ribbon(sheet, a, 'mint', (1 - position) / 2)
    ribbon(sheet, b, 'pink', (1 + position) / 2, amount ? 0.02 : undefined)
    dissolve(sheet)
  }, [position, amount])
  return <Strands paint={paint} />
}
