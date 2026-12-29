import { expect, test } from 'bun:test'
import { Player, type Recording } from '../src/audio'
import { renderImpulses, type ImpulseRequest, type ImpulseResult } from '../src/eqImpulse'
import { flat } from '../src/grid'
import { matchLoop, playbackTrim, type Comparison } from '../src/loudness'
import { buildPassages } from '../src/passage'
import { measureSpectrum, MusicFilter, outputGain } from '../src/playback-dsp'

const rate = 8192
const samples = Float32Array.from({ length: rate }, (_, i) => 0.5 * Math.sin(i / 2))
const song: Recording = {
  sampleRate: rate, numberOfChannels: 1, length: samples.length, getChannelData: () => samples,
  power: measureSpectrum(rate, rate, samples), passages: buildPassages(rate, samples),
}
const center = { curve: flat() }
const a = { curve: flat().map((_, i) => 3 * Math.sin(i / 30)) }
const b = { curve: flat().map((_, i) => 3 * Math.cos(i / 40)) }
const full: Comparison = { mode: 'full', center, a, b }
const manual = (position: number): Comparison => ({ ...full, mode: 'manual', manualDb: 12, position })

// Track the target gains, the PCM installed in each fresh convolver, and
// the output clock independently of worker delivery and wall-clock timers.
class Node {
  next?: Node
  buffer!: AudioBuffer
  gain = {
    value: 1,
    setValueAtTime(value: number) { this.value = value; return this },
    setTargetAtTime(value: number) { this.value = value; return this },
    linearRampToValueAtTime(value: number) { this.value = value; return this },
    cancelScheduledValues() { return this },
  }
  constructor(readonly context: Context) {}
  connect(next: Node) { return this.next = next }
  disconnect() { this.next = undefined }
  start() {}
  stop() {}
  addEventListener() {}
  getFloatTimeDomainData(out: Float32Array) { out.fill(this.context.liveSample) }
  get level(): number { return this.gain.value * (this.next?.level ?? 1) }
}

class Context {
  currentTime = 0
  outputLatency = 0.05
  sampleRate = rate
  state = 'running'
  liveSample = 0
  source!: Node
  filters: Node[] = []
  destination = new Node(this)
  createBufferSource() { return this.source = new Node(this) }
  createMediaStreamSource() { return new Node(this) }
  createChannelSplitter() { return new Node(this) }
  createAnalyser() { return new Node(this) }
  createGain() { return new Node(this) }
  createWaveShaper() { return new Node(this) }
  createConvolver() {
    const node = new Node(this)
    this.filters.push(node)
    return node
  }
  createBuffer(channels: number, length: number) {
    const pcm = Array.from({ length: channels }, () => new Float32Array(length))
    return {
      duration: length / rate, numberOfChannels: channels, getChannelData: (i: number) => pcm[i],
      copyToChannel: (data: Float32Array, i: number) => pcm[i].set(data),
    }
  }
}

class Renderer {
  requests: ImpulseRequest[] = []
  terminated = false
  onmessage!: (event: { data: ImpulseResult }) => void
  postMessage(request: ImpulseRequest) { this.requests.push(request) }
  terminate() { this.terminated = true }
  async reply() {
    const request = this.requests.shift()!
    this.onmessage({ data: { id: request.id, impulses: renderImpulses(request) } })
    await Promise.resolve()
  }
}

