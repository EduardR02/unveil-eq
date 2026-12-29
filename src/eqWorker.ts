import type { Impulse, ImpulseRequest, ImpulseResult } from './eqImpulse'
import type { Setting } from './loudness'
import type { MusicFilter } from './playback-dsp'

declare const EQ_WORKER_URL: string | undefined
const url = typeof EQ_WORKER_URL !== 'undefined' ? EQ_WORKER_URL : './eq.worker.js'

// One filter takes an iPhone 21 ms, longer than a frame, so a dragged slider would stutter if it were made here.
let worker: Worker | null | undefined
let last = 0
const waiting = new Map<number, (impulses: Impulse[] | null) => void>()

function fail() {
  worker?.terminate()
  worker = null
  for (const answer of waiting.values()) answer(null)
  waiting.clear()
}

/** Loads the worker before the first adjustment has to wait for it. */
export function warmImpulses(eq: MusicFilter) {
  if (worker === undefined) void requestImpulses(eq, [])
}

/** Resolves to null when the worker can't run. */
export function requestImpulses({ power }: MusicFilter, settings: Setting[]): Promise<Impulse[] | null> {
  try {
    if (worker === undefined) {
      worker = new Worker(url, { type: 'module' })
      worker.onerror = worker.onmessageerror = fail
      worker.onmessage = ({ data }: MessageEvent<ImpulseResult>) => {
        waiting.get(data.id)?.(data.impulses)
        waiting.delete(data.id)
      }
    }
    if (!worker) return Promise.resolve(null)
    const id = ++last
    worker.postMessage({
      id, binHz: power.binHz, bins: power.leftPower.length, reference: power.reference,
      settings: settings.map(({ curve, right }) => ({ curve, right: right === curve ? undefined : right })),
    } satisfies ImpulseRequest)
    return new Promise(resolve => waiting.set(id, resolve))
  } catch {
    fail()
    return Promise.resolve(null)
  }
}
