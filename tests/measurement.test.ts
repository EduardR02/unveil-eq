import { expect, spyOn, test } from 'bun:test'
import { at, flat, hz, index, N } from '../src/grid'
import { alignedResponse, loadMeasurement, measurementSource, overlapOffset, parseMeasurement } from '../src/measurement'

test('response comparison ignores overall gain and keeps bass, treble and local cuts visible', () => {
  const measured = flat().fill(6)
  const eq = flat().map((_, i) => hz(i) < 200 ? 8 : hz(i) > 4000 ? -1 : 3)
  const notch = Math.round(index(1000))
  eq[notch] -= 9
  const graph = alignedResponse(measured, eq)
  expect(at(graph, 100)).toBeCloseTo(5, 1)
  expect(at(graph, 12000)).toBeCloseTo(-4, 1)
  expect(graph[notch]).toBeCloseTo(-9, 1)
  expect(at(graph, 1500)).toBeCloseTo(0, 1)
  expect(measured[notch]).toBe(6)
  expect(eq[notch]).toBe(-6)
})

test('equal octave spans carry equal weight in graph alignment', () => {
  const response = flat().map((_, i) => 4 * Math.log2(hz(i) / Math.sqrt(300 * 3000)))
  const graph = alignedResponse(response)
  expect(at(graph, Math.sqrt(300 * 3000))).toBeCloseTo(0, 1)
  expect(at(graph, 2000) - at(graph, 1000)).toBeCloseTo(4)
})

test('measurement uses signed raw dB, not a result correction, with logarithmic interpolation and a 1 kHz reference', () => {
  const curve = parseMeasurement(`\uFEFFfrequency,equalization,raw,equalized_raw,target
40,8,77,85,85
160,-8,85,77,77
500,4,82,86,86
2000,3,82,85,85`)
  expect(at(curve, 20)).toBe(-5)
  expect(at(curve, 80)).toBe(-1)
  expect(at(curve, 160)).toBe(3)
  expect(at(curve, 1000)).toBe(0)
  expect(at(curve, 20000)).toBe(0)
})

test('invalid measurements never produce a fabricated response', () => {
  for (const csv of [
    'frequency,equalization\n20,3\n20000,0', 'frequency,equalized_raw\n20,3\n20000,0',
    'frequency,raw,raw\n20,3,1\n20000,0,2', 'frequency,raw\n20,1',
    'frequency,raw\n20,3\n20,0', 'frequency,raw\n200,3\n20,0',
    'frequency,raw\n0,1\n20000,0', 'frequency,raw\n20,3\n20000, ',
    'frequency,raw\n20,NaN\n20000,0', 'frequency,raw\n20,0\n20000,1,2',
  ]) expect(() => parseMeasurement(csv)).toThrow()
})

test('catalog lookups stay local, private filenames and models without raw data never reach GitHub', async () => {
  const requests: string[] = []
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async input => {
    if (input === './autoeq.txt') return new Response(Bun.file(new URL('../public/autoeq.txt', import.meta.url)))
    requests.push(String(input))
    return new Response(null, { status: 404 })
  })
  try {
    for (const unknown of ['', 'family recording.wav', '1Custom SA02']) {
      expect(await measurementSource(unknown)).toBeNull()
      await expect(loadMeasurement(unknown)).rejects.toThrow()
    }
    expect(await measurementSource('1MORE Aero (ANC Off)')).toBe('HypetheSonics/GRAS RA0045 in-ear')
    expect(await measurementSource('Apple AirPods (3rd generation)')).toBe('Rtings/Bruel & Kjaer 5128 earbud')
    expect(requests).toEqual([])
  } finally { fetch.mockRestore() }
})

test('requested CSV matches the fixture and filename casing; network and CSV errors allow a fresh opt-in', async () => {
  const model = 'Apple AirPods (3rd generation)'
  const requests: string[] = []
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (input === './autoeq.txt') return new Response(Bun.file(new URL('../public/autoeq.txt', import.meta.url)))
    requests.push(String(input))
    expect(init?.credentials).toBe('omit')
    expect(init?.referrerPolicy).toBe('no-referrer')
    if (requests.length === 1) return new Response(null, { status: 503 })
    if (requests.length === 2) return new Response('frequency,equalization\n20,-4\n20000,4')
    return new Response('frequency,raw\r\n20,4\r\n1000,1\r\n20000,1\r\n')
  })
  try {
    await expect(loadMeasurement(model, AbortSignal.abort())).rejects.toThrow()
    expect(requests).toEqual([])
    await expect(loadMeasurement(model)).rejects.toThrow('503')
    await expect(loadMeasurement(model)).rejects.toThrow('CSV')
    const result = await loadMeasurement(model)
    expect(result.url).toEndWith('/measurements/rtings/data/earbud/Bruel%20%26%20Kjaer%205128/Apple%20AirPods%20(3rd%20generation).csv')
    expect(result.source).toContain('Bruel & Kjaer 5128')
    expect(at(result.curve, 20)).toBeCloseTo(3, 2)
    await loadMeasurement(model)
    expect(requests).toEqual([result.url, result.url, result.url])
  } finally { fetch.mockRestore() }
})

