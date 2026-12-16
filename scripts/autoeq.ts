// bun scripts/autoeq.ts — regenerate the local library from AutoEq's recommended presets.
import { join } from 'node:path'
import { clamp } from '../src/grid'

const revision = '7ae0f56d53074872b028649617a22bbb4232feb7'
const repo = 'https://github.com/jaakkopasanen/AutoEq'
const dest = join(import.meta.dir, '../public')
async function download(path: string) {
  const res = await fetch(`https://raw.githubusercontent.com/jaakkopasanen/AutoEq/${revision}/${path}`)
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
  return res
}

const [zip, index, license] = await Promise.all([
  download('results/hesuvi.zip').then(async res => Buffer.from(await res.arrayBuffer())),
  download('results/README.md').then(res => res.text()),
  download('LICENSE').then(res => res.text()),
])

// This exact archive contains only uncompressed, fixed-size local headers + names + data.
// Read sequentially: extracting by path would overwrite duplicate manufacturer aliases.
if (Bun.SHA256.hash(zip, 'hex') !== '96cc6df6cad65523c120cfd263f2c42a32eeb8a14a82dbfda25f23699c50c00b')
  throw new Error('Unexpected AutoEq ZIP; check record format and model order')
function* presets() {
  for (let p = 0; zip.readUInt32LE(p) === 0x04034b50;) {
    const start = p + 30 + zip.readUInt16LE(p + 26) + zip.readUInt16LE(p + 28)
    p = start + zip.readUInt32LE(p + 18)
    yield zip.toString('utf8', start, p).slice('GraphicEQ: '.length).split('; ').map(pair => pair.split(' ').map(Number))
  }
}

// One shared source grid. Widen smoothing from ~1/10 to ~1/2 octave FWHM and
// reduce correction above 3.5 kHz, where fit and individual resonances dominate.
const bins = 121 // 20–20480 Hz, 12 per octave, in tenths of a dB
type Kernel = { taps: [number, number][]; total: number; strength: number }
function kernels(points: number[][]): Kernel[] {
  return Array.from({ length: bins }, (_, i) => {
    const f = 20 * 2 ** (i / 12)
    const t = clamp(Math.log2(f / 3500) / 1.5, 0, 1)
    const high = t * t * (3 - 2 * t)
    const sigma = 0.045 + 0.175 * high
    const taps: [number, number][] = []
    let total = 0
    for (let j = 0; j < points.length; j++) {
      const x = Math.log2(points[j][0] / f) / sigma
      if (Math.abs(x) > 4) continue
      const weight = Math.exp(-0.5 * x * x)
      taps.push([j, weight])
      total += weight
    }
    return { taps, total, strength: 1 - 0.55 * high }
  })
}

// AutoEq writes HeSuVi records in case-sensitive name order, but the recommended
// index is already in the case-insensitive order we want for display.
const names = Array.from(index.matchAll(/^- \[(.+?)\]\(\.\//gm), match => match[1])
const order = names.map((_, i) => i).sort((a, b) => names[a] < names[b] ? -1 : 1)
const data = new Int8Array(names.length * bins)
let filters: Kernel[] | undefined
let count = 0
for (const points of presets()) {
  filters ??= kernels(points)
  let offset = order[count++] * bins
  for (const { taps, total, strength } of filters) {
    let gain = 0
    for (const [j, weight] of taps) gain += points[j][1] * weight
    data[offset++] = Math.round(10 * strength * clamp(gain / total, -12, 9))
  }
}
if (count !== names.length) throw new Error('AutoEq index and preset counts differ')
await Promise.all([
  Bun.write(join(dest, 'autoeq.txt'), names.join('\n')),
  Bun.write(join(dest, 'autoeq.bin'), data),
  Bun.write(join(dest, 'autoeq-license.txt'), `Derived from AutoEq by Jaakko Pasanen\n${repo}/tree/${revision}/results\n\nRecommended HeSuVi GraphicEQ presets, smoothed, gain-limited and resampled.\n\n${license}`),
])
console.log(`Saved ${count} AutoEq presets`)
