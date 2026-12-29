import { runFit, type FitJob } from './peq'

self.onmessage = ({ data }: MessageEvent<FitJob>) => {
  const result = runFit(data)
  // Pages already open at deploy time still read the message as a Layer.
  const transfer = result.gain ? [result.gain.buffer] : []
  if (result.next) transfer.push(result.next.residual.buffer)
  self.postMessage(result, { transfer })
}