async function playback(run: (player: Player, ctx: Context, renderer: Renderer, tick: (audio: number, ms?: number) => void) => void | Promise<void>) {
  const ctx = new Context(), renderer = new Renderer()
  let id = 0, wall = 0
  const jobs = new Map<number, { due: number; fire(): void }>()
  const timers = {
    setTimeout(fire: () => void, ms: number) { jobs.set(++id, { due: wall + ms, fire }); return id },
    clearTimeout(id: number) { jobs.delete(id) },
    setInterval() { return ++id }, clearInterval() {},
  }
  const tick = (audio: number, ms = 100) => {
    ctx.currentTime = audio
    wall += ms
    for (const [key, job] of [...jobs]) if (job.due <= wall && jobs.delete(key)) job.fire()
  }
  const previous = new Map<string, PropertyDescriptor | undefined>()
  const globals = {
    AudioContext: function () { return ctx }, Worker: function () { return renderer }, window: timers,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
  }
  try {
    for (const [name, value] of Object.entries(globals)) {
      previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
      Object.defineProperty(globalThis, name, { configurable: true, value })
    }
    await run(new Player(), ctx, renderer, tick)
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
}

test('moving manual EQ retains each rendered position; only the last fade reaching output counts', () =>
  playback(async (player, ctx, renderer, tick) => {
    const heard: string[] = []
    player.play(song, 0, 1, 0, center.curve, undefined, manual(0))
    await renderer.reply() // warm-up
    player.play(song, 0, 1, null, a.curve, undefined, manual(-1))
    player.whenTuned(() => heard.push('a'))
    player.play(song, 0, 1, null, b.curve, undefined, manual(1))
    player.whenTuned(() => heard.push('b'))
    tick(0.1)
    await renderer.reply()
    const expected = (curve: Float64Array<ArrayBuffer>, position: number) => outputGain(0.4) / 4 *
      10 ** (playbackTrim(matchLoop(song.power, manual(position)), curve) / 20)
    expect(ctx.filters[0].next!.gain.value).toBeCloseTo(expected(a.curve, -1), 8)
    await renderer.reply()
    tick(0.14)
    expect(ctx.filters[1].next!.gain.value).toBeCloseTo(expected(b.curve, 1), 8)
    tick(0.2) // second fade rendered but output is still at 0.15
    expect(heard).toEqual([])
    tick(0.23)
    tick(0.3)
    expect(heard).toEqual(['b'])
  }))

test('a drag reports the filters it passes through only once they reach the output', () =>
  playback(async (player, ctx, renderer, tick) => {
    const passed: unknown[] = []
    player.onDraft = curve => passed.push(curve)
    player.play(song, 0, 1, 0, center.curve, undefined, full)
    await renderer.reply() // warm-up
    player.tune(a.curve)
    player.tune(b.curve) // a is already being rendered
    await renderer.reply()
    tick(0.04) // faded in, but the output is still 50 ms behind
    expect(passed).toEqual([])
    player.tune(center.curve) // drops b before it was made
    tick(0.09)
    tick(0.2)
    expect(passed[0]).toBe(a.curve)
    expect(passed).not.toContain(b.curve)
  }))

test('a live drag cannot bank a side behind the opening gate or when the shared tab is silent', () =>
  playback(async (player, ctx, renderer, tick) => {
    const passed: unknown[] = []
    player.onDraft = curve => passed.push(curve)
    player.playLive({} as MediaStream, center.curve, undefined, full)
    player.tune(a.curve)
    await renderer.reply()
    ctx.liveSample = 0.2
    tick(0.04) // A has faded in, but the first packet only starts the gate ramp now.
    tick(0.12)
    expect(passed).toEqual([])

    ctx.liveSample = 0.0001
    player.tune(b.curve)
    await renderer.reply()
    let heard = false
    player.whenTuned(() => { heard = true })
    tick(0.16)
    tick(0.24)
    expect(heard).toBe(false)
    expect(passed).toEqual([])

    // The held sound can still qualify, not the drafts passed during silence.
    ctx.liveSample = 0.2
    tick(0.31)
    expect(heard).toBe(false)
    tick(0.36)
    expect(heard).toBe(true)
    expect(passed).toEqual([])
  }))

test('an audible live drag credits each rendered side at the output even without a stop', () =>
  playback(async (player, ctx, renderer, tick) => {
    const passed: unknown[] = []
    player.onDraft = curve => passed.push(curve)
    ctx.liveSample = 0.2
    player.playLive({} as MediaStream, center.curve, undefined, full)
    tick(0.2)
    player.tune(a.curve)
    player.tune(b.curve)
    await renderer.reply()
    await renderer.reply()
    tick(0.24)
    expect(passed).toEqual([])
    tick(0.29)
    expect(passed).toEqual([a.curve])
    tick(0.34)
    expect(passed).toEqual([a.curve, b.curve])
  }))

test('a silent file intro earns no draft credit and a held side waits for the music', () =>
  playback(async (player, _ctx, renderer, tick) => {
    const intro = samples.slice()
    intro.fill(0, 0, rate / 4)
    const recording = { ...song, getChannelData: () => intro,
      power: measureSpectrum(rate, rate, intro), passages: buildPassages(rate, intro) }
    const heard: string[] = []
    player.onDraft = () => heard.push('draft')
    player.play(recording, 0, 1, 0, center.curve, undefined, full)
    await renderer.reply()
    player.tune(a.curve)
    await renderer.reply()
    player.whenTuned(() => heard.push('held'))
    tick(0.1)
    tick(0.23)
    expect(heard).toEqual([])
    tick(0.3)
    expect(heard).toEqual([])
    tick(0.36)
    expect(heard).toEqual(['held'])
  }))

test('a draft awaiting output cannot cross a mute, a new listener, or a pause', () =>
  playback(async (player, ctx, renderer, tick) => {
    const passed: unknown[] = []
    player.onDraft = curve => passed.push(curve)
    player.play(song, 0, 1, 0, center.curve, undefined, full)
    await renderer.reply()
    player.tune(a.curve)
    await renderer.reply()
    tick(0.04)
    player.setVolume(0)
    player.setVolume(0.4)
    tick(0.1)
    player.tune(b.curve)
    await renderer.reply()
    tick(0.14)
    player.onDraft = curve => passed.push(curve)
    tick(0.2)
    player.tune(a.curve)
    player.whenTuned(() => passed.push('suspended'))
    tick(0.24)
    ctx.state = 'suspended'
    tick(0.3)
    ctx.state = 'running'
    player.tune(b.curve)
    tick(0.34)
    player.stop()
    tick(0.4)
    expect(passed).toEqual([])
  }))

test('returning to center drops queued EQs, and seek, pause, mute and cancellation revoke pending credit', () =>
  playback(async (player, ctx, renderer, tick) => {
    const heard: string[] = []
    player.play(song, 0, 1, 0, center.curve, undefined, full)
    await renderer.reply()
    player.tune(a.curve)
    player.whenTuned(() => heard.push('a'))
    player.tune(b.curve)
    player.whenTuned(() => heard.push('b'))
    player.tune(center.curve)
    await renderer.reply()
    expect(ctx.filters).toHaveLength(0)
    player.whenTuned(() => heard.push('before seek'))
    player.play(song, 0, 1, 0.5, center.curve, undefined, full)
    const cancel = player.whenTuned(() => heard.push('canceled'))
    cancel()
    tick(0.1)
    player.whenTuned(() => heard.push('muted'))
    player.setVolume(0)
    tick(0.2)
    player.setVolume(0.4)
    player.whenTuned(() => heard.push('paused'))
    player.stop()
    tick(0.3)
    expect(heard).toEqual([])
    expect(renderer.requests).toHaveLength(0)
  }))

test('replacing a comparison drops the previous ready bank and preserves worker PCM on restart', () =>
  playback(async (player, ctx, renderer, tick) => {
    const heard: string[] = []
    player.play(song, 0, 1, 0, center.curve, undefined, full)
    await renderer.reply()
    player.tune(a.curve)
    await renderer.reply()
    player.tune(b.curve)
    player.whenTuned(() => heard.push('superseded'))
    await renderer.reply() // ready, waiting on the fade to A
    player.play(song, 0, 1, null, b.curve, a.curve, manual(1))
    player.whenTuned(() => heard.push('current'))
    tick(0.1)
    expect(ctx.filters).toHaveLength(1)
    await renderer.reply()
    tick(0.2)
    expect(heard).toEqual(['current'])
    const stereo = ctx.filters[1].buffer
    expect(stereo.numberOfChannels).toBe(2)
    player.stop()
    player.play(song, 0, 1, 0, b.curve, a.curve, full)
    expect(ctx.filters[2].buffer).toBe(stereo)
  }))

test('continuous filter edits play intermediate drafts with their own headroom, coalescing slower renders', async () => {
  for (const mode of ['off', 'manual'] as const) {
    await playback(async (player, ctx, renderer, tick) => {
      const adjustment = Symbol()
      const edit = (setting: typeof a): Comparison => ({ mode, adjustment, center: setting, a: setting, b: setting })
      player.play(song, 0, 1, 0, center.curve, undefined, edit(center))
      await renderer.reply()
      const last = { curve: b.curve.map(v => v * 3) }
      for (const draft of [a, b, last]) player.play(song, 0, 1, null, draft.curve, undefined, edit(draft))
      let heard = false
      player.whenTuned(() => { heard = true })
      expect(renderer.requests).toHaveLength(1)
      await renderer.reply()
      expect(renderer.requests).toHaveLength(1)
      expect(renderer.requests[0].settings[0].curve).toEqual(last.curve)
      const expected = (draft: typeof a) => outputGain(0.4) / 4 *
        10 ** (playbackTrim(matchLoop(song.power, edit(draft)), draft.curve) / 20)
      expect(ctx.filters[0].next!.gain.value).toBeCloseTo(expected(a), 8)
      tick(0.1)
      expect(heard).toBe(false)
      await renderer.reply()
      tick(0.21)
      expect(heard).toBe(true)
      expect(ctx.filters[1].next!.gain.value).toBeCloseTo(expected(last), 8)
    })
  }
})

test('replacing a pending comparison discards its PCM without queuing a render per change', () =>
  playback(async (player, ctx, renderer, tick) => {
    player.play(song, 0, 1, 0, center.curve, undefined, full)
    await renderer.reply()
    player.tune(a.curve)
    for (const position of [0.3, 0.6, 1]) {
      player.play(song, 0, 1, null, b.curve, undefined, { ...manual(position), manualDb: position * 9 })
    }
    expect(renderer.requests).toHaveLength(1)
    await renderer.reply()
    tick(0.1)
    expect(ctx.filters).toHaveLength(0)
    await renderer.reply()
    expect(ctx.filters).toHaveLength(1)
    expect(renderer.requests).toHaveLength(0)
    const [expected] = renderImpulses({ ...song.power, bins: song.power.leftPower.length, settings: [b] })
    expect(ctx.filters[0].buffer.getChannelData(0)).toEqual(expected.left)
  }))

test('a gain-only rematch waits for the trim ramp to settle at the output, not just the render head', () =>
  playback((player, ctx, _renderer, tick) => {
    player.play(song, 0, 1, 0, a.curve, undefined, full)
    tick(0.1)
    const trim = ctx.filters[0].next!.gain, before = trim.value
    player.play(song, 0, 1, null, a.curve, undefined, manual(-1))
    expect(trim.value).not.toBeCloseTo(before, 6)
    let heard = false
    player.whenTuned(() => { heard = true })
    tick(0.72, 700)
    expect(heard).toBe(false)
    tick(0.78)
    expect(heard).toBe(true)
  }))

test('a silent worker falls back to the latest EQ and a late reply cannot replace it', () =>
  playback(async (player, ctx, renderer, tick) => {
    player.play(song, 0, 1, 0, center.curve, undefined, full)
    await renderer.reply()
    player.tune(a.curve)
    player.tune(b.curve, a.curve)
    let heard = 0
    player.whenTuned(() => heard++)
    tick(0.1, 2500)
    await Promise.resolve()
    await Promise.resolve()
    expect(renderer.terminated).toBe(true)
    expect(heard).toBe(0)
    await renderer.reply()
    tick(0.2)
    expect(heard).toBe(1)
    const [expected] = renderImpulses({ ...song.power, bins: song.power.leftPower.length, settings: [{ curve: b.curve, right: a.curve }] })
    expect(ctx.filters).toHaveLength(1)
    expect(ctx.filters[0].buffer.getChannelData(0)).toEqual(expected.left)
    expect(ctx.filters[0].buffer.getChannelData(1)).toEqual(expected.right!)
  }))

test('a worker that is slow to load holds up only the first change, then takes over', () =>
  playback(async (player, ctx, renderer, tick) => {
    player.play(song, 0, 1, 0, center.curve, undefined, full)
    player.tune(a.curve)
    tick(0.1, 1600)
    await Promise.resolve()
    await Promise.resolve()
    expect(renderer.terminated).toBe(false)
    expect(ctx.filters).toHaveLength(1)
    tick(0.3)
    const asked = renderer.requests.length
    player.tune(b.curve)
    await Promise.resolve()
    await Promise.resolve()
    expect(renderer.requests).toHaveLength(asked)
    expect(ctx.filters).toHaveLength(2)
    tick(0.5)
    // Its late answers change nothing, but the next change is its own.
    while (renderer.requests.length) await renderer.reply()
    expect(ctx.filters).toHaveLength(2)
    player.tune(a.curve.map(db => db / 2))
    expect(renderer.requests).toHaveLength(1)
  }))

test('the same stereo PCM survives seeks and mode changes but never aliases another ear or released track', () =>
  playback((player, ctx) => {
    player.play(song, 0, 1, 0, a.curve, b.curve, full)
    const first = ctx.filters[0]
    const originalTrim = first.next!.gain.value
    player.play(song, 0, 1, 0.3, a.curve.slice(), b.curve.slice(), manual(-1))
    expect(ctx.filters[1]).not.toBe(first)
    expect(ctx.filters[1].buffer).toBe(first.buffer)
    expect(ctx.filters[1].next!.gain.value).not.toBeCloseTo(originalTrim, 6)
    player.play(song, 0, 1, 0.5, a.curve, a.curve, full)
    expect(ctx.filters[2].buffer.numberOfChannels).toBe(1)
    player.play(song, 0, 1, 0.6, a.curve, undefined, full)
    expect(ctx.filters[3].buffer.numberOfChannels).toBe(1)
    player.releaseRecording(song)
    player.play(song, 0, 1, 0, a.curve, b.curve, full)
    expect(ctx.filters[4].buffer).not.toBe(first.buffer)
    expect(ctx.filters[4].buffer.getChannelData(1)).toEqual(first.buffer.getChannelData(1))
  }))

test('seeks evict old impulse PCM while keeping a frequently reused profile warm', () =>
  playback((player, ctx) => {
    player.play(song, 0, 1, 0, a.curve, undefined, full, b)
    const first = ctx.filters[0].buffer, keep = ctx.filters[1].buffer
    for (let i = 1; i <= 6; i++) {
      const curve = a.curve.map(v => v / (i + 1))
      player.play(song, 0, 1, i / 10, curve, undefined, full, b)
      expect(ctx.filters.at(-1)!.buffer).toBe(keep)
    }
    player.play(song, 0, 1, 0, a.curve, undefined, full)
    expect(ctx.filters.at(-1)!.buffer).not.toBe(first)
    expect(ctx.filters.at(-1)!.buffer.getChannelData(0)).toEqual(first.getChannelData(0))
  }))

test('flat playback has the song master without a convolver, and independent flat ears retain their ratio', () =>
  playback((player, ctx) => {
    const eq = new MusicFilter(song.power)
    const left = flat().fill(6), right = flat().fill(-3)
    const l = new Float32Array(eq.size), r = new Float32Array(eq.size)
    eq.impulse(left, l, { curve: right, out: r }, null)
    player.play(song, 0, 1, 0, left, undefined, full)
    expect(ctx.filters).toHaveLength(0)
    expect(ctx.source.level).toBeCloseTo(outputGain(0.4) * l[0] / 4, 7)
    player.play(song, 0, 1, 0.5, left, right, full)
    const buffer = ctx.filters[0].buffer
    expect(buffer.getChannelData(0)[0]).toBeCloseTo(l[0], 7)
    expect(buffer.getChannelData(1)[0]).toBeCloseTo(r[0], 7)
    const [worker] = renderImpulses({ ...song.power, bins: song.power.leftPower.length, settings: [{ curve: left, right }] })
    expect(worker.left).toEqual(l)
    expect(worker.right).toEqual(r)
  }))

test('live capture waits for its opening ramp, and a blind reselect waits through the equal blend', () =>
  playback((player, ctx, _renderer, tick) => {
    const heard: string[] = []
    player.playLive({} as MediaStream, a.curve, undefined, full, b)
    player.whenTuned(() => heard.push('opened'))
    tick(0.08)
    ctx.liveSample = 0.2
    tick(0.12)
    tick(0.17)
    expect(heard).toEqual([])
    tick(0.21)
    expect(heard).toEqual(['opened'])
    player.tune(a.curve, undefined, b, true)
    player.whenTuned(() => heard.push('blind'))
    tick(0.34)
    expect(heard).toEqual(['opened'])
    tick(0.38)
    expect(heard).toEqual(['opened', 'blind'])
  }))
