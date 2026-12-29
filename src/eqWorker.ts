import type { Impulse, ImpulseRequest, ImpulseResult, PinkRequest } from './eqImpulse'
import type { Setting } from './loudness'
import type { MusicFilter } from './playback-dsp'

declare const EQ_WORKER_URL: string | undefined
const url = typeof EQ_WORKER_URL !== 'undefined' ? EQ_WORKER_URL : './eq.worker.js'

// One filter takes an iPhone 21 ms, longer than a frame, so a dragged slider would stutter if it were made here.
export class ImpulseWorker {
  private worker: Worker | null | undefined
  private last = 0
  private ready = false
  private late = false
  private waiting = new Map<number, (result: ImpulseResult | null) => void>()

  private fail = () => {
    this.worker?.terminate()
    this.worker = null
    for (const answer of this.waiting.values()) answer(null)
    this.waiting.clear()
  }

  /** Loads the worker before the first adjustment has to wait for it. */
  warm(eq: MusicFilter) {
    if (this.worker === undefined) void this.request(eq, [])
  }

  /** Resolve to null if loading or rendering fails, including a silent stall. */
  request({ power }: MusicFilter, settings: Setting[]): Promise<Impulse[] | null> {
    return this.send({
      binHz: power.binHz, bins: power.leftPower.length, reference: power.reference,
      settings: settings.map(({ curve, right }) => ({ curve, right: right === curve ? undefined : right })),
    }).then(result => result && result.impulses)
  }

  /** One pink filter and, if asked for, the noise itself. */
  pink(request: Omit<PinkRequest, 'id'>) { return this.send(request) }

  private send(message: Omit<ImpulseRequest, 'id'> | Omit<PinkRequest, 'id'>): Promise<ImpulseResult | null> {
    try {
      if (this.worker === undefined) {
        const worker = this.worker = new Worker(url, { type: 'module' })
        worker.onerror = worker.onmessageerror = this.fail
        worker.onmessage = ({ data }: MessageEvent<ImpulseResult>) => {
          this.ready = true
          this.waiting.get(data.id)?.(data)
          this.waiting.delete(data.id)
        }
      }
      // Don't hold up the sound for a slow download. The worker takes over once it answers.
      if (!this.worker || this.late && !this.ready) return Promise.resolve(null)
      const id = ++this.last
      this.worker.postMessage({ id, ...message })
      return new Promise(resolve => {
        const timer = setTimeout(() => {
          if (this.ready) return this.fail()
          this.late = true
          for (const answer of this.waiting.values()) answer(null)
          this.waiting.clear()
        }, 1500)
        this.waiting.set(id, result => {
          clearTimeout(timer)
          resolve(result)
        })
      })
    } catch {
      this.fail()
      return Promise.resolve(null)
    }
  }
}
