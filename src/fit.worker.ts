import { fitLayer, type FitRequest, type FitResult } from './peq'

self.onmessage = ({ data }: MessageEvent<FitRequest>) => {
  const prefixes: FitResult['prefixes'] = []
  const layer = fitLayer(data, prefixes)
  // Pages already open at deploy time still read the message as a Layer.
  self.postMessage({ ...layer, prefixes }, { transfer: layer.gain ? [layer.gain.buffer] : [] })
}