test('standalone CSV missing: only the same recommended fixture’s results CSV can supply raw values', async () => {
  const model = 'AKG K712 (Dekoni sheepskin earpads)'
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async input => {
    if (input === './autoeq.txt') return new Response(Bun.file(new URL('../public/autoeq.txt', import.meta.url)))
    return new Response('frequency,raw,equalization\n20,-3,3\n500,0,0\n20000,0,0')
  })
  try {
    const result = await loadMeasurement(model)
    const name = encodeURIComponent(model)
    expect(result.url).toEndWith(`/results/oratory1990/over-ear/${name}/${name}.csv`)
    expect(result.curve[0]).toBe(-3)
  } finally { fetch.mockRestore() }
})

test('two EQs that differ only in level or in one range overlap everywhere else', () => {
  const shape = Float64Array.from({ length: N }, (_, i) => 3 * Math.sin(i / 90))
  expect(overlapOffset(shape, shape.map(db => db - 5))).toBeCloseTo(5)
  // A bass shelf on one of them stays a bass shelf.
  const shelf = shape.map((db, i) => db - 4 + (i < index(150) ? 8 : 0))
  expect(overlapOffset(shape, shelf)).toBeCloseTo(4)
  // Opposite shelves meet in the mids.
  const tilted = shape.map((db, i) => db - 2 + (i < index(200) ? 6 : i > index(4000) ? -6 : 0))
  expect(overlapOffset(shape, tilted)).toBeCloseTo(2)
})

test('works in a Safari without AbortSignal.any', async () => {
  const any = Object.getOwnPropertyDescriptor(AbortSignal, 'any')!
  delete (AbortSignal as { any?: unknown }).any
  const fetch = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown) =>
    new Response(input === './autoeq.txt' ? Bun.file(new URL('../public/autoeq.txt', import.meta.url)) : 'frequency,raw\n20,2\n1000,0\n20000,0')) as unknown as typeof globalThis.fetch)
  try {
    expect(at((await loadMeasurement('Sennheiser HD 650')).curve, 20)).toBeCloseTo(2)
  } finally {
    fetch.mockRestore()
    Object.defineProperty(AbortSignal, 'any', any)
  }
})

test('two callers share one running download, and one of them can leave', async () => {
  let requests = 0, finish = (_: Response) => {}, stopped = false
  const fetch = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    if (input === './autoeq.txt') return new Response(Bun.file(new URL('../public/autoeq.txt', import.meta.url)))
    requests++
    init!.signal!.addEventListener('abort', () => { stopped = true })
    return new Promise<Response>((resolve, reject) => { finish = resolve; init!.signal!.addEventListener('abort', () => reject(new Error('stopped'))) })
  }) as typeof globalThis.fetch)
  try {
    const model = 'HIFIMAN Susvara', leaver = new AbortController()
    const first = loadMeasurement(model, leaver.signal), second = loadMeasurement(model)
    await Bun.sleep(5)
    leaver.abort()
    await expect(first).rejects.toThrow()
    expect(stopped).toBe(false)
    finish(new Response('frequency,raw\n20,2\n1000,0\n20000,0'))
    expect(at((await second).curve, 20)).toBeCloseTo(2)
    expect(requests).toBe(1)
    // Nobody waits anymore, so it stops, and the next one starts again.
    const alone = new AbortController(), third = loadMeasurement('HIFIMAN Sundara', alone.signal)
    await Bun.sleep(5)
    alone.abort()
    await expect(third).rejects.toThrow()
    expect(stopped).toBe(true)
    const fourth = loadMeasurement('HIFIMAN Sundara')
    await Bun.sleep(5)
    finish(new Response('frequency,raw\n20,1\n1000,0\n20000,0'))
    expect(at((await fourth).curve, 20)).toBeCloseTo(1)
    expect(requests).toBe(3)
  } finally { fetch.mockRestore() }
})
