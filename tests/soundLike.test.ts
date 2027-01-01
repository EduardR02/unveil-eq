import { expect, spyOn, test } from 'bun:test'
import { correctionFor, diamond, diamondModels, diamondTarget } from '../src/diamond'
import { add, flat, hz, index, type Curve } from '../src/grid'
import { alignedResponse, parseMeasurement } from '../src/measurement'
import { fresh } from '../src/session'
import { carryOver, graphFor, graphOf, graphPoints, pack, packDiamond, toGraph, type SharedEQ } from '../src/sharedEQ'
import { triedCurve, tryHeadphone } from '../src/sharedSession'
import { measured } from '../worker/eqs'

// Hz and dB from AutoEq 7ae0f56, measurements/oratory1990/data/over-ear. Straight
// lines between these points stay within 0.3 dB of the full measurements.
const nano = 'HIFIMAN Ananda Nano', other = 'Sennheiser HD 600'
const samples: Record<string, string> = {
  [nano]: `
20,-0.77 21.02,-0.70 22.76,-0.65 29.78,-0.47 40.14,-0.37 54.10,-0.16 66.01,0.28 80.54,0.23 93.51,0.14 98.28,0.09
100.25,0.09 104.32,0.05 119.92,-0.14 146.32,-1.37 178.54,-2.80 191.42,-2.80 199.19,-2.68 203.19,-2.59 209.35,-2.45 240.64,-1.87
324.35,-1.49 437.18,-0.93 473.40,-1.03 492.62,-1.12 502.52,-1.16 512.62,-1.16 538.77,-1.06 613.17,-0.79 718.99,-1.58 770.86,-1.54
877.31,-0.51 950,-0.05 978.78,0 1018.53,0 1049.39,-0.05 1306.19,-0.91 1593.80,0.13 1887.55,1.28 1964.19,1.77 2003.67,2.05
2043.94,2.33 2148.20,3.22 2372.95,5.49 2621.22,7.44 2810.30,8.41 2924.41,8.57 3013.02,8.57 3104.32,8.51 3198.38,8.33 3533.01,8.39
3902.64,8.77 4761.96,6.68 5639.61,4.38 6418.40,6.23 7160.81,4.61 7831.67,6.19 7989.08,6.11 8149.67,5.38 8313.47,4.00 8651.03,-0.08
8824.92,-1.92 9092.32,-3.86 9651.68,-5.71 9845.68,-5.62 10043.58,-4.92 10555.91,-1.65 11544.84,4.57 12013.6,5.36 12501.41,4.02 12880.21,2.18
13809.33,-4.97 14370.04,-7.90 14805.47,-9.03 15254.09,-9.43 15716.30,-7.92 16683.17,-2.53 17188.69,-1.79 18246.14,-3.50 19562.33,-8.40 19955.54,-9.19`,
  [other]: `
20,-7.88 45.23,-2.58 98.28,-0.42 133.79,-0.23 399.73,-1.44 877.31,-0.53 1964.19,4.21 2953.65,9.05 3395.15,9.70 3713.22,8.77
4268.26,5.79 4857.67,6.48 5419.55,5.90 5752.96,4.73 6418.4,1.30 6745.8,0.31 7089.91,0.33 7677.35,1.17 7909.98,0.99 8396.61,-0.65
9275.08,-6.52 9556.12,-7.57 9845.68,-7.11 10451.39,-4.10 10768.08,-3.41 11776.89,-5.22 13009.01,-4.36 14370.04,-6.71 14953.52,-7.21 16850.01,-5.21
17534.18,-6.17 19176.88,-9.82 19955.54,-10.58`,
}

const csv = (name: string) => ['frequency,raw', ...samples[name].trim().split(/\s+/)].join('\n')
const target = diamondTarget('oratory1990/over-ear')!

