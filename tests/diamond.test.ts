import { expect, spyOn, test } from 'bun:test'
import { correctionFor, diamond, diamondTarget, hasDiamond } from '../src/diamond'
import { diamondReference } from '../src/diamond-reference'
import fixtures from '../src/fixtures.json'
import { at, flat, hz, index, N, type Curve } from '../src/grid'
import { alignedResponse, parseMeasurement } from '../src/measurement'
import { diamondPreset } from '../src/startingEQ'

const nano = 'HIFIMAN Ananda Nano'

// Samples from AutoEq 7ae0f56, measurements/oratory1990/data/over-ear/HIFIMAN Ananda Nano.csv.
const nanoCSV = `frequency,raw
20,-0.77
21.02,-0.70
22.76,-0.65
29.78,-0.47
40.14,-0.37
54.10,-0.16
66.01,0.28
80.54,0.23
93.51,0.14
98.28,0.09
100.25,0.09
104.32,0.05
119.92,-0.14
146.32,-1.37
178.54,-2.80
191.42,-2.80
199.19,-2.68
203.19,-2.59
209.35,-2.45
240.64,-1.87
324.35,-1.49
437.18,-0.93
473.40,-1.03
492.62,-1.12
502.52,-1.16
512.62,-1.16
538.77,-1.06
718.99,-1.58
877.31,-0.51
950,-0.05
978.78,0
1018.53,0
1049.39,-0.05
1306.19,-0.91
1593.80,0.13
1887.55,1.28
1964.19,1.77
2003.67,2.05
2043.94,2.33
2148.20,3.22
2372.95,5.49
2621.22,7.44
2810.30,8.41
2924.41,8.57
3013.02,8.57
3104.32,8.51
3198.38,8.33
3533.01,8.39
3902.64,8.77
4761.96,6.68
6418.40,6.23
8651.03,-0.08
10555.91,-1.65
15716.30,-7.92
19955.54,-9.19`

async function withMeasurements(files: Record<string, string>, run: () => Promise<void>) {
  const local = spyOn(globalThis, 'fetch').mockImplementation(async input => {
    if (input === './autoeq.txt') return new Response(Bun.file(new URL('../public/autoeq.txt', import.meta.url)))
    const file = decodeURIComponent(String(input).split('/').pop()!)
    if (!Object.hasOwn(files, file)) throw new Error(`Unexpected request: ${input}`)
    return new Response(files[file])
  })
  try {
    await run()
  } finally {
    local.mockRestore()
  }
}

function measurement(raw: (f: number, i: number) => number) {
  return 'frequency,raw\n' + Array.from({ length: N }, (_, i) => `${hz(i)},${raw(hz(i), i)}`).join('\n')
}

test('availability is local; unsupported rigs and missing measurements never fetch a CSV', async () => {
  await withMeasurements({}, async () => {
    expect(await hasDiamond(nano)).toBe(true)
    for (const name of ['unknown', 'Apple AirPods 2', 'Advanced Furai', 'Aiaiai TMA-2 DJ', '1Custom SA02']) {
      expect(await hasDiamond(name)).toBe(false)
      expect(await diamond(name)).toBeNull()
    }
  })
})

test('the graph target is in the correct rig coordinates', () => {
  const native = diamondTarget('oratory1990/over-ear')!
  const hms = diamondTarget('Rtings/HMS II.3 over-ear')!
  const i = 56 * 16, offset = fixtures.calibration['Rtings/HMS II.3 over-ear'] // six points per octave
  expect(native(i)).toBeCloseTo(diamondReference(hz(i)), 6)
  expect(hms(i)).toBeCloseTo(native(i) + offset[56], 6)
  expect(hms(i + 8)).toBeCloseTo(native(i + 8) + (offset[56] + offset[57]) / 2, 6)
  expect(Number.isFinite(hms(N - 1))).toBe(true)
  expect(diamondTarget('Rtings/Bruel & Kjaer 5128 earbud')).toBeNull()
})

