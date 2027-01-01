import { flat, index, N } from './grid'
import type { Curve } from './grid'
import { reloadIfGone } from './outdated'

declare const AUTOEQ_TXT_URL: string | undefined
declare const AUTOEQ_BIN_URL: string | undefined
const autoeqUrls = {
  txt: typeof AUTOEQ_TXT_URL !== 'undefined' ? AUTOEQ_TXT_URL : './autoeq.txt',
  bin: typeof AUTOEQ_BIN_URL !== 'undefined' ? AUTOEQ_BIN_URL : './autoeq.bin',
}

async function asset(kind: keyof typeof autoeqUrls) {
  const res = await fetch(autoeqUrls[kind])
  if (!res.ok) {
    void reloadIfGone(autoeqUrls[kind])
    throw new Error(`Couldn’t load the AutoEq library (HTTP ${res.status}).`)
  }
  return res
}

let names: Promise<string[]> | undefined
let presets: Promise<Int8Array> | undefined

function catalog() {
  // Row order is part of the binary format, even if a caller sorts the model list.
  names ??= asset('txt').then(res => res.text()).then(text => text.trim().split(/\r?\n/))
    .catch(err => { names = undefined; throw err })
  return names
}

export async function models(): Promise<string[]> {
  return (await catalog()).slice()
}

export async function baseline(name: string): Promise<Curve> {
  const list = await catalog()
  const model = list.indexOf(name)
  if (model < 0) throw new Error(`Unknown AutoEq model: ${name}`)
  presets ??= asset('bin').then(res => res.arrayBuffer()).then(buf => new Int8Array(buf))
    .catch(err => { presets = undefined; throw err })
  const data = await presets
  const bins = 121 // tenths of a dB, logarithmic from 20 to 20480 Hz
  const start = model * bins
  // Only the first headphones have a correction. Sessions saved before Diamond can use it.
  if (start + bins > data.length) throw new Error(`No AutoEq correction for ${name}`)
  const curve = flat()
  for (let i = 0; i < N; i++) {
    const p = i * (bins - 1) / (N - 1)
    const j = Math.min(Math.floor(p), bins - 2)
    const a = data[start + j]
    curve[i] = (a + (p - j) * (data[start + j + 1] - a)) / 10
  }
  return curve
}

const unknown = 'This doesn’t look like an EQ file.'
const format = 'Use an Equalizer APO file, a GraphicEQ line or a correction CSV (Hz, dB).'

export function parseBaseline(text: string): Curve {
  const graphic = /^\s*GraphicEQ\s*:\s*(.+)$/im.exec(text)
  const rows = graphic
    ? graphic[1].trim().replace(/;$/, '').split(';')
    : text.trim().split(/\r?\n/).filter(line => !/^\s*(?:#|$)/.test(line))
  if (rows.length < 2) throw new Error(`${unknown} ${format}`)

  const separator = graphic ? /\s+/ : rows[0].match(/[,;\t]/)?.[0] ?? /\s+/
  const points: [number, number][] = []
  let frequency = 0, gain = 1, columns = 2
  for (let i = 0; i < rows.length; i++) {
    const values = rows[i].trim().split(separator).map(s => s.trim().replace(/^"(.*)"$/, '$1'))
    if (i === 0 && !graphic && !Number.isFinite(Number(values[0]))) {
      const header = values.map(s => s.toLowerCase().replace(/[^a-z]/g, ''))
      frequency = header.findIndex(s => /^(?:freq(?:uency)?(?:hz)?|hz)$/.test(s))
      gain = header.indexOf('equalization')
      if (gain < 0) gain = header.findIndex(s => /^(?:gain(?:db)?|correction(?:db)?|db)$/.test(s))
      if (frequency < 0 || gain < 0) throw new Error(`${frequency < 0 ? unknown : 'Expected a correction, not a measurement.'} ${format}`)
      columns = header.length
      continue
    }
    const f = Number(values[frequency]), db = Number(values[gain])
    const bin = index(f)
    if (values.length !== columns || !values[gain] || !Number.isFinite(f) || f <= 0 || !Number.isFinite(bin) || !Number.isFinite(db))
      throw new Error(`${i ? `Couldn’t read entry ${i + 1}.` : unknown} ${format}`)
    if (Math.abs(db) > 36) throw new Error('Correction gains must be between −36 and +36 dB.')
    points.push([bin, db])
  }
  if (points.length < 2) throw new Error('Provide at least two frequency and gain pairs.')
  points.sort((a, b) => a[0] - b[0])
  for (let i = 1; i < points.length; i++) {
    if (points[i][0] === points[i - 1][0]) throw new Error('Duplicate frequency in correction.')
  }

  // Linear dB interpolation on the log-frequency grid, holding both endpoints.
  const curve = flat()
  let j = 0
  for (let i = 0; i < N; i++) {
    while (j < points.length && points[j][0] < i) j++
    if (j === 0) curve[i] = points[0][1]
    else if (j === points.length) curve[i] = points[j - 1][1]
    else {
      const [x, a] = points[j - 1], [y, b] = points[j]
      curve[i] = a + (b - a) * (i - x) / (y - x)
    }
  }
  return curve
}
