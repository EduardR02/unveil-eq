// bun scripts/diamond.ts — extract fixture compatibility and relative instrument offsets.
import { join } from 'node:path'
import { at, flat, index, N } from '../src/grid'

const revision = '7ae0f56d53074872b028649617a22bbb4232feb7'
const res = await fetch(`https://raw.githubusercontent.com/jaakkopasanen/AutoEq/${revision}/webapp/data/targets.json`)
if (!res.ok) throw new Error(`Fixture data: HTTP ${res.status}`)

type Response = { frequency: number[]; raw: number[] }
type PairMember = {
  label: string
  recommended: { source: string; rig?: string; form: string }[]
  fr: Response
}
const curves = await res.json() as PairMember[]
const sources: Record<string, string> = {}
const calibration: Record<string, number[]> = {}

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
  return Array.from(curve, db => Math.round((db - at1k) * 1000) / 1000)
}

for (const [form, label] of [['over-ear', 'Harman over-ear 2018'], ['in-ear', 'AutoEq in-ear']]) {
  const native = curves.find(c => c.label === label)!
  const hms = curves.find(c => c.label === `HMS II.3 ${label}`)!
  const key = `HMS II.3 ${form}`
  calibration[key] = offset(native.fr, hms.fr)
  for (const curve of [native, hms]) {
    for (const entry of curve.recommended) {
      // No public crinacle measurement CSVs. Rtings also uses other rigs;
      // only its HMS paths match these pairs, despite missing rig metadata.
      if (entry.form !== form || entry.source === 'crinacle') continue
      const rig = entry.source === 'Rtings' ? 'HMS II.3' : entry.rig
      sources[`${entry.source}/${rig ? rig + ' ' : ''}${form}`] = curve === native ? 'native' : key
    }
  }
}
await Bun.write(join(import.meta.dir, '../src/fixtures.json'), JSON.stringify({ sources, calibration }))
