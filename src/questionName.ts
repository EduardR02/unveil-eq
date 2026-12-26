import { hz, index, N, OCT } from './grid'

type Part = { from: number; to: number; peak: number }

const regions = [[160, 'Bass'], [500, 'Low mids'], [2000, 'Mids'], [5000, 'Upper mids'], [Infinity, 'Treble']] as const
function near(f: number) {
  const step = f < 100 ? 10 : f < 1000 ? 50 : f < 10000 ? 500 : 1000
  const rounded = Math.round(f / step) * step
  return rounded < 1000 ? `${rounded} Hz` : `${rounded / 1000} kHz`
}
function pair(low: string, high: string) {
  return `${low.slice(-3) === high.slice(-3) ? low.split(' ')[0] : low} and ${high}`
}

// What a comparison changes, in words. It never says which side has more.
export function questionName(direction: ArrayLike<number>, upperHz?: number) {
  const end = upperHz === undefined ? N : Math.max(OCT, Math.ceil(index(upperHz) - OCT / 12))
  // A direction has a mean of zero, so whatever it leaves alone sits at some
  // other level. That is where the curve is flattest.
  const line = Array.from({ length: end }, (_, i) => direction[i])
  const sorted = line.toSorted((a, b) => a - b), share = Math.round(end * 0.35)
  let start = 0
  for (let i = 1; i + share < end; i++) if (sorted[i + share] - sorted[i] < sorted[start + share] - sorted[start]) start = i
  const rest = sorted[start + (share >> 1)]
  const most = Math.max(...line.map(x => Math.abs(x - rest)))

  // Each bump or shelf reaches as far as half of the largest change.
  const parts: Part[] = []
  let part: Part | undefined
  line.forEach((x, i) => {
    const change = x - rest
    if (Math.abs(change) < most / 2) { part = undefined; return }
    if (!part || part.peak * change < 0) parts.push(part = { from: i, to: i, peak: change })
    part.to = i
    if (Math.abs(change) > Math.abs(part.peak)) part.peak = change
  })
  const named = parts.sort((a, b) => Math.abs(b.peak) - Math.abs(a.peak)).slice(0, 2)
    .filter(({ peak }) => Math.abs(peak) >= 0.6 * most).sort((a, b) => a.from - b.from)
    .map(({ from, to }) => {
      const low = from === 0, high = to === end - 1, middle = (from + to) / 2
      const f = hz(low ? from : high ? to : middle)
      return {
        name: regions.find(([top]) => f < top)![1], shelf: low || high, narrow: to - from <= 2.2 * OCT,
        where: low ? `below ${near(hz(to))}` : high ? `above ${near(hz(from))}` : `around ${near(f)}`, near: near(f),
      }
    })
  const [first, second] = named
  if (!second) return first.narrow ? `${first.name}, ${first.where}` : first.name
  const both = named.every(part => part.narrow && !part.shelf) && `around ${pair(first.near, second.near)}`
  if (first.name === second.name) return both ? `${first.name}, ${both}` : first.name
  return both ? `A${both.slice(1)}` : `${first.name} and ${second.name.toLowerCase()}`
}
