import { expect, test } from 'bun:test'
import { parseBaseline } from '../src/baseline'
import { at } from '../src/grid'

test('AutoEq imports the signed correction, not the measurement, error or equalized response', () => {
  const curve = parseBaseline(`frequency,raw,error,equalization,equalized_raw,target
40,-4,-7,6,2,3
160,2,4,-4,-2,-2`)
  expect(at(curve, 20)).toBe(6)
  expect(at(curve, 80)).toBe(1)
  expect(at(curve, 16000)).toBe(-4)
})

test('GraphicEQ retains negative headroom and ignores a separate preamp', () => {
  const curve = parseBaseline('Preamp: -8 dB\r\nGraphicEQ: 20 -1.5; 80 -5.5; 320 -1.5;\r\n')
  expect(at(curve, 40)).toBe(-3.5)
  expect(at(curve, 80)).toBe(-5.5)
})

test('quoted frequency and gain columns can be out of order', () => {
  const curve = parseBaseline('\uFEFF"Gain (dB)","Frequency (Hz)"\n"-1","160"\n"+3","40"')
  expect(at(curve, 80)).toBe(1)
  expect(at(parseBaseline('160,-1\n40,+3'), 80)).toBe(1)
})

test('extreme gain is rejected rather than clipped or passed on to DSP', () => {
  expect(() => parseBaseline('20,100\n40,1')).toThrow('36')
  expect(() => parseBaseline('GraphicEQ: 20 1; 40 -1e200')).toThrow('36')
  expect(at(parseBaseline('20,-36\n40,36'), 40)).toBe(36)
})

test('rejects measurements and ambiguous or broken corrections', () => {
  for (const text of [
    'frequency,raw\n20,10\n80,8', 'frequency,error,equalized_raw\n20,10,5\n80,8,2',
    '20,0,9\n40,1,7', '20,\n40,1', '20,0\n20,2', '0,1\n80,2', 'GraphicEQ: 20 1; 40 NaN',
  ]) expect(() => parseBaseline(text)).toThrow()
})
