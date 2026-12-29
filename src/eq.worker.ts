import { renderImpulses, type ImpulseRequest, type ImpulseResult } from './eqImpulse'

self.onmessage = ({ data }: MessageEvent<ImpulseRequest>) => {
  const impulses = renderImpulses(data)
  self.postMessage({ id: data.id, impulses } satisfies ImpulseResult, {
    transfer: impulses.flatMap(({ left, right }) => right ? [left.buffer, right.buffer] : [left.buffer]),
  })
}
