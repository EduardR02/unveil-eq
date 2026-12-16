import { expect, test } from 'bun:test'
import { add, at, type Filter } from '../src/grid'
import { musicProfile } from '../src/musicProfile'
import { format, response } from '../src/peq'

test('APO exports round-trip both sections at the exported rate, including a flat EQ', () => {
  const correction: Filter[] = [{ type: 'PK', freq: 18200, gain: -3, q: 1.25 }]
  const preference: Filter[] = [{ type: 'LSC', freq: 110, gain: 4, q: 0.7 }]
  const exported = format(correction, preference, 44100)
  expect(musicProfile('\uFEFF' + exported)).toEqual({ curve: response([...correction, ...preference], 44100) })
  expect(musicProfile(format([], [], 48000))).toEqual({ curve: response([], 48000) })
})

test('older unnumbered APO shelves with explicit Q use the same centers as LSC and HSC', () => {
  const profile = musicProfile([
    'Channel: all', 'Preamp: +7 dB', 'Filter: ON LS Fc 100 Hz Gain 3 dB Q .71',
    'Filter 2: ON hs Fc 7000Hz Gain -2.5dB Q 1', 'Filter: OFF HP Fc 10 Hz',
  ].join('\n'))
  expect(profile).toEqual({ curve: response([
    { type: 'LSC', freq: 100, gain: 3, q: 0.71 },
    { type: 'HSC', freq: 7000, gain: -2.5, q: 1 },
  ], 48000) })
})

test('GraphicEQ honors signed gains, ignoring preamp, comments and disabled filters', () => {
  const { curve } = musicProfile('\uFEFF# Custom\r\nPreamp: -5 dB\r\nGraphicEQ: 20 -1; 80 -5; # bass\r\nFilter 1: OFF PK')
  expect(at(curve, 40)).toBe(-3)
})

test('correction CSV accepts gain pairs or AutoEq equalization, not raw measurements', () => {
  expect(at(musicProfile('20,3\n80,-1').curve, 40)).toBe(1)
  expect(at(musicProfile('\uFEFFfrequency,raw,equalization\r\n20,10,-3\r\n80,12,1').curve, 40)).toBe(-1)
  expect(() => musicProfile('frequency,raw\n20,10\n80,12')).toThrow('measurement')
})

test.each(['Overtone', 'EQ Unlocked'])('legacy %s presets still use their exported rate near Nyquist and ignore preamp and disabled filters', name => {
  const { curve } = musicProfile([
    `# ${name} - 44100 Hz`, 'Preamp: -8.00 dB', 'Filter 1: OFF PK Fc 250 Hz Gain -8 dB Q 2',
    'Filter 2: ON HSC Fc 17600 Hz Gain +4 dB Q 0.7 # air',
  ].join('\r\n'))
  const expected = response([{ type: 'HSC', freq: 17600, gain: 4, q: 0.7 }], 44100)
  expect(curve).toEqual(expected)
})

test('shared filters cascade with channel-specific sets even when numbers restart', () => {
  const { curve, right } = musicProfile([
    '\uFEFFChannel: all', 'Preamp: -9 dB', 'Filter 1: ON LSC Fc 90 Hz Gain 3 dB Q 0.7',
    'Channel: L', 'Filter 1: ON PK Fc 4000 Hz Gain -2 dB Q 6',
    'Channel: R', 'Filter 1: ON PK Fc 8000 Hz Gain 1 dB Q 9', 'Filter 2: OFF PK Fc 500 Hz Gain 6 dB Q 1',
    'Channel: ALL', 'Filter 2: ON HSC Fc 12000 Hz Gain -1 dB Q 1',
  ].join('\r\n'))
  const shared: Filter[] = [
    { type: 'LSC', freq: 90, gain: 3, q: 0.7 },
    { type: 'HSC', freq: 12000, gain: -1, q: 1 },
  ]
  expect(curve).toEqual(response([...shared, { type: 'PK', freq: 4000, gain: -2, q: 6 }], 48000))
  expect(right).toEqual(response([...shared, { type: 'PK', freq: 8000, gain: 1, q: 9 }], 48000))
})

test('only the preamp difference survives level matching, including repeated channel blocks', () => {
  const eq = 'Preamp: -10 dB\nChannel: L\nPreamp: -2 dB\nChannel: R\nPreamp: +1 dB\nChannel: L\nPreamp: -1 dB'
  const { curve, right } = musicProfile(`${eq}\nChannel: all\nGraphicEQ: 20 1; 80 3`)
  expect(at(curve, 40) - at(right!, 40)).toBe(-4)
  expect(at(curve, 80) - at(curve, 20)).toBe(2)
  expect(musicProfile(`${eq}\nPreamp: +4 dB\nChannel: all\nGraphicEQ: 20 1; 80 3`)).toEqual(musicProfile('GraphicEQ: 20 1; 80 3'))
})

