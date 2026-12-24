// bun scripts/diamond.ts — extract fixture compatibility and each source's offset from the target's coordinates.
import { join } from 'node:path'
import { at, flat, index, N, OCT, type Curve } from '../src/grid'
import { alignedResponse, parseMeasurement } from '../src/measurement'
import { revision } from '../src/measurementIndex'

const repository = 'https://raw.githubusercontent.com/jaakkopasanen/AutoEq'
async function get(url: string) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`)
  return res
}

type Response = { frequency: number[]; raw: number[] }
type PairMember = {
  label: string
  recommended: { source: string; rig?: string; form: string }[]
  fr: Response
}
const curves = await (await get(`${repository}/${revision}/webapp/data/targets.json`)).json() as PairMember[]
const sources: Record<string, string> = {}
const pairOffset: Record<string, Curve> = {}

// Subtract matched versions on their original grid so the common acoustic
// reference cancels. In fixture coordinates: raw + EQ = Diamond + offset.
function offset(native: Response, fixture: Response) {
  const x = native.frequency.map(index)
  const delta = fixture.raw.map((db, i) => db - native.raw[i])
  const curve = flat()
  for (let i = 0, j = 0; i < N; i++) {
    while (j + 1 < x.length && x[j + 1] <= i) j++
    curve[i] = j + 1 === x.length ? delta[j]
      : delta[j] + (delta[j + 1] - delta[j]) * (i - x[j]) / (x[j + 1] - x[j])
  }
  const at1k = at(curve, 1000)
  return curve.map(db => db - at1k)
}

for (const [form, label] of [['over-ear', 'Harman over-ear 2018'], ['in-ear', 'AutoEq in-ear']]) {
  const native = curves.find(c => c.label === label)!
  const hms = curves.find(c => c.label === `HMS II.3 ${label}`)!
  pairOffset[form] = offset(native.fr, hms.fr)
  for (const curve of [native, hms]) {
    for (const entry of curve.recommended) {
      // No public crinacle measurement CSVs. Rtings also uses other rigs;
      // only its HMS paths match these pairs, despite missing rig metadata.
      if (entry.form !== form || entry.source === 'crinacle') continue
      const rig = entry.source === 'Rtings' ? 'HMS II.3' : entry.rig
      const key = `${entry.source}/${rig ? rig + ' ' : ''}${form}`
      sources[key] = curve === native ? 'native' : key
    }
  }
}

// The matched targets miss much of what separates the HMS sources from the
// others: over-ears read 4 to 7 dB higher there from 8 to 10 kHz. Average the
// difference over models that both have measured. The rest is left alone.
type File = { path: string; model: string; source: string }
type Tree = { truncated: boolean; tree: { path: string; sha: string }[] }
const api = 'https://api.github.com/repos/jaakkopasanen/AutoEq/git/trees'
const root = await (await get(`${api}/${revision}`)).json() as Tree
const files = await (await get(`${api}/${root.tree.find(t => t.path === 'measurements')!.sha}?recursive=1`)).json() as Tree
if (files.truncated) throw new Error('AutoEq’s file list is incomplete.')

const models = new Map<string, File[]>() // by form and name
for (const { path } of files.tree) {
  const match = /^([^/]+)\/data\/(over-ear|in-ear)\/(?:(.+)\/)?([^/]+)\.csv$/.exec(path)
  if (!match) continue
  const [, folder, form, rig, model] = match
  const source = `${folder === 'rtings' ? 'Rtings' : folder}/${rig ? rig + ' ' : ''}${form}`
  if (!sources[source]) continue
  const key = `${form}/${model}`, list = models.get(key) ?? []
  if (!list.some(file => file.source === source)) list.push({ path, model, source })
  models.set(key, list)
}
// Over-ears have one large native source. In-ear couplers agree well enough to pool.
const isReference = (source: string) => source.endsWith('/over-ear') ? source === 'oratory1990/over-ear' : sources[source] === 'native'
const jobs = [...models.values()].map(list => ({
  fixtures: list.filter(file => sources[file.source] !== 'native'), references: list.filter(file => isReference(file.source)),
})).filter(job => job.fixtures.length && job.references.length)

const load = async ({ path }: File) =>
  parseMeasurement(await (await get(`${repository}/${revision}/measurements/${path.split('/').map(encodeURIComponent).join('/')}`)).text())
const total: Record<string, { sum: Curve; count: number }> = {}
await Promise.all(Array.from({ length: 12 }, async () => {
  for (let job = jobs.pop(); job; job = jobs.pop()) {
    const references = await Promise.all(job.references.map(load))
    for (const file of job.fixtures) {
      const measured = await load(file)
      const extra = alignedResponse(measured.map((db, i) => db - references.reduce((sum, c) => sum + c[i], 0) / references.length))
      const entry = total[file.source] ??= { sum: flat(), count: 0 }
      entry.count++
      for (let i = 0; i < N; i++) entry.sum[i] += extra[i]
    }
  }
}))

// Six points per octave. Sources with few shared models move less from the matched target.
const step = OCT / 6, prior = 6
const calibration: Record<string, number[]> = {}
for (const [source, { sum, count }] of Object.entries(total).sort(([a], [b]) => a < b ? -1 : 1)) {
  const pair = pairOffset[source.split('/')[1].replace('HMS II.3 ', '')]
  const curve = alignedResponse(pair).map((db, i) => (db * prior + sum[i]) / (count + prior))
  calibration[source] = Array.from({ length: (N - 1) / step + 1 }, (_, p) => {
    let db = 0, weight = 0
    for (let i = Math.max(0, (p - 1) * step); i <= Math.min(N - 1, (p + 1) * step); i++) {
      const w = step - Math.abs(i - p * step)
      db += w * curve[i]
      weight += w
    }
    return Math.round(db / weight * 100) / 100
  })
  console.log(`${source}: ${count} shared models`)
}
await Bun.write(join(import.meta.dir, '../src/fixtures.json'), JSON.stringify({ sources, calibration }))
