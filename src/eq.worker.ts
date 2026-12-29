import { preparePink, renderImpulses, type ImpulseRequest, type ImpulseResult, type PinkRequest } from './eqImpulse'

self.onmessage = ({ data }: MessageEvent<ImpulseRequest | PinkRequest>) => {
  const { impulses, table } = 'pink' in data ? preparePink(data) : { impulses: renderImpulses(data), table: undefined }
  const transfer = impulses.flatMap(({ left, right }) => right ? [left.buffer, right.buffer] : [left.buffer])
  if (table) transfer.push(table.buffer)
  self.postMessage({ id: data.id, impulses, table } satisfies ImpulseResult, { transfer })
}