test('one-sided EQ leaves the other ear untouched and separate GraphicEQ lines stay separate', () => {
  const rightOnly = musicProfile('Channel: R\nFilter: ON PK Fc 320 Hz Gain 2 dB Q 1')
  expect(at(rightOnly.curve, 320)).toBe(0)
  expect(at(rightOnly.right!, 320)).toBeCloseTo(2)
  const stereo = musicProfile('Channel: L\nGraphicEQ: 20 0; 80 2\nChannel: R\nGraphicEQ: 20 -3; 80 1')
  expect(at(stereo.curve, 40)).toBe(1)
  expect(at(stereo.right!, 40)).toBe(-1)
})

test('bad channel routing and unsafe right-channel gains invalidate the whole profile', () => {
  const shared = 'Channel: all\nFilter: ON PK Fc 320 Hz Gain 3 dB Q 1\n'
  for (const extra of ['Channel: L C', 'Channel: R\nInclude: external.txt', 'Channel: R\nPreamp: -100 dB',
    'Channel: R\nFilter: ON PK Fc 320 Hz Gain 59 dB Q 1']) {
    expect(() => musicProfile(shared + extra)).toThrow()
  }
})

test('unsupported or invalid bands cannot silently produce a partial comparison profile', () => {
  const valid = 'Filter 1: ON PK Fc 900 Hz Gain 2 dB Q 1\n'
  for (const bad of ['HP Fc 100 Hz', 'HSC Fc 24500 Hz Gain 2 dB Q 2', 'PK Fc 700 Hz Gain 1 dB Q 0',
    'LS Fc 100 Hz Gain 2 dB', 'HS Fc 7000 Hz Gain 2.3.4 dB Q 1']) {
    expect(() => musicProfile(`${valid}Filter 2: ON ${bad}`)).toThrow()
  }
})

test('supports LSQ, HSQ, PEQ and BW Oct peaking filters and cascades GraphicEQ with parametric bands', () => {
  const bw = 0.5, freq = 1000, rate = 48000
  const w0 = 2 * Math.PI * freq / rate
  const expectedQ = 1 / (2 * Math.sinh(Math.LN2 / 2 * bw * w0 / Math.sin(w0)))
  const profile = musicProfile([
    'Filter 1: ON LSQ Fc 105 Hz Gain 4.5 dB Q 0.71',
    'Filter 2: ON HSQ Fc 8000 Hz Gain -2 dB Q 0.8',
    `Filter 3: ON PEQ Fc ${freq} Hz Gain 3 dB BW Oct ${bw}`,
  ].join('\n'))
  expect(profile).toEqual({ curve: response([
    { type: 'LSC', freq: 105, gain: 4.5, q: 0.71 },
    { type: 'HSC', freq: 8000, gain: -2, q: 0.8 },
    { type: 'PK', freq, gain: 3, q: expectedQ },
  ], rate) })

  const combined = musicProfile('GraphicEQ: 20 1; 80 3\nFilter 1: ON PK Fc 40 Hz Gain 2 dB Q 4')
  const expectedCombined = add(musicProfile('GraphicEQ: 20 1; 80 3').curve, response([{ type: 'PK', freq: 40, gain: 2, q: 4 }], 48000))
  expect(combined.curve).toEqual(expectedCombined)
  expect(() => musicProfile('Filter 1: ON LSC Fc 100 Hz Gain 2 dB BW Oct 1')).toThrow()
})

test('GraphicEQ cannot hide duplicate GraphicEQ, unsupported commands or malformed data', () => {
  const graphic = 'GraphicEQ: 20 1; 80 -2'
  for (const other of [graphic, 'Include: eq.txt', 'Preamp: -3..5 dB', 'Filter: ON HP Fc 80 Hz']) {
    expect(() => musicProfile(`${graphic}\n${other}`)).toThrow()
    expect(() => musicProfile(`${other}\n${graphic}`)).toThrow()
  }
  expect(() => musicProfile(`${graphic}\rChannel: C`)).toThrow()
  expect(() => musicProfile(`${graphic}\rChannel: L\r${graphic}`)).toThrow()
  expect(() => musicProfile('GraphicEQ: 20 1; 80 NaN')).toThrow()
  expect(() => musicProfile('Preamp: -1 dB\nFilter: OFF PK')).toThrow('No active filters')
})
