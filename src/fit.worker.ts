import { runFit, type FitJob } from './peq'

self.onmessage = ({ data }: MessageEvent<FitJob>) => {
  const result = runFit(data)
  const transfer = result.gain ? [result.gain.buffer] : []
  if (result.next) transfer.push(result.next.residual.buffer)
  self.postMessage(result, { transfer })
}
