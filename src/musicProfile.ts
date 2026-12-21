import { parseBaseline } from './baseline'
import { add, flat, type Curve, type Filter } from './grid'
import { response } from './peq'

const filterLine = /^Filter(?:\s*\d+)?\s*:\s*ON\s+(PK|PEQ|[LH]S[CQ]?)\s+Fc\s+([\d.]+)\s*Hz\s+Gain\s+([+-]?[\d.]+)\s*dB\s+(Q|BW\s+Oct)\s+([\d.]+)$/i
const types: Record<string, Filter['type']> = {
  PK: 'PK', PEQ: 'PK',
  LS: 'LSC', LSC: 'LSC', LSQ: 'LSC',
  HS: 'HSC', HSC: 'HSC', HSQ: 'HSC',
}

type Section = { filters: Filter[]; graphic?: Curve }
export type MusicProfile = { curve: Curve; right?: Curve }

// All edits are common to both channels. Split only at playback and comparison.
export function channels(curve: Curve, stereo?: ArrayLike<number>): MusicProfile {
  if (!stereo) return { curve }
  const left = flat(), right = flat()
  for (let i = 0; i < curve.length; i++) {
    left[i] = curve[i] + stereo[i]
    right[i] = curve[i] - stereo[i]
  }
  return { curve: left, right }
}

export async function readEQFile(file: File) {
  if (file.size > 2 * 1024 * 1024) throw Error('Choose an EQ file under 2 MB.')
  try {
    return await file.text()
  } catch (e) {
    if (e instanceof DOMException) throw Error('Couldn’t open this file. Choose a readable EQ file.')
    throw e
  }
}

export function musicProfile(text: string): MusicProfile {
  const header = /^[\uFEFF \t]*# (?:Unveil EQ|EQ Unlocked|Overtone) - (\S+) Hz\s*$/im.exec(text)
  const rate = header ? Number(header[1]) : 48000
  if (!Number.isInteger(rate) || rate < 40000 || rate > 384000) throw Error('Unsupported profile sample rate.')

  const body = text.replace(/#.*/g, '').trim()
  // parseBaseline takes the first GraphicEQ line, so validate the entire APO config first.
  if (body && !/^[^\S\r\n]*[a-z]+(?:\s*\d+)?\s*:/im.test(body)) {
    const curve = parseBaseline(body)
    if (!curve.every(v => Math.abs(v) <= 60)) throw Error('This profile has an extreme or invalid response.')
    return { curve }
  }

  const all: Section = { filters: [] }, left: Section = { filters: [] }, right: Section = { filters: [] }
  let section = all, balance = 0, filterCount = 0
  for (const raw of body.split(/[\r\n\u2028\u2029]+/)) {
    const line = raw.trim()
    if (!line || /^Filter(?:\s*\d+)?\s*:\s*OFF\b/i.test(line)) continue
    if (/^Channel\s*:/i.test(line)) {
      const match = /^Channel\s*:\s*(all|L|R|L\s+R|R\s+L)$/i.exec(line)
      if (!match) throw Error('Use Channel: all, L or R for a stereo comparison.')
      const channels = match[1].toUpperCase()
      section = channels === 'L' ? left : channels === 'R' ? right : all
      continue
    }
    if (/^Preamp\s*:/i.test(line)) {
      const preamp = /^Preamp\s*:\s*([+-]?[\d.]+)\s*dB$/i.exec(line)
      if (!preamp || !Number.isFinite(Number(preamp[1]))) throw Error('Expected a numeric preamp value in dB.')
      // Volume matching removes shared gain, not the difference between ears.
      if (section === left) balance += Number(preamp[1])
      if (section === right) balance -= Number(preamp[1])
      continue
    }
    if (/^GraphicEQ\s*:/i.test(line)) {
      if (section.graphic || all.graphic || (section === all && (left.graphic || right.graphic))) {
        throw Error('Use just one GraphicEQ line per channel.')
      }
      section.graphic = parseBaseline(line)
      continue
    }
    const match = filterLine.exec(line)
    if (!match) throw Error('Use Equalizer APO PK, PEQ, LS, HS, LSC, HSC, LSQ or HSQ filters with Q (or BW Oct for peaking), or a GraphicEQ line.')
    const [, rawType, f, g, widthKind, widthVal] = match
    const type = types[rawType.toUpperCase()]
    const freq = Number(f), gain = Number(g), width = Number(widthVal)
    const isBw = widthKind[0].toUpperCase() === 'B'
    if (isBw && type !== 'PK') throw Error('BW Oct is only supported for peaking (PK/PEQ) filters.')
    const w0 = 2 * Math.PI * freq / rate
    const q = isBw ? 1 / (2 * Math.sinh(Math.LN2 / 2 * width * w0 / Math.sin(w0))) : width
    if (!(freq > 0 && freq < rate / 2 && Math.abs(gain) <= 60 && width > 0 && q > 0 && q <= 1000)) {
      throw Error('A filter frequency, gain or Q is out of range.')
    }
    if (++filterCount > 512) throw Error('This profile has too many filters (max 512).')
    section.filters.push({ type, freq, gain, q })
  }

  const graphic = all.graphic || left.graphic || right.graphic
  const bands = all.filters.length + left.filters.length + right.filters.length
  if (!graphic && !bands && !balance && !header) throw Error('No active filters found in this profile.')
  if (Math.abs(balance) > 60) throw Error('The left and right preamps differ by more than 60 dB.')

  // APO cascades GraphicEQ and parametric sections, even when filter numbers restart.
  function render(part: Section) {
    if (part.graphic && part.filters.length) return add(part.graphic, response(part.filters, rate))
    return part.graphic ?? response(part.filters, rate)
  }
  const common = render(all)
  function channel(part: Section, offset: number) {
    const hasPart = !!part.graphic || !!part.filters.length
    if (!hasPart && !offset) return common
    const out = hasPart ? render(part).slice() : flat()
    for (let i = 0; i < out.length; i++) out[i] += common[i] + offset
    return out
  }
  const curve = channel(left, balance / 2), other = channel(right, -balance / 2)
  let stereo = false
  for (let i = 0; i < curve.length; i++) {
    if (!(Math.abs(curve[i]) <= 60 && Math.abs(other[i]) <= 60)) {
      throw Error('This profile has an extreme or invalid response.')
    }
    if (curve[i] !== other[i]) stereo = true
  }
  return stereo ? { curve, right: other } : { curve }
}
