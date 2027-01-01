import type { Message, Picture } from './graphics'
import { render } from './renderer'

self.postMessage('loaded')
self.onmessage = ({ data }: MessageEvent<Extract<Message, { canvas: OffscreenCanvas }>>) => {
  const layer = render(data.canvas, data.picture, data.time, () => self.postMessage(false))
  self.postMessage(!!layer)
  if (!layer) return self.close()
  self.onmessage = ({ data }: MessageEvent<Picture | number | string>) => {
    if (typeof data !== 'string') layer.fit(data)
    else if (data === 'close') { layer.close(); self.close() }
    else layer.run(data === 'play')
  }
}
