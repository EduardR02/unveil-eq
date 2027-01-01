import { expect, test } from 'bun:test'
import { flat, index } from '../src/grid'
import { artificialEar, heardAt, movedTo, response, strokeFrom, traceFrom, treblePeak, type Place } from '../src/start/hearing'
import { layOut, reachOf } from '../src/start/layout'
import { stealth } from '../src/start/stealth'
import { fresh } from '../src/session'
import { firstVisit, storyDue, storySeen } from '../src/start/firstVisit'

const data = response(stealth)

test('the pen draws exactly the asked part of the line, with and without the turn', () => {
  for (const turn of [false, true]) {
    const place: Place = turn ? { x0: 30, x1: 398, low: 420, y: 220, perDb: 6 } : { x0: 330, x1: 1366, low: 300, y: 160, perDb: 11 }
    const from = turn ? { x: 95, y: 90 } : { x: 330, y: 160 }
    // The canvas's own length, from many short steps through its corners.
    let length = 0, x = 0, y = 0
    const lineTo = (a: number, b: number) => { length += Math.hypot(a - x, b - y); x = a; y = b }
    traceFrom({ moveTo(a, b) { x = a; y = b }, lineTo, arcTo(a, b, c, d, r) {
      const sx = a - r * Math.sign(a - x), sy = b - r * Math.sign(b - y), ex = a + r * Math.sign(c - a), ey = b + r * Math.sign(d - b)
      lineTo(sx, sy)
      const cx = sx + ex - a, cy = sy + ey - b
      for (let i = 1; i <= 200; i++) { const t = i / 200 * Math.PI / 2; lineTo(cx + (sx - cx) * Math.cos(t) + (ex - cx) * Math.sin(t), cy + (sy - cy) * Math.cos(t) + (ey - cy) * Math.sin(t)) }
    } }, from, place, data, artificialEar, turn)
    for (const part of [0.1, 0.5, 0.99]) {
      let dash = 0
      const ctx = { beginPath() {}, stroke() {}, moveTo() {}, lineTo() {}, arcTo() {}, setLineDash(on: number[]) { dash = on[0] ?? dash } } as unknown as CanvasRenderingContext2D
      strokeFrom(ctx, from, place, data, artificialEar, turn, part)
      expect(dash).toBeCloseTo(length * part, 1)
    }
  }
})

test('the drawn model has a treble peak that a larger ear hears lower', () => {
  const peak = treblePeak(data)
  expect(peak).toBeGreaterThan(index(11000))
  expect(peak).toBeLessThan(index(13000))
  expect(movedTo(peak, { size: 1, depth: 0, rise: 0 })).toBeLessThan(peak - 20)
  expect(heardAt(response(flat()), 700, { size: 1, depth: 0, rise: 0 })).toBeCloseTo(0)
})

test('only someone without any saved work is on a first visit', () => {
  const active = { id: 1, title: 'Session 1', session: fresh() }
  expect(firstVisit({ active, others: [] })).toBe(true)
  expect(firstVisit({ active, others: [active] })).toBe(false)
  expect(firstVisit({ active: { ...active, session: { ...fresh(), name: 'Sennheiser HD 600' } }, others: [] })).toBe(false)
  expect(firstVisit({ active: { ...active, session: { ...fresh(), resume: 'Sweep' } }, others: [] })).toBe(false)
  // The story is for everyone, once it has really started.
  expect(storyDue()).toBe(true)
  storySeen()
  expect(storyDue()).toBe(false)
  expect(firstVisit({ active, others: [] })).toBe(false)
})

test('the drawing and its line keep clear of each other on every size of the stage', () => {
  const reach = reachOf(data)
  for (let width = 288; width <= 1500; width += 6) for (let height = 120; height <= 800; height += 10) {
    const page = width / 0.92, { stacked, art, from, place, reaches } = { ...layOut(page, width, height, data, reach), reaches: reach }
    const top = place.y - place.perDb * reaches.high, bottom = place.y - place.perDb * reaches.low, say = `${width}x${height}`
    expect(top, say).toBeGreaterThan(-1)
    expect(bottom, say).toBeLessThan(height + 1)
    expect(art.y, say).toBeGreaterThan(-1)
    expect(art.y + art.height, say).toBeLessThan(height + 1)
    if (stacked) expect(top, say).toBeGreaterThan(art.y + art.height)
    else expect(place.x0, say).toBeCloseTo(from.x)
    expect(place.x1).toBe(page)
    // Never stretched: an octave is much wider than a dB is high.
    expect((place.x1 - place.x0) / Math.log2(20000 / place.low) / place.perDb, say).toBeGreaterThan(stacked ? 6.9 : 8.4)
  }
})
