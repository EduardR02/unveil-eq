import { expect, test } from 'bun:test'
import { fitLayer, prepareFit, response, runFit, type FitJob, type FitLookup, type FitResult } from '../src/peq'
import { limitEQ } from '../src/upperEQ'

const rate = 48000, tolerance = 0.15
// Alternating large boosts and small cuts leave the best rounded bank
// behind the search bank for several slots before it improves again.
const peaks = response(Array.from({ length: 14 }, (_, i) => ({
  type: 'PK', freq: 60 * (14000 / 60) ** (i / 14), gain: i % 2 ? -0.67 : 3.05, q: 8 + i,
})), rate)

async function fitInWorker(job: FitJob) {
  const worker = new Worker(new URL('../src/fit.worker.ts', import.meta.url))
  try {
    const { promise, resolve, reject } = Promise.withResolvers<FitResult>()
    worker.onmessage = ({ data }) => resolve(data)
    worker.onerror = worker.onmessageerror = reject
    worker.postMessage(job)
    return await promise
  } finally { worker.terminate() }
}

test('growing the budget in fresh workers evaluates only the suffix and preserves cold banks and gain identities', async () => {
  for (const upperHz of [undefined, 17500]) {
    const target = upperHz ? limitEQ(peaks, upperHz) : peaks
    const request = (maxFilters: number) => ({ target: target.slice(), rate, tolerance, upperHz, maxFilters })
    let cache: FitLookup[] = []
    let done = -1
    for (const limit of [3, 4, 8]) {
      const { job, finish } = prepareFit(cache, request(limit))
      const result = await fitInWorker(job)
      if (done >= 0) {
        expect(result.prefixes![done - 1]).toBeUndefined()
        expect(result.prefixes![done]).toEqual(cache[0](request(done))!.filters)
      }
      const next = finish(result)
      expect(next).toHaveLength(1)
      for (let i = 0; i <= limit; i++) {
        const layer = next[0](request(i))
        if (i <= done) expect(layer).toBe(cache[0](request(i)))
        else expect(layer).toEqual(fitLayer(request(i)))
      }
      cache = next
      done = limit
    }
    const adaptive = { target, rate, tolerance, upperHz }
    const { job, finish } = prepareFit(cache, adaptive)
    const [lookup] = finish(await fitInWorker(job))
    expect(lookup(adaptive)).toEqual(fitLayer(adaptive))
    expect(lookup(request(done))).toBe(cache[0](request(done)))
  }
})

test('cancelling an increase leaves the checkpoint reusable only for the same fit problem', () => {
  const request = { target: peaks, rate, tolerance, maxFilters: 3 }
  const cache = prepareFit([], request).finish(runFit(request))
  const larger = { ...request, maxFilters: 5 }
  const changed = peaks.slice()
  changed[changed.length - 1] += 0.01
  for (const edit of [{ target: changed }, { rate: 96000 }, { tolerance: 0.25 }, { upperHz: 16000 }]) {
    expect(prepareFit(cache, { ...larger, ...edit }).job.resume).toBeUndefined()
  }
  const worker = new Worker(new URL('../src/fit.worker.ts', import.meta.url))
  worker.postMessage(prepareFit(cache, larger).job)
  worker.terminate()
  const { job, finish } = prepareFit(cache, larger)
  expect(job.resume?.filters).toHaveLength(request.maxFilters)
  const next = finish(runFit(structuredClone(job)))
  expect(next[0](larger)).toEqual(fitLayer(larger))
  expect(next[0](request)).toBe(cache[0](request))
})

test('convergence covers adaptive and larger budgets; legacy responses do not imply convergence', () => {
  const target = response([{ type: 'LSC', freq: 115, gain: 4, q: 0.7 }], rate)
  const request = { target, rate, tolerance, maxFilters: 1 }
  const start = prepareFit([], request)
  const [lookup] = start.finish(runFit(start.job))
  const [legacy] = start.finish(fitLayer(request))
  for (const maxFilters of [2, 64, undefined, Infinity]) {
    const larger = { ...request, maxFilters }
    expect(lookup(larger)).toBe(lookup(request))
    expect(legacy(larger)).toBeUndefined()
  }
  expect(lookup({ ...request, maxFilters: 0 })).toEqual({ filters: [], gain: null })
})
