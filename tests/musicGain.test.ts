import { expect, test } from 'bun:test'
import { Player, type Recording } from '../src/audio'
import { flat, hz } from '../src/grid'
import { linearPeak, type Comparison } from '../src/loudness'
import { buildPassages } from '../src/passage'
import { outputGain } from '../src/playback-dsp'

// Evaluate the automation actually scheduled by Player, before the soft
// ceiling. Looking only at the two settled levels misses overlapping ramps.
class Envelope {
  value = 1
  private events: { value: number; time: number; linear?: boolean; tau?: number }[] = []
  setValueAtTime(value: number, time: number) { this.events.push({ value, time }); return this }
  linearRampToValueAtTime(value: number, time: number) { this.events.push({ value, time, linear: true }); return this }
  setTargetAtTime(value: number, time: number, tau: number) { this.events.push({ value, time, tau }); return this }
  cancelScheduledValues(time: number) { this.events = this.events.filter(e => e.time < time); return this }

  at(time: number) {
    let start = 0, from = this.value, to = from, tau = 0
    const level = (t: number) => tau ? to + (from - to) * Math.exp((start - t) / tau) : from
    for (const e of this.events) {
      if (time < e.time) return e.linear ? from + (e.value - from) * (time - start) / (e.time - start) : level(time)
      from = e.tau ? level(e.time) : e.value
      start = e.time
      to = e.value
      tau = e.tau ?? 0
    }
    return level(time)
  }
}

const rate = 8192, bass = 80, peak = 0.75
const a = { curve: flat() }, b = { curve: flat().map((_, i) => hz(i) < 200 ? 12 : 0) }
const off: Comparison = { mode: 'off', center: a, a, b }
const full: Comparison = { ...off, mode: 'full' }

// Single-profile signal path. Measure the real impulse at the test tone,
// including the song master and any trim baked in by MusicFilter.
class Path {
  gain = new Envelope()
  private next?: Path
  constructor(readonly context: Context) {}
  connect(next: Path) { this.next = next; return next }
  at(time: number): number { return this.gain.at(time) * (this.next?.at(time) ?? 1) }
}

class Context {
  currentTime = 0
  sampleRate = rate
  destination = new Path(this)
  source!: Path
  createGain() { return new Path(this) }
  createWaveShaper() { return new Path(this) }
  createConvolver() {
    return new class extends Path {
      set buffer(impulse: AudioBuffer) {
        let re = 0, im = 0
        const pcm = impulse.getChannelData(0)
        for (let i = 0; i < pcm.length; i++) {
          const angle = 2 * Math.PI * bass * i / rate
          re += pcm[i] * Math.cos(angle)
          im += pcm[i] * Math.sin(angle)
        }
        this.gain.value = Math.hypot(re, im)
      }
    }(this)
  }
  createBufferSource() {
    return this.source = new class extends Path {
      start(time: number) { this.gain.setValueAtTime(0, 0).setValueAtTime(1, time) }
      stop(time: number) { this.gain.setValueAtTime(0, time) }
    }(this)
  }
  createBuffer(_channels: number, length: number) {
    const pcm = new Float32Array(length)
    return { duration: length / rate, getChannelData: () => pcm }
  }
  // The ceiling's input runs at quarter scale.
  level(time: number) { return peak * 4 * this.source.at(time) }
}

function withPlayer(run: (player: Player, ctx: Context, song: Recording) => void) {
  const ctx = new Context()
  // A sparse 80 Hz burst after a silent intro. A dry peak of .375 after
  // the song master leaves both Off and Full clean at maximum volume.
  const samples = Float32Array.from({ length: 5 * rate }, (_, i) =>
    i < 4.875 * rate ? 0 : peak * Math.sin(2 * Math.PI * bass * i / rate))
  const bins = new Float64Array(2049)
  bins[bass / 2] = 0.004
  const song = { sampleRate: rate, numberOfChannels: 1, length: samples.length, getChannelData: () => samples,
    power: { binHz: 2, leftPower: bins, rightPower: bins, reference: 0.008, peak }, passages: buildPassages(rate, samples) }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: function () { return ctx } })
  try { run(new Player(), ctx, song) } finally {
    if (original) Object.defineProperty(globalThis, 'AudioContext', original)
    else Reflect.deleteProperty(globalThis, 'AudioContext')
  }
}

test('startup and Off ↔ Full stay between safe endpoints even when retargeted mid-ramp', () => {
  withPlayer((player, ctx, song) => {
    player.setVolume(1)
    player.play(song, 0, 5, 4.9, b.curve, undefined, off)
    const fixed = ctx.level(1)
    const matched = peak * 0.5 * outputGain(1)
    expect(fixed).toBeGreaterThan(0.5)
    expect(fixed).toBeLessThan(matched)
    for (let ms = 0; ms <= 100; ms++) expect(ctx.level(ms / 1000)).toBeLessThanOrEqual(fixed + 1e-6)
    for (const [time, mode] of [[1, full], [1.03, off], [1.05, full], [3, off]] as const) {
      ctx.currentTime = time
      const before = ctx.level(time)
      player.play(song, 0, 5, null, b.curve, undefined, mode)
      expect(ctx.level(time)).toBeCloseTo(before, 6)
      for (let ms = 0; ms <= 500; ms++) {
        const level = ctx.level(time + ms / 1000)
        expect(level).toBeGreaterThanOrEqual(fixed - 1e-6)
        expect(level).toBeLessThanOrEqual(matched + 1e-6)
        expect(level).toBeLessThan(linearPeak)
      }
      expect(ctx.level(time + 1.5)).toBeCloseTo(mode === off ? fixed : matched, 5)
    }
  })
})

test('expanding a silent loop brings the already-playing Off or Manual branch to the audible anchor', () => {
  for (const mode of ['off', 'manual'] as const) withPlayer((player, ctx, song) => {
    const comparison = { ...off, mode, manualDb: -3 }
    player.play(song, 0, 1, 0, b.curve, undefined, comparison)
    ctx.currentTime = 0.25
    const silentTrim = ctx.level(ctx.currentTime)
    player.play(song, 0, 5, null, b.curve, undefined, comparison)
    const expected = peak * 0.5 * outputGain(0.4) * 10 ** ((mode === 'manual' ? 3 : 6) / 20)
    expect(ctx.level(0.5)).toBeCloseTo(expected, 6)
    expect(ctx.level(0.5) / silentTrim).toBeCloseTo(10 ** (6 / 20), 6)
  })
})