test('Ananda Nano measurement plus the new starting EQ follows original Diamond', async () => {
  await withMeasurements({ [`${nano}.csv`]: nanoCSV }, async () => {
    const preset = (await diamondPreset(nano))!
    expect(preset.startingTarget).toBe('Diamond')
    const gain = new Float64Array(preset.base)
    // Neither a preset file nor a target/error column is available.
    const equalized = alignedResponse(parseMeasurement(nanoCSV), gain)
    const target = alignedResponse(flat().map((_, i) => diamondReference(hz(i))))
    for (const f of [20, 100, 200, 500, 1000, 2000, 3000]) {
      expect(Math.abs(at(equalized, f) - at(target, f))).toBeLessThan(0.5)
    }
    for (const f of [6000, 9000, 14000]) expect(Math.abs(at(equalized, f) - at(target, f))).toBeLessThan(2)
    expect(await diamond(nano)).toEqual(gain)
  })
})

test('a calibrated rig measuring Diamond needs no EQ, regardless of recording level', async () => {
  for (const [name, rig] of [['1MORE Piston Classic', 'in-ear'], ['AKG K44', 'over-ear']] as const) {
    const target = diamondTarget(`Rtings/HMS II.3 ${rig}`)!
    const csv = measurement((_, i) => 78 + target(i))
    await withMeasurements({ [`${name}.csv`]: csv }, async () => {
      const gain = (await diamond(name))!
      expect(Math.max(...gain.map(Math.abs))).toBeLessThan(0.01)
    })
  }
})

test('failed opt-in can retry; broad boosts survive, narrow nulls do not', async () => {
  const name = '1MORE Quad Driver'
  await withMeasurements({}, async () => {
    await expect(diamondPreset(name)).rejects.toThrow()
  })
  const csv = measurement(f => {
    const deficit = f < 100 ? 30 : f < 300 ? -30 : Math.abs(Math.log2(f / 2000)) < 1 / 24 ? 35 : f > 3000 ? 6 : 0
    return diamondReference(f) - deficit
  })
  await withMeasurements({ [`${name}.csv`]: csv }, async () => {
    const gain = (await diamond(name))!
    expect(at(gain, 40)).toBeCloseTo(10)
    expect(at(gain, 200)).toBeCloseTo(-12)
    expect(Math.abs(at(gain, 2000))).toBeLessThan(1.5)
  })
})

const difference = (db: (f: number) => number): Curve => flat().map((_, i) => db(hz(i)))
const narrow = (f: number, center: number) => Math.abs(Math.log2(f / center)) < 1 / 16 ? 1 : 0

test('treble keeps its broad balance to the top, but not its peaks and dips', () => {
  const shelf = (f: number) => f > 5000 ? 5 : 0
  const smooth = correctionFor(difference(shelf))
  for (const f of [8000, 10000, 14000, 20000]) expect(Math.abs(at(smooth, f) - 5)).toBeLessThan(0.5)
  const jagged = correctionFor(difference(f => shelf(f) - 10 * narrow(f, 9000) + 10 * narrow(f, 12000)))
  for (let i = Math.round(index(4000)); i < N; i++) expect(Math.abs(jagged[i] - smooth[i])).toBeLessThan(2.5)
  for (let i = Math.round(index(16000)); i < N; i++) expect(jagged[i]).toBe(jagged[N - 1])
  // A 3 dB step over an octave at 200 Hz is the headphone's and stays.
  expect(at(correctionFor(difference(f => f < 200 ? 3 : 0)), 100)).toBeCloseTo(3)
})

test('the starting EQ ignores overall level and stays within its limits', () => {
  const rough = (f: number) => 14 * Math.sin(3 * Math.log2(f)) + (f > 8000 ? 25 : 0)
  const gain = correctionFor(difference(rough)), shifted = correctionFor(difference(f => rough(f) + 40))
  for (let i = 0; i < N; i++) {
    expect(Math.abs(gain[i] - shifted[i])).toBeLessThan(1e-9)
    expect(gain[i]).toBeGreaterThan(-12.001)
    expect(gain[i]).toBeLessThan(10.001)
    if (hz(i) > 14000) expect(gain[i]).toBeLessThan(8.5)
  }
})
