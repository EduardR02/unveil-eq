import { inView } from './motion'

declare const MOTION_WORKER_URL: string | undefined
const url = typeof MOTION_WORKER_URL !== 'undefined' ? MOTION_WORKER_URL : './motion.worker.js'

export type Picture = { width: number; height: number; scale: number; left: number; colors: number[] } & (
  | { kind: 'wave'; axis: number }
  | { kind: 'fan'; count: number; y: number; perDb: number; samples: Float32Array; spread: number }
  | { kind: 'balance'; count: number }
)
export type Message = { canvas: OffscreenCanvas; picture: Picture; time: number } | Picture | number | 'stop' | 'play' | 'close'
export type Layer = { fit(picture: Picture): void; seek(value: number): void; run(on: boolean): void; close(): void }

export function motionWorker() {
  if (typeof Worker === 'undefined') return null
  try { return new Worker(url, { type: 'module' }) } catch { return null }
}

/** Resolve CSS colors the same way as the canvas pen. */
export function colors(ctx: CanvasRenderingContext2D, tokens: string[]) {
  return tokens.flatMap(color => {
    ctx.fillStyle = color
    const value = parseInt(ctx.fillStyle.slice(1), 16)
    return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255]
  })
}

/** The moving layer starts only from a visible tick. Keep the 2D strokes until its first frame is ready. */
export function openLayer(node: HTMLCanvasElement, picture: Picture, time: number, ready: () => void, lost: () => void, fade = 0): Layer | null {
  if (!node.transferControlToOffscreen) return null
  const thread = motionWorker()
  if (!thread) return null
  const worker = thread, canvas = document.createElement('canvas')
  function place(p: Picture) {
    if (p.kind === 'wave') return p
    // Don't allocate a full page of pixels when the fan only occupies its last third.
    const cut = Math.max(0, Math.floor(p.left) - 2), width = p.width - cut
    Object.assign(canvas.style, { width: `${width}px`, left: `calc(50% + ${cut - p.width / 2}px)`, transform: 'none' })
    if (fade) canvas.style.maskImage = `linear-gradient(to right, black calc(100% - ${fade}px), transparent)`
    return { ...p, width, left: p.left - cut }
  }
  let loaded = false, started = false, active = picture.kind !== 'fan', dirty = false
  const send = (message: Message) => worker.postMessage(message)
  function run(on: boolean) {
    active = on
    if (!loaded) return
    if (!started && on) {
      started = true
      const surface = canvas.transferControlToOffscreen()
      worker.postMessage({ canvas: surface, picture: place(picture), time } satisfies Message, [surface])
    }
    if (on && dirty) {
      send(place(picture))
      dirty = false
    }
    if (started) send(on ? 'play' : 'stop')
  }
  const leave = picture.kind === 'fan' ? inView(node, run) : null
  function close() {
    leave?.()
    worker.onmessage = worker.onerror = null
    if (started) send('close')
    else worker.terminate()
    canvas.remove()
  }
  function fail() { close(); worker.terminate(); lost() }
  worker.onerror = fail
  worker.onmessage = ({ data }) => {
    if (!data) return fail()
    if (!loaded) {
      loaded = true
      return run(active)
    }
    node.before(canvas)
    ready()
  }
  return {
    fit(next) {
      picture = next
      if (!started) return
      if (active) send(place(next))
      else dirty = true
    },
    seek(value) {
      if (picture.kind === 'fan') {
        if (picture.spread === value) return
        picture.spread = value
      } else time = value
      if (started) send(value)
    },
    run, close,
  }
}
