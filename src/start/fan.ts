import { density } from '../canvas'
import { colors, openLayer, type Layer, type Picture } from '../graphics'
import { earSamples, splits, xOf, type Response, type Place } from './hearing'
import type { Sheet } from './useSheet'

export type Fan = {
  paint(sheet: Sheet, place: Place, data: Response, count: number, spread: number, fade?: number): boolean
  rest(seconds: number): void
  stop(): void
  close(): void
}

/** While the fan opens it follows the foreground. At full spread the worker takes over the clock. */
export function fanLayer(node: HTMLCanvasElement, changed: (moving: boolean) => void): Fan {
  let layer: Layer | null | undefined, ready = false, rest: number | undefined
  let placed: Place | undefined, color = '', samples: Float32Array, previous: Response | undefined, scale = 0
  function stop() {
    layer?.close()
    layer = undefined
    rest = undefined
    if (ready) changed(ready = false)
  }
  return {
    rest(seconds) {
      if (ready && rest !== undefined && rest < 0 && seconds >= 0) changed(true)
      rest = seconds
    },
    paint({ ctx, token, height, width }, place, data, count, spread, fade) {
      if (rest === undefined || layer === null) return false
      const next = token('--r2') + token('--r7'), d = density(width, height)
      if (layer && placed === place && next === color && d === scale) {
        layer.seek(spread)
        return ready
      }
      if (previous !== data) { samples = earSamples(data); previous = data }
      placed = place; color = next; scale = d
      const picture: Picture = { kind: 'fan', width, height, scale, left: xOf(place, splits), count, samples, spread,
        y: place.y, perDb: place.perDb, colors: colors(ctx, [2, 4, 5, 6, 7].map(i => token('--r' + i))) }
      if (layer) layer.fit(picture)
      else layer = openLayer(node, picture, Math.max(0, rest), () => {
        ready = true
        if (rest !== undefined && rest >= 0) changed(true)
      }, () => {
        layer = null
        if (ready) changed(ready = false)
      }, fade)
      return ready
    },
    stop,
    close() { layer?.close() },
  }
}
