import { expect, spyOn, test } from 'bun:test'
import { bookEntries, collections, lacking, merge, reviewerCSV, reviewers, spelling, type Found, type Row } from '../scripts/headphones'
import { baseline } from '../src/baseline'
import { fixtureAt, loadMeasurement, measurementSource, parseMeasurement } from '../src/measurement'
import { catalogFingerprint } from '../src/measurementCatalog'
import { fixtures } from '../src/measurementIndex'
import { at } from '../src/grid'
import { alphabetical, indexModels, matchModels } from '../src/ModelPicker'

const read = (path: string) => Bun.file(new URL(`../${path}`, import.meta.url)).text()
const names = (await read('public/autoeq.txt')).trim().split(/\r?\n/)
const listed = (await read('scripts/models.txt')).split(/\r?\n/).filter(line => line && line[0] !== '#').map(line => line.split('\t'))
const first = 6033 // the headphones from before the list could grow

test('the first headphones keep their name, place, measurement and correction', async () => {
  expect(names.length).toBeGreaterThan(first)
  expect(catalogFingerprint(names.slice(0, first))).toBe(2773241529)
  const used = names.slice(0, first).map((_, row) => fixtureAt(row)?.join(' ') ?? '')
  // Change this number only after looking at what bun run headphones --accept would change.
  expect(catalogFingerprint(used)).toBe(397269265)
  const corrections = await Bun.file(new URL('../public/autoeq.bin', import.meta.url)).bytes()
  expect(corrections).toHaveLength(first * 121)
  expect(Bun.SHA256.hash(corrections, 'hex')).toBe('50450dcc007ce0943eae9ab4e17ee2f3eeb89b9e3fb8fadcb3c2ec31cf4a5cc5')
})

test('every new name has a source and is listed once', () => {
  expect(new Set(names).size).toBe(names.length)
  // Some are only listed with their earpads or nozzles.
  const known = new Set(names.slice(0, first).flatMap(name => [spelling(name), spelling(name.replace(/ \(.*/, ''))]))
  for (const [name, source] of listed) {
    expect(names).toContain(name)
    expect(source).toStartWith('https://')
    expect(known.has(spelling(name))).toBe(false)
  }
})

test('new headphones are found by search', () => {
  const entries = indexModels(alphabetical(names.slice()))
  for (const query of ['HE600', 'he 600']) expect(matchModels(entries, query)[0]).toBe('HIFIMAN HE600')
  expect(matchModels(entries, 'ananda unveiled')).toEqual(['HIFIMAN Ananda Unveiled'])
  expect(matchModels(entries, 'XV')[0]).toBe('HIFIMAN Edition XV')
  expect(matchModels(entries, 'airpods pro 3')[0]).toBe('Apple AirPods Pro 3')
  expect(matchModels(entries, 'hd 600')[0]).toBe('Sennheiser HD 600')
  // They're between the others, not after them.
  expect(alphabetical(names.slice(0, first))).toEqual(names.slice(0, first))
  const unveiled = matchModels(entries, 'unveiled')
  expect(unveiled).toEqual(unveiled.toSorted())
})

test('a headphone without a measurement has no measurement, target or correction', async () => {
  const requests: string[] = []
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async input => {
    requests.push(String(input))
    return new Response(Bun.file(new URL(`../public/${input}`, import.meta.url)))
  })
  try {
    const without = names.find((_, row) => row >= first && !fixtureAt(row))!
    expect(await measurementSource(without)).toBeNull()
    await expect(loadMeasurement(without)).rejects.toThrow('No published')
    await expect(baseline(without)).rejects.toThrow('No AutoEq correction')
    expect(await baseline(names[first - 1])).toHaveLength((await baseline(names[0])).length)
    expect(requests.every(url => url.startsWith('./autoeq.'))).toBe(true)
  } finally { fetch.mockRestore() }
})

const found = (file: string, sha = 'a', directory = 'measurements/oratory1990/data/over-ear'): Found => ({ directory, key: 'oratory1990/over-ear', file, sha })

