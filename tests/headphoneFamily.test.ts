import { expect, test } from 'bun:test'
import { headphoneFamily } from '../src/headphoneFamily'

test.each([
  'Ananda BT', 'Arya Stealth Magnet Version', 'Edition X V2', 'Edition XS', 'Edition XX',
  'HE1000 Stealth', 'HE1000se (Dekoni fenestrated sheepskin earpads)', 'Audivina', 'Jade II', 'Shangri-La',
])('HIFIMAN %s uses the tall earcups', model => {
  expect(headphoneFamily(`HIFIMAN ${model}`)).toBe('hifiMan')
})

test.each([
  ['Sennheiser HD 580 precision', 'hd600'],
  ['Sennheiser HD 58X', 'hd600'],
  ['Sennheiser HD600 (2020)', 'hd600'],
  ['Sennheiser HD 650 (pre-2020, worn earpads)', 'hd600'],
  ['Sennheiser HD 660 S', 'hd600'],
  ['Sennheiser HD 660S (Dekoni Fenestrated Sheepskin Earpads)', 'hd600'],
  ['Sennheiser HD 660S2', 'hd600'],
  ['Sennheiser HD 6XX', 'hd600'],
  ['Sennheiser HD800 (SDR mod)', 'hd800'],
  ['Sennheiser HD 800 S (serial number 01067)', 'hd800'],
  ['Sennheiser HD 8XX', 'hd800'],
  ['Beyerdynamic DT770 Pro X Limited Edition', 'dt770'],
  ['Beyerdynamic DT 880 Black Edition', 'dt770'],
  ['Beyerdynamic DT 990 Pro (250 Ohm)', 'dt770'],
  ['Apple AirPods Max (3rd party pleather earpads)', 'airPodsMax'],
])('%s retains its family artwork', (name, family) => {
  expect(headphoneFamily(name)).toBe(family)
})

test.each([
  '', 'HIFIMAN Edition S (open back)', 'HIFIMAN HE400se', 'HIFIMAN Sundara', 'HIFIMAN Susvara Unveiled',
  'HIFIMAN RE800', 'HIFIMAN Shangri-La Jr', 'Sennheiser HD 620S', 'Sennheiser HD 820', 'Superlux HD 660',
  'Sennheiser IE 800', 'Beyerdynamic DT 900 Pro X', 'Beyerdynamic DT1990 (Dekoni Elite velour earpads)',
  'Apple AirPods Pro 2 (ANC mode)', 'Sennheiser HD 600.cfg',
])('no specific illustration for "%s"', name => {
  expect(headphoneFamily(name)).toBe('generic')
})
