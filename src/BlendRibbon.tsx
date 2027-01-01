import { useCallback, useEffect, useRef } from 'react'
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

const strength = (share: number) => 0.42 + 0.58 * share
function ribbon({ ctx, width, height, left, axis, token }: Sheet, lines: Float32Array[], name: string, share: number, least = 0.35) {
  const weight = Number(token(`--${name}-weight`)) || 1
  ctx.strokeStyle = token(`--${name}-line`)
  const middle = height / 2, tall = height * (least + (1 - least) * share)
  const first = Math.max(0, Math.floor((-left / axis - from) / step)), end = Math.min(samples - 1, Math.ceil(((width - left) / axis - from) / step))
  // Stroke every strand on its own. Two strands in one path don't add up where they cross, and as
  // opposite strands all cross at nearly the same place, that left a dark vertical line in every waist.
  for (const [i, line] of lines.entries()) {
    ctx.beginPath()
    ctx.moveTo(left + axis * (from + first * step), middle + tall * line[first])
    for (let n = first + 1; n <= end; n++) ctx.lineTo(left + axis * (from + n * step), middle + tall * line[n])
    ctx.lineWidth = i % (count - 1) ? 1.1 : 1.6
    ctx.globalAlpha = weight * strength(share) * (0.5 + 0.45 * Math.abs(2 * i / (count - 1) - 1))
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

// Stroking fifty curves can take a phone longer than a frame. While the handle moves, squeeze a
// finished drawing that is at most 12% taller. The exact lines return once it rests.
const ratio = 1.12, rest = 120
const drawings = new Map<string, HTMLCanvasElement>()
let drawnFor = ''
// Two full-size surfaces, or more of the short ones. A continuous drag can visit dozens of levels.
const cachedPixels = 2 * 2048 ** 2
function makeRoom(pixels: number) {
  for (const canvas of drawings.values()) pixels += canvas.width * canvas.height
  for (const [key, canvas] of drawings) {
    if (pixels <= cachedPixels) break
    pixels -= canvas.width * canvas.height
    drawings.delete(key)
    canvas.width = canvas.height = 1
  }
}

function squeeze(sheet: Sheet, name: 'mint' | 'pink', lines: Float32Array[], share: number, least = 0.35) {
  const { ctx, width, height, left, axis, token } = sheet, { canvas } = ctx
  const tall = least + (1 - least) * share
  const level = Math.floor(-Math.log(tall) / Math.log(ratio) + 1e-9)
  const drawnTall = Math.max(least, ratio ** -level), drawnShare = (drawnTall - least) / (1 - least)
  const page = [canvas.width, canvas.height, left, axis, token('--mint-line'), token('--pink-line')].join()
  if (page !== drawnFor) { drawings.clear(); drawnFor = page }
  const key = `${name} ${least} ${level}`
  let image = drawings.get(key)
  if (!image) {
    image = document.createElement('canvas')
    // Six more pixels leave room for the line width.
    const rows = Math.ceil(Math.min(height, height * drawnTall + 6) * canvas.height / height)
    makeRoom(rows * canvas.width)
    image.width = canvas.width
    image.height = rows
    const copy = image.getContext('2d')
    if (!copy) return
    copy.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, (image.height - canvas.height) / 2)
    ribbon({ ...sheet, ctx: copy }, lines, name, drawnShare, least)
    dissolve({ ...sheet, ctx: copy })
    drawings.set(key, image)
  }
  const h = image.height * height / canvas.height * tall / drawnTall
  ctx.globalAlpha = strength(share) / strength(drawnShare)
  ctx.drawImage(image, 0, (height - h) / 2, width, h)
}

/** `position` runs from -1 (all A) to 1 (all B). With `amount`, A is silence: B alone grows from a flat line. */
export function BlendRibbon({ position, amount }: { position: number; amount?: boolean }) {
  const settle = useRef(0), painted = useRef(-Infinity)
  useEffect(() => () => {
    clearTimeout(settle.current)
    drawings.clear()
  }, [])
  const paint = useCallback((sheet: Sheet) => {
    const { a, b } = ribbons ??= { a: strands(shapeA), b: strands(shapeB) }
    const shareA = (1 - position) / 2, shareB = (1 + position) / 2, least = amount ? 0.02 : undefined
    function exact() {
      sheet.ctx.clearRect(0, 0, sheet.width, sheet.height)
      if (!amount) ribbon(sheet, a, 'mint', shareA)
      ribbon(sheet, b, 'pink', shareB, least)
      dissolve(sheet)
    }
    clearTimeout(settle.current)
    const now = performance.now(), moving = now - painted.current < rest
    painted.current = now
    if (!moving) return exact()
    if (!amount) squeeze(sheet, 'mint', a, shareA)
    squeeze(sheet, 'pink', b, shareB, least)
    settle.current = window.setTimeout(exact, rest)
  }, [position, amount])
  return <Strands paint={paint} />
}