test('an update only adds names, and says what would change for the others', () => {
  const before: Row[] = [{ name: 'A 1', found: found('A 1') }, { name: 'B 2', found: found('B 2') }, { name: 'C 3', found: null },
    { name: 'D 4', found: found('D 4') }, { name: 'E 5', found: null }]
  const after = new Map([['A 1', found('A 1')], ['Aa', found('Aa')], ['D 4', found('D 4', 'b')], ['E5', found('E5')], ['A1', found('A1')]])
  const { rows, added, renamed, changes } = merge(before, after, [new Map([['C3', found('C3', 'c', 'other/repo/1/x')]])], ['Zz', 'aa', 'A 1'])
  expect(rows.map(row => row.name)).toEqual(['A 1', 'B 2', 'C 3', 'D 4', 'E 5', 'Aa', 'Zz'])
  expect(added).toEqual(['Aa', 'Zz'])
  expect(renamed).toEqual([['E 5', 'E5'], ['A 1', 'A1'], ['Aa', 'aa']])
  expect(changes).toEqual([{ name: 'B 2', what: 'lost' }, { name: 'C 3', what: 'measured' }, { name: 'D 4', what: 'edited' }, { name: 'E 5', what: 'measured' }])
  // Another spelling only fills a gap, and keeps our name.
  expect(rows[0].found!.file).toBe('A 1')
  expect(rows[4].found!.file).toBe('E5')
  expect(rows.at(-1)!.found).toBeNull()
  expect(merge(before, new Map(before.map(row => [row.name, row.found])), [], []).changes).toEqual([])
})

test('brackets are part of a name, because they have a variant or how it was measured', () => {
  expect(spelling('Sennheiser HD600')).toBe(spelling('Sennheiser HD 600'))
  expect(spelling('Sennheiser Momentum 2.0 Wireless')).not.toBe(spelling('Sennheiser Momentum 2.0 (wireless)'))
})

test('no measurement is used without permission', () => {
  const allowed = [...collections, ...reviewers].filter(source => source.allowed).map(source => 'key' in source ? source.key : source.source)
  for (const [directory, key] of fixtures) {
    if (!/^(?:measurements|results)\//.test(directory)) expect(allowed.some(source => key.startsWith(source))).toBe(true)
  }
})

test('a reviewer’s database can be read once it’s allowed', () => {
  const book = [{ name: 'Hifiman', phones: ['Arya', { name: 'HE600', file: 'HE600 **' }, { name: ['Sundara', 'x'], file: ['Sundara', 'Sundara **'] }] }]
  expect(bookEntries(book)).toEqual([{ name: 'Hifiman Arya', files: ['Arya'] }, { name: 'Hifiman HE600', files: ['HE600 **'] },
    { name: 'Hifiman Sundara', files: ['Sundara', 'Sundara **'] }])
  const curve = parseMeasurement(reviewerCSV(['* Freq(Hz); SPL(dB)\r\n20.0; 90\r\n1000; 80\r\n20000; 70', '* x\n20 94 1.5\n1000 82 0\n20000 70 0']))
  expect(at(curve, 20)).toBeCloseTo(11, 1)
  expect(at(curve, 1000)).toBeCloseTo(0)
  expect(() => reviewerCSV([])).toThrow()
  expect(() => reviewerCSV(['20 1\n1000 1', '20 1\n2000 1'])).toThrow()
})

test('models several reviewers measured are suggested unless we have them in another spelling', () => {
  const book = (...phones: string[]) => [{ name: 'Hifiman', phones }]
  expect(lacking([book('HE600', 'HE-1'), book('HE 600 (sample 2)', 'Arya'), book('he600', 'Arya')], ['HIFIMAN Arya'])).toEqual(['Hifiman HE600'])
  expect(lacking([book('HE600'), book('HE600'), book('HE600')], ['HIFIMAN HE-600'])).toEqual([])
})