test('the list draws an EQ for other headphones about as it plays on yours', async () => {
  const lines = (await Bun.file(new URL('../worker/diamond.txt', import.meta.url)).text()).split(/\r?\n/)
  const names = (await Bun.file(new URL('../public/autoeq.txt', import.meta.url)).text()).trim().split(/\r?\n/)
  // Run bun scripts/listDiamond.ts after a change to the models or to Diamond.
  expect(lines.map(line => line.length)).toEqual(names.map(name => measured(name) ? (graphPoints + 1) / 2 : 0))
  const [from, to] = [other, nano].map(name => {
    const curve = correctionFor(parseMeasurement(csv(name)).map((db, i) => target(i) - db)), saved = lines[names.indexOf(name)]
    const made = packDiamond(curve)
    for (let i = 0; i < made.length; i++) expect(Math.abs(made.charCodeAt(i) - saved.charCodeAt(i))).toBeLessThanOrEqual(1)
    return curve
  })
  const warm = flat().map((_, i) => 5 / (1 + (hz(i) / 120) ** 2))
  const eq: SharedEQ = { model: other, start: 'none', base: null, preference: pack(add(from, warm)), manual: [{ type: 'PK', freq: 3000, gain: -3, q: 2 }] }
  const row = { id: '', name: '', by: '', model: other, published: 0, tries: 0, likes: 0, graph: graphOf(eq), diamond: packDiamond(from) }
  const plays = toGraph(carryOver(eq, nano, from, to)), off = (graph: number[]) => Math.max(...graph.map((tenths, i) => Math.abs(tenths - plays[i]))) / 10
  expect(off(graphFor(row, packDiamond(to)))).toBeLessThan(1.5)
  expect(off(row.graph)).toBeGreaterThan(4)
  // On the same model, and without a measurement of either, it's as published.
  expect(graphFor(row, row.diamond).every((tenths, i) => tenths === row.graph[i])).toBe(true)
  expect(graphFor(row)).toEqual(row.graph)
  expect(graphFor({ ...row, diamond: undefined }, packDiamond(to))).toEqual(row.graph)
})

test('an Ananda Nano can sound like an HD 600 without EQ', async () => {
  const local = spyOn(globalThis, 'fetch').mockImplementation(async input => {
    if (input === './autoeq.txt') return new Response(Bun.file(new URL('../public/autoeq.txt', import.meta.url)))
    const name = decodeURIComponent(String(input).split('/').pop()!).replace('.csv', '')
    return new Response(csv(name))
  })
  try {
    const names = await diamondModels()
    expect(names).toContain(other)
    expect(names).not.toContain('1Custom SA02') // no measurement

    const mine = parseMeasurement(csv(nano)), theirs = parseMeasurement(csv(other)), wanted = alignedResponse(theirs)
    const tried = await tryHeadphone(other, nano), correct = (measured: Curve) => correctionFor(measured.map((db, i) => target(i) - db))
    expect(tried.from).toEqual(correct(theirs))
    expect(tried.to).toEqual(await diamond(nano))
    // Another test may have loaded the Nano with fewer points.
    const eq = triedCurve({ ...fresh(), name: nano }, { ...tried, to: correct(mine) })
    const before = alignedResponse(mine), after = alignedResponse(mine, eq)
    const off = (curve: Curve, low: number, high: number) => {
      let sum = 0, count = 0
      for (let i = Math.ceil(index(low)); i <= index(high); i++, count++) sum += curve[i] - wanted[i]
      return Math.abs(sum / count)
    }
    for (const [low, high] of [[60, 200], [200, 600], [600, 2000], [2000, 4000], [4000, 8000], [8000, 12000]]) {
      expect(off(after, low, high)).toBeLessThan(0.5)
    }
    // The Nano has at least 2 dB more here. The limits on boosts leave some of it at both ends.
    for (const [low, high] of [[20, 60], [4000, 8000], [8000, 12000], [12000, 16000]]) {
      expect(off(before, low, high)).toBeGreaterThan(2)
      expect(off(after, low, high)).toBeLessThan(off(before, low, high) * 0.65)
    }
  } finally {
    local.mockRestore()
  }
})
