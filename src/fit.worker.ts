import { fitLayer, type FitRequest } from './peq'

self.onmessage = ({ data }: MessageEvent<FitRequest>) => {
  const layer = fitLayer(data)
  self.postMessage(layer, { transfer: layer.gain ? [layer.gain.buffer] : [] })
}
