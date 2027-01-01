import { clamp } from './grid'
import type { Curve } from './grid'
import { MusicFilter, outputGain, PinkFilter, renderPink, renderSweep, renderSweepCarrier, soloSections, spliceLoop, sweepEnvelope, sweepFade, sweepLevel, toneGain, type Spectrum } from './playback-dsp'
import { pinkKnee, pinkRate, pinkTable } from './pink'
import { fraction, pitch } from './sweep-time'
import { passagePower, type PassageIndex } from './passage'
import { linearPeak, matchLoop, playbackTrim, usesMusicMatch, volumeLimit, type Comparison, type Match, type Setting } from './loudness'
import { LiveSpectrum, type LiveState } from './liveMatch'
import { LIVE_SILENCE_RMS, LiveRecorder } from './liveRing'
import { reloadIfGone } from './outdated'
import { flatResponse, renderPinkImpulse, type Impulse, type PinkSetting } from './eqImpulse'
import { ImpulseWorker } from './eqWorker'

const FADE = 0.009
const GLIDE = 0.003
const EQ_FADE = 0.022
export const initialVolume = 40
export type SweepSignal = 'sine' | 'pink'

type Voice<T extends AudioScheduledSourceNode = AudioBufferSourceNode> = {
  source: T; gate: GainNode; started: number; fadeEnd: number
}
type SweepClock = { from: number; to: number; linear: boolean; length: number; started: number; offset: number }
type Amplitude = { left: AudioParam; right?: AudioParam }
type Sweep = Voice<AudioScheduledSourceNode> & {
  kind: 'sweep'; signal: SweepSignal; clock: SweepClock; repeat: boolean; pink?: PinkEQ
  tail?: { source: AudioScheduledSourceNode; amplitude: Amplitude; until: number }
}
type Scrub = Voice<AudioScheduledSourceNode> & Setting & {
  kind: 'scrub'; signal: SweepSignal; frequency: AudioParam; pink?: PinkEQ
  amplitude: Amplitude; ceilingPeak: number; level: number
}
type Solo = { lowHz: number; highHz: number }
type Frames = { first: number; last: number }
type Window = Frames & { eq: MusicFilter }
type Excerpt = Window & { loop: AudioBuffer; power: Match['power'] }
type Branch = Setting & { filter: AudioNode; mix: GainNode; trim: GainNode; trimDb: number }
type Tuning = Setting & {
  alternate?: Setting; match: Match; limit: number; primary?: Impulse; secondary?: Impulse
  draft?: (curve: Curve) => void; playback: number
}
type Signal = {
  input: GainNode; eq: MusicFilter; bank: EQBank; monitor: Monitor
  outgoing?: EQBank; fadeEnd: number; wanted?: Tuning; building?: Tuning; ready?: Tuning; rendering?: boolean
  listener?: { check(): void; cancel(): void }
}
type Playhead = { from: number; duration: number; offset: number; started: number }
type Music = Voice & Playhead & { kind: 'music'; signal: Signal; audibleAt(time: number): boolean }
type Live = {
  kind: 'live'
  stream: MediaStream
  source: MediaStreamAudioSourceNode
  gate: GainNode
  splitter: ChannelSplitterNode
  left: AnalyserNode
  right: AnalyserNode
  meter: LiveSpectrum
  signal: Signal
  comparison: Comparison
  onState?: (state: LiveState) => void
  audibleAt(time: number): boolean
  release?: boolean
  opening?: number
  fadeEnd?: number
  timer: number
}

export function sweepEndpoint(hz: number, rate: number) {
  if (hz >= rate / 2) {
    throw new RangeError(`This output runs at ${rate / 1000} kHz. Set the sweep end below ${rate / 2000} kHz or switch to a 44.1 kHz or higher output.`)
  }
  return Math.max(20, hz)
}

// Quantize seeks and the audible clock identically. A one-shot ends at the
// last boundary; only a review loop wraps to its first frame there.
export function sweepFrame(seconds: number, rate: number, length: number, repeat: boolean) {
  const frame = Math.max(0, Math.round(seconds * rate))
  return repeat ? frame % length : Math.min(frame, length)
}

function sameSweep(old: SweepClock, from: number, to: number, linear: boolean, length: number) {
  return old.from === from && old.to === to && old.linear === linear && old.length === length
}

// Render edits against the audio clock AFTER the new samples are ready.
// A gain-only edit keeps the very same frame and phase, including on wrap.
// Changing range or direction keeps the current pitch when it still fits.
export function sweepHandoff(old: SweepClock, from: number, to: number, linear: boolean, length: number,
  when: number, rate: number) {
  const frame = sweepFrame(old.offset + when - old.started, rate, old.length, true)
  if (sameSweep(old, from, to, linear, length)) {
    return { clock: old, frame }
  }
  const hz = pitch(old.from, old.to, frame / old.length, old.linear)
  const t = from === to ? 0 : fraction(from, to, hz, linear)
  const next = t >= 0 && t < 1 ? Math.min(length - 1, Math.round(t * length)) : 0
  return { clock: { from, to, linear, length, started: when, offset: next / rate }, frame: next }
}

// A fractional start makes Chromium interpolate every sample, even at unity
// playback rate. At 44.1 kHz a plain 4 ms delay loses 12 dB at 20 kHz.
export function playbackStart({ currentTime, sampleRate }: Pick<BaseAudioContext, 'currentTime' | 'sampleRate'>, delay = 0.004) {
  return (Math.round(currentTime * sampleRate) + Math.ceil(delay * sampleRate)) / sampleRate
}

// Budget time for the final pointer glide, even if the remaining pass is
// shorter than its end taper. Do not shift the seek or the period to do it.
export function sweepResume(ctx: Pick<BaseAudioContext, 'currentTime' | 'sampleRate'>,
  from: number, to: number, linear: boolean, length: number, seek: number) {
  const remaining = (length - seek) / ctx.sampleRate
  const started = playbackStart(ctx, FADE + Math.max(0, sweepFade - remaining))
  const clock = { from, to, linear, length, started, offset: seek / ctx.sampleRate }
  const start = seek === length ? to : pitch(from, to, seek / length, linear)
  return { clock, start, remaining, until: started + remaining }
}

// Anchor the new ramp explicitly. In Chromium, cancelAndHoldAtTime
// followed by a ramp after setTargetAtTime can restart it from zero.
function hold(param: AudioParam, now: number) {
  const value = param.value
  param.cancelScheduledValues(0).setValueAtTime(value, now)
}

function automateLevel(amplitude: Amplitude, now: number, when: number, seconds: number,
  from: number, to: number, linear: boolean, curve: Curve, ceilingPeak: number, right?: Curve) {
  hold(amplitude.left, now)
  if (amplitude.right) hold(amplitude.right, now)
  sweepEnvelope(from, to, seconds, linear, curve, ceilingPeak, (time, gain, fading, rightGain) => {
    if (time <= 0 || fading) {
      amplitude.left.linearRampToValueAtTime(gain, when + time)
      amplitude.right?.linearRampToValueAtTime(rightGain, when + time)
    } else {
      amplitude.left.exponentialRampToValueAtTime(gain, when + time)
      amplitude.right?.exponentialRampToValueAtTime(rightGain, when + time)
    }
  }, right)
}

function startLoop(source: AudioBufferSourceNode, gate: GainNode, until: number, input = gate) {
  source.connect(input)
  source.onended = () => { source.disconnect(); gate.disconnect() }
  source.start(until)
}

// Keep seeks and the handoff clock on the PCM lattice too. Wrap in whole
// frames so rounding a floating-point remainder can't lose a loop boundary.
export function musicOffset({ first, last }: Frames, rate: number, when: number, seek: number | Playhead | null) {
  if (seek === null) return 0
  if (typeof seek === 'number') return Math.max(0, Math.round(seek * rate) - first) % (last - first) / rate
  const head = Math.round((seek.offset + when - seek.started) * rate) % Math.round(seek.duration * rate)
  const frame = Math.round(seek.from * rate) + head
  return frame >= first && frame < last ? (frame - first) / rate : 0
}

export type Recording = Pick<AudioBuffer, 'sampleRate' | 'length' | 'numberOfChannels' | 'getChannelData'> & {
  power: Spectrum; passages: PassageIndex
}

// Only the splice changes; the full-song spectra and FFT scratch survive.
export function musicWindow(buffer: Pick<Recording, 'sampleRate' | 'length' | 'power'>, start: number, end: number, previous?: Window): Window {
  const first = clamp(Math.round(start * buffer.sampleRate), 0, buffer.length - 1)
  const last = clamp(Math.round(end * buffer.sampleRate), first + 1, buffer.length)
  if (previous?.first === first && previous.last === last) return previous
  const eq = previous?.eq ?? new MusicFilter(buffer.power)
  return { first, last, eq }
}

// Saving the audible preview rebuilds its arrays but not its response.
function sameCurve(a?: Curve, b?: Curve) {
  if (a === b) return true
  if (!a || !b) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

// Sine reviews bake both sides of Before/Preview. Pink reviews only cache
// the shared dry carrier. Never cache the long one-shot pass.
export class SweepBuffers<T extends Pick<AudioBuffer, 'sampleRate' | 'length' | 'getChannelData'>> {
  private readonly recent: {
    buffer: T; from: number; to: number; curve?: Curve; right?: Curve; ceilingPeak: number; linear: boolean; pink?: Float32Array
  }[] = []

  private carrier?: { dry: Float32Array; rate: number; from: number; to: number; linear: boolean }

  constructor(private readonly allocate: (length: number, rate: number, channels: number) => T) {}

  // Retain just one mono carrier. A resize or reversal can reuse its storage;
  // the audio graph only ever sees the independent, gain-adjusted buffers.
  private sine(length: number, rate: number, from: number, to: number, linear: boolean) {
    const previous = this.carrier
    if (previous && previous.dry.length === length && previous.rate === rate &&
        previous.from === from && previous.to === to && previous.linear === linear) return previous.dry
    const dry = previous?.dry.length === length ? previous.dry : new Float32Array(length)
    renderSweepCarrier(dry, rate, from, to, linear)
    this.carrier = { dry, rate, from, to, linear }
    return dry
  }

  render(length: number, rate: number, from: number, to: number, curve: Curve,
    repeat: boolean, ceilingPeak = 0, linear = false, pink?: Float32Array, right?: Curve) {
    const cache = repeat && length <= 8 * 192000
    const { recent } = this
    if (cache) {
      for (let i = 0; i < recent.length; i++) {
        const entry = recent[i]
        if (entry.buffer.length !== length || entry.buffer.sampleRate !== rate ||
            entry.from !== from || entry.to !== to || entry.linear !== linear ||
            entry.pink !== pink) continue
        if (!pink && (entry.ceilingPeak !== ceilingPeak ||
            !sameCurve(entry.curve, curve) || !sameCurve(entry.right, right))) continue
        if (i) {
          recent[i] = recent[0]
          recent[0] = entry
        }
        return entry.buffer
      }
    }

    const buffer = this.allocate(length, rate, !pink && right ? 2 : 1)
    if (pink) renderPink(buffer.getChannelData(0), pink, rate, from, to, linear)
    else renderSweep(buffer.getChannelData(0), rate, from, to, curve, ceilingPeak, linear,
      right && { out: buffer.getChannelData(1), curve: right },
      cache ? this.sine(length, rate, from, to, linear) : undefined)
    if (cache) {
      if (recent.length === 2) recent.pop()
      recent.unshift({ buffer, from, to, curve: pink ? undefined : curve.slice(),
        right: pink ? undefined : right?.slice(), ceilingPeak, linear, pink })
    }
    return buffer
  }
}

// Feed a single noise source to both ears. An EQ edit crossfades filters,
// never the carrier, including during the first partial loop after a drag.
// Every drag and pass starts a new filter, usually for an EQ that was just used.
class PinkImpulses {
  private recent: { setting: PinkSetting; impulse: Impulse }[] = []

  take({ curve, right, ceilingPeak }: PinkSetting) {
    return this.recent.find(({ setting }) => setting.ceilingPeak === ceilingPeak &&
      sameCurve(setting.curve, curve) && sameCurve(setting.right, right))?.impulse
  }

  keep({ curve, right, ceilingPeak }: PinkSetting, impulse: Impulse) {
    this.recent = [{ setting: { curve: curve.slice(), right: right?.slice(), ceilingPeak }, impulse }, ...this.recent.slice(0, 2)]
    return impulse
  }
}

class PinkEQ {
  readonly input: GainNode
  private active?: Setting & { ceilingPeak: number; filter: ConvolverNode; mix: GainNode }

  constructor(private readonly eq: PinkFilter, readonly output: GainNode, private readonly impulses: PinkImpulses) {
    this.input = output.context.createGain()
  }

  set(curve: Curve, ceilingPeak: number, right?: Curve) {
    const { input, output, eq, active } = this, ctx = input.context
    if (active && active.ceilingPeak === ceilingPeak &&
        sameCurve(active.curve, curve) && sameCurve(active.right, right)) return

    const impulse = ctx.createBuffer(right ? 2 : 1, eq.size, ctx.sampleRate)
    const made = this.impulses.take({ curve, right, ceilingPeak }) ?? this.impulses.keep({ curve, right, ceilingPeak }, renderPinkImpulse(eq, { curve, right, ceilingPeak }))
    impulse.copyToChannel(made.left, 0)
    if (made.right) impulse.copyToChannel(made.right, 1)
    const filter = ctx.createConvolver(), mix = ctx.createGain()
    filter.normalize = false
    filter.buffer = impulse
    if (active) mix.gain.value = 0
    input.connect(filter).connect(mix).connect(output)
    this.active = { curve: curve.slice(), right: right?.slice(), ceilingPeak, filter, mix }
    if (!active) return

    // Matching time constants also sum to unity when retargeted mid-fade.
    const now = ctx.currentTime
    active.mix.gain.setTargetAtTime(0, now, GLIDE)
    mix.gain.setTargetAtTime(1, now, GLIDE)
    const retire = () => {
      const remaining = now + 10 * GLIDE - ctx.currentTime
      if (remaining > 0) { window.setTimeout(retire, Math.ceil(remaining * 1000)); return }
      input.disconnect(active.filter)
      active.mix.disconnect()
    }
    window.setTimeout(retire, 1000 * 10 * GLIDE)
  }
}

type ProfileFade = { start: number; from: number; center?: number; end: number }

// Blind draws and A/B/X switches always pass through the same brief equal
// blend, even when both labels mean the same EQ. The two warm, phase-aligned
// paths sum to unity throughout. Retarget from the mix at the scheduled frame.
export function profileFade(start: number, swap: boolean, blind: boolean, previous?: ProfileFade): ProfileFade {
  let active = 1
  if (previous && start < previous.end) {
    const { from, center, end } = previous
    if (center === undefined) active = 1 - (end - start) / EQ_FADE
    else if (start < center) active = 0.5 + (from - 0.5) * (center - start) / EQ_FADE
    else active = 1 - 0.5 * Math.min(1, (end - start) / EQ_FADE)
  }
  const from = clamp(swap ? 1 - active : active, 0, 1)
  if (!blind) return { start, from, end: start + (1 - from) * EQ_FADE }
  const center = start + EQ_FADE
  return { start, from, center, end: center + 0.05 + EQ_FADE }
}

// Keep only the untrimmed PCM, never a convolver's history or a passage's
// level. Two recent stereo pairs per recording cost 512 KiB at 48 kHz.
const impulses = new WeakMap<MusicFilter, (Setting & { buffer: AudioBuffer })[]>()

function cachedImpulse(eq: MusicFilter, curve: Curve, right?: Curve) {
  const recent = impulses.get(eq)
  if (!recent) return
  for (let i = 0; i < recent.length; i++) {
    const entry = recent[i]
    if (!sameCurve(entry.curve, curve) || !sameCurve(entry.right, right)) continue
    for (let j = i; j > 0; j--) recent[j] = recent[j - 1]
    recent[0] = entry
    return entry.buffer
  }
}

function needsImpulse(eq: MusicFilter, { curve, right }: Setting) {
  return !cachedImpulse(eq, curve, right) && !flatResponse(eq.power.reference, curve, right)
}

function musicImpulse(ctx: BaseAudioContext, eq: MusicFilter, curve: Curve, right?: Curve, ready?: Impulse) {
  const cached = cachedImpulse(eq, curve, right)
  if (cached) return cached
  const flat = flatResponse(eq.power.reference, curve, right)
  if (flat && flat.left === flat.right) return flat.left

  // A mono impulse applies independently to both ears. With two impulses
  // Web Audio sends a mono input to both, preserving the inter-ear level.
  const stereo = right && right !== curve
  const buffer = ctx.createBuffer(stereo ? 2 : 1, flat ? 1 : eq.size, ctx.sampleRate)
  if (flat) {
    buffer.getChannelData(0)[0] = flat.left
    buffer.getChannelData(1)[0] = flat.right
  } else if (ready) {
    buffer.copyToChannel(ready.left, 0)
    if (ready.right) buffer.copyToChannel(ready.right, 1)
  } else {
    eq.impulse(curve, buffer.getChannelData(0), stereo ? { curve: right, out: buffer.getChannelData(1) } : undefined, null)
  }

  let recent = impulses.get(eq)
  if (!recent) impulses.set(eq, recent = [])
  if (recent.length === 4) recent.pop()
  recent.unshift({ curve, right, buffer })
  return buffer
}

// Feed both Compare filters from the first source frame. A newly connected
// convolver lacks the preceding bass cycles, even with a short warm-up.
class EQBank {
  readonly mix: GainNode
  active: Branch
  private alternate?: Branch
  private fade?: ProfileFade
  private trimEnd = 0
  private position: number | null

  constructor(private readonly input: GainNode, output: GainNode, private readonly eq: MusicFilter,
    public match: Match, private volume: number, gain: number, curve: Curve, right?: Curve, alternate?: Setting, ready?: Tuning, public limit = volumeLimit(match, eq)) {
    // A render can trail the slider. Apply its own manual position even
    // though the current music spectrum and shared headroom are newer.
    this.position = alternate ? null : (ready?.match ?? match).comparison.position ?? null
    if (alternate) {
      this.mix = input.context.createGain()
      this.active = this.branch(this.mix, 1, curve, right, ready?.primary)
      this.alternate = this.branch(this.mix, 0, alternate.curve, alternate.right, ready?.secondary)
      this.mix.gain.value = gain
      this.mix.connect(output)
    } else {
      this.active = this.branch(output, gain, curve, right, ready?.primary)
      this.mix = this.active.mix
    }
  }

  private branch(output: GainNode, gain: number, curve: Curve, right?: Curve, ready?: Impulse): Branch {
    const { input, eq, match } = this, ctx = input.context
    const impulse = musicImpulse(ctx, eq, curve, right, ready)
    let filter: AudioNode
    if (typeof impulse === 'number') {
      const master = ctx.createGain()
      // Match ConvolverNode's speaker downmix before applying the output ceiling.
      master.channelCount = 2
      master.channelCountMode = 'clamped-max'
      master.gain.value = impulse
      filter = master
    } else {
      const convolver = ctx.createConvolver()
      convolver.normalize = false
      convolver.buffer = impulse
      filter = convolver
    }
    const trim = ctx.createGain(), mix = ctx.createGain()
    const trimDb = playbackTrim(match, curve, right, undefined, this.position)
    trim.gain.value = this.gain(trimDb)
    mix.gain.value = gain
    input.connect(filter).connect(trim).connect(mix).connect(output)
    return { filter, mix, trim, trimDb, curve, right }
  }

  // Ramp the product, not two factors that can overshoot when one rises
  // faster than the other falls. A fresh bank starts at its final gain;
  // an outgoing bank never inherits the next voice's volume allowance.
  private gain(db: number) {
    return Math.min(this.volume, this.limit) * 10 ** (db / 20) / 4
  }

  setVolume(volume: number) {
    if (this.volume === volume) return
    this.volume = volume
    this.level(this.active, 0.006)
    if (this.alternate) this.level(this.alternate, 0.006)
  }

  // A new loop changes only relative gain. Keep the live convolvers (and
  // their bass history) intact, independently of any A/B crossfade.
  rematch(match: Match, curve?: Curve, right?: Curve) {
    const old = this.match
    if (match === old) return
    const { comparison } = match
    const sameComparison = comparison === old.comparison
    this.match = match
    // The slider's position alone can't change the limit.
    const before = old.comparison
    if (match.power !== old.power || match.anchorDb !== old.anchorDb || match.peakDb !== old.peakDb || comparison.center !== before.center ||
        comparison.a !== before.a || comparison.b !== before.b || comparison.corners !== before.corners) this.limit = volumeLimit(match, this.eq)
    // An outgoing filter still represents its own blend until it fades out.
    // Reuse it at the new position only when its response is unchanged.
    const position = comparison.position
    if (position === undefined) this.position = null
    else if (!this.alternate && position !== this.position && curve && this.matches(curve, right)) {
      this.position = position
    }
    // A different pair or mode can release considerable shared headroom.
    // Ease that change in more slowly than a spectrum or manual slider update.
    const manualEdit = comparison.mode === 'manual' && old.comparison.mode === 'manual' &&
      comparison.center === old.comparison.center && match.anchorDb === old.anchorDb
    const time = sameComparison || manualEdit ? 0.012 : 0.1
    this.level(this.active, time, old)
    if (this.alternate) this.level(this.alternate, time, old)
  }

  private level(branch: Branch, time: number, previous?: Match) {
    if (previous) {
      const db = playbackTrim(this.match, branch.curve, branch.right, undefined, this.position)
      if (previous.peakDb === this.match.peakDb && Math.abs(db - branch.trimDb) < 1e-8) return
      branch.trimDb = db
    }
    const now = this.input.context.currentTime
    const gain = this.gain(branch.trimDb)
    // A silent profile can take its new match immediately. A volume
    // gesture, like the old common master, must ramp both sides together.
    if (previous && branch !== this.active && (!this.fade || now >= this.fade.end)) {
      branch.trim.gain.cancelScheduledValues(now).setValueAtTime(gain, now)
    } else {
      branch.trim.gain.setTargetAtTime(gain, now, time)
      // At six time constants less than 0.25% of the gain step remains.
      if (previous) this.trimEnd = now + 6 * time
    }
  }

  get fadeEnd() { return Math.max(this.fade?.end ?? 0, this.trimEnd) }

  matches(curve: Curve, right?: Curve) {
    return sameCurve(this.active.curve, curve) && sameCurve(this.active.right, right)
  }

  select(curve: Curve, right?: Curve, alternate?: Setting, blind = false) {
    const { active, alternate: other } = this
    if (!other || !alternate) return !other && !alternate && this.matches(curve, right)
    const same = active.curve === curve && active.right === right
    if (same) {
      if (other.curve !== alternate.curve || other.right !== alternate.right) {
        // Only the silent profile changed. Preserve the playing filter's history.
        if (this.fade && this.input.context.currentTime < this.fade.end) return false
        this.alternate = this.branch(this.mix, 0, alternate.curve, alternate.right)
        this.disconnect(other)
        return true
      }
      if (!blind) return true
    } else {
      if (other.curve !== curve || other.right !== right ||
          active.curve !== alternate.curve || active.right !== alternate.right) return false
      this.active = other
      this.alternate = active
    }

    // Put both channel ramps on the same future render block. Cancelling
    // an in-flight ramp at currentTime can rewind it by a quantum.
    const fade = this.fade = profileFade(playbackStart(this.input.context), !same, blind, this.fade)
    const ramp = (gain: AudioParam, from: number, to: number) => {
      if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(fade.start)
      else gain.cancelScheduledValues(fade.start).linearRampToValueAtTime(from, fade.start)
      gain.setValueAtTime(from, fade.start)
      if (fade.center !== undefined) {
        gain.linearRampToValueAtTime(0.5, fade.center).setValueAtTime(0.5, fade.end - EQ_FADE)
      }
      gain.linearRampToValueAtTime(to, fade.end)
    }
    ramp(this.active.mix.gain, fade.from, 1)
    ramp(this.alternate!.mix.gain, 1 - fade.from, 0)
    return true
  }

  private disconnect(branch: Branch) {
    this.input.disconnect(branch.filter)
    branch.filter.disconnect()
    branch.trim.disconnect()
    branch.mix.disconnect()
  }

  close() {
    this.disconnect(this.active)
    if (this.alternate) {
      this.disconnect(this.alternate)
      this.mix.disconnect()
    }
  }
}

// Solo lives after the two crossfading EQ branches. Sliding an edge glides
// the existing poles in cents instead of swapping in a cold resonant filter.
class Monitor {
  readonly input: GainNode
  private readonly dry: GainNode
  private readonly output: GainNode
  private wet?: { filters: BiquadFilterNode[]; mix: GainNode }
  private release?: number

  constructor(private readonly ctx: AudioContext, master: AudioNode, range: Solo | null) {
    this.input = ctx.createGain()
    this.dry = ctx.createGain()
    this.output = ctx.createGain()
    this.input.connect(this.dry).connect(this.output).connect(master)
    if (range) this.set(range, true)
  }

  set(range: Solo | null, initial = false) {
    const { ctx } = this
    const now = ctx.currentTime
    if (range) {
      if (this.wet) {
        for (let i = 0; i < this.wet.filters.length; i++) {
          const filter = this.wet.filters[i], hz = range[soloSections[i].edge]
          filter.detune.setTargetAtTime(1200 * Math.log2(hz / filter.frequency.value), now, 0.025)
        }
        if (this.release === undefined) return
        window.clearTimeout(this.release)
        this.release = undefined
      } else {
        let tail: AudioNode = this.input
        const filters = soloSections.map(({ type, edge, qDb }) => {
          const filter = ctx.createBiquadFilter()
          filter.type = type
          filter.Q.value = qDb
          filter.frequency.value = range[edge]
          tail = tail.connect(filter)
          return filter
        })
        const mix = ctx.createGain()
        mix.gain.value = 0
        tail.connect(mix).connect(this.output)
        this.wet = { filters, mix }
      }
    } else if (this.wet) {
      // Retain the warm chain if the listener toggles back during the fade.
      const wet = this.wet
      const retire = () => {
        const remaining = now + 0.07 - ctx.currentTime
        if (remaining > 0) { this.release = window.setTimeout(retire, Math.ceil(remaining * 1000)); return }
        this.input.disconnect(wet.filters[0])
        wet.mix.disconnect()
        this.wet = undefined
        this.release = undefined
      }
      this.release = window.setTimeout(retire, 70)
    }
    if (!this.wet) return
    if (initial) {
      this.dry.gain.value = 0
      this.wet.mix.gain.value = 1
    } else {
      this.dry.gain.setTargetAtTime(range ? 0 : 1, now, 0.006)
      this.wet.mix.gain.setTargetAtTime(range ? 1 : 0, now, 0.006)
    }
  }

  close(source: AudioBufferSourceNode | null, when: number, onDone?: () => void) {
    window.clearTimeout(this.release)
    // Mute both the EQ and solo tails on stop, seek or restart.
    this.output.gain.setValueAtTime(1, when).linearRampToValueAtTime(0, when + FADE)
    if (source) {
      source.addEventListener('ended', () => this.output.disconnect())
    } else {
      const delay = Math.max(0, Math.ceil((when + FADE - this.ctx.currentTime) * 1000)) + 15
      window.setTimeout(() => {
        this.output.disconnect()
        onDone?.()
      }, delay)
    }
  }
}

// A linear path up to -2 dBFS, soft ceiling for unusually large transients.
// Music and sweep gains feed this at 1/4 scale to avoid the shaper's input rail.
function ceiling(ctx: AudioContext) {
  const node = ctx.createWaveShaper()
  const transfer = new Float32Array(4097)
  for (let i = 0; i < transfer.length; i++) {
    const x = i / 512 - 4, over = Math.abs(x) - linearPeak
    transfer[i] = over <= 0 ? x : Math.sign(x) * (linearPeak + (1 - linearPeak) * Math.tanh(over / (1 - linearPeak)))
  }
  node.curve = transfer
  return node
}

type SpectrumTap = { input: GainNode; left: AnalyserNode; right?: AnalyserNode; close(): void }

// Tap the gated signal before EQ and solo. The live matching analysers
// use a much longer window and sit upstream of the playback gate.
function spectrumTap(voice: Music | Live, fftSize: number): SpectrumTap {
  const { input } = voice.signal
  const channel = () => {
    const node = input.context.createAnalyser()
    node.fftSize = fftSize
    node.smoothingTimeConstant = 0
    return node
  }
  // AnalyserNode downmixes to mono, which can cancel opposite-phase music.
  const left = channel()
  const right = voice.kind === 'music' && voice.source.buffer?.numberOfChannels === 1 ? undefined : channel()
  const tap = right ? input.context.createChannelSplitter(2) : left
  if (right) {
    tap.connect(left, 0)
    tap.connect(right, 1)
  }
  input.connect(tap)
  return {
    input, left, right,
    close() { input.disconnect(tap); tap.disconnect() },
  }
}

export class Player {
  private audio?: AudioContext
  private idleTimer?: number
  private awake = false
  private suspending?: Promise<void>
  private output!: WaveShaperNode
  private master!: GainNode // Sweep and scrub volume only.
  private volume = outputGain(initialVolume / 100)
  private playback = 0
  private current?: Sweep | Scrub | Music | Live
  private pausedAt = 0
  private clock = 0
  private readonly sweepBuffers = new SweepBuffers((length, rate, channels) => this.context.createBuffer(channels, length, rate))
  private pink?: Float32Array<ArrayBuffer>
  private carrier?: AudioBuffer
  private pinkFilter?: PinkFilter
  private readonly pinkImpulses = new PinkImpulses()
  private excerpts = new WeakMap<Recording, Excerpt>()
  private readonly impulses = new ImpulseWorker()
  private solo: Solo | null = null
  private liveTap?: {
    stream: MediaStream; source: MediaStreamAudioSourceNode; recorder: LiveRecorder
    meter: LiveSpectrum; eq: MusicFilter
    paused?: { match: Match; active: Setting & { trimDb: number } }
  }
  private retiring = new Map<MediaStream, Live>()

  setSolo(range: Solo | null): void {
    if (range?.lowHz === this.solo?.lowHz && range?.highHz === this.solo?.highHz) return
    this.solo = range
    if (this.current?.kind === 'music' || this.current?.kind === 'live') this.current.signal.monitor.set(range)
  }

  private get context(): AudioContext {
    if (!this.audio) {
      // Otherwise an iPhone's silent switch mutes the music.
      const { audioSession } = navigator as Navigator & { audioSession?: { type: string } }
      if (audioSession) audioSession.type = 'playback'
      const ctx = this.audio = new AudioContext({ latencyHint: 'interactive' })
      this.master = ctx.createGain()
      this.master.gain.value = this.volume / 4
      this.output = ceiling(ctx)
      this.master.connect(this.output).connect(ctx.destination)
    }
    return this.audio
  }

  // Decode directly to the output rate. A mismatched AudioBuffer would be
  // linearly resampled again by the source during every pass of the loop.
  decodeAudioData(data: ArrayBuffer) {
    const decoded = this.context.decodeAudioData(data)
    this.sleepWhenIdle()
    return decoded
  }

  // Decoding, cancelling a tab picker and finishing a one-shot can all
  // leave a running context without a voice. Let short pauses and tails
  // finish, then release the device until the next playback request.
  private sleepWhenIdle() {
    window.clearTimeout(this.idleTimer)
    this.idleTimer = window.setTimeout(() => {
      const ctx = this.audio
      if (this.current || this.awake || ctx?.state !== 'running') return
      this.suspending = ctx.suspend().finally(() => { this.suspending = undefined })
    }, 2000)
  }

  attachLiveBuffer(stream: MediaStream, onSeconds: (seconds: number) => void): LiveRecorder {
    this.detachLiveBuffer()
    const ctx = this.context
    const source = ctx.createMediaStreamSource(stream)
    const meter = new LiveSpectrum(ctx.sampleRate)
    const recorder = new LiveRecorder(ctx, source, onSeconds, meter, reloadIfGone)
    this.liveTap = { stream, source, recorder, meter, eq: new MusicFilter(meter.base) }
    return recorder
  }

  detachLiveBuffer(): void {
    if (!this.liveTap) return
    this.liveTap.recorder.detach()
    // Playback owns its own connections until the output ramp completes.
    this.liveTap = undefined
  }

  releaseLive(stream: MediaStream) {
    const fading = this.retiring.get(stream)
    if (fading) fading.release = true
    else for (const track of stream.getTracks()) track.stop()
  }

  /** A phone takes about half a second to wake its output, too long for the start of a drag. */
  keepAwake(awake: boolean) {
    this.awake = awake
    if (!awake && this.audio) this.sleepWhenIdle()
  }

  async unlock(): Promise<void> {
    const ctx = this.context
    window.clearTimeout(this.idleTimer)
    if (this.suspending) await this.suspending
    if (ctx.state !== 'running') await ctx.resume()
    this.sleepWhenIdle()
  }

  setVolume(value: number): void {
    this.volume = outputGain(value)
    if (!this.audio) return
    this.master.gain.setTargetAtTime(this.volume / 4, this.audio.currentTime, 0.006)
    const voice = this.current
    if (voice?.kind === 'music' || voice?.kind === 'live') {
      if (!this.volume) {
        this.playback++
        voice.signal.listener?.cancel()
      }
      voice.signal.outgoing?.setVolume(this.volume)
      voice.signal.bank.setVolume(this.volume)
    }
  }

  // Use the device's output clock, not the render head, which may be many
  // frames ahead on wireless devices. Extrapolate between render quanta.
  private outputTime() {
    const ctx = this.context
    const stamp = ctx.getOutputTimestamp?.()
    const audible = stamp?.performanceTime && stamp.contextTime !== undefined && ctx.state === 'running'
      ? stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000
      : ctx.currentTime - (ctx.baseLatency || 0) - (ctx.outputLatency || 0)
    this.clock = clamp(audible, this.clock, ctx.currentTime)
    return this.clock
  }

  private elapsed(voice: Pick<Voice, 'started'>) {
    return Math.max(0, this.outputTime() - voice.started)
  }

  get frequency(): number {
    const voice = this.current
    if (voice?.kind !== 'sweep') return 0
    const { clock } = voice
    const frame = sweepFrame(clock.offset + this.elapsed(clock), this.context.sampleRate, clock.length, voice.repeat)
    if (frame === clock.length) {
      this.current = undefined
      this.sleepWhenIdle()
      return 0
    }
    return pitch(clock.from, clock.to, frame / clock.length, clock.linear)
  }

  get playing(): boolean { return !!this.current }

  get playingLive(): boolean { return this.current?.kind === 'live' }

  get playingMusic(): boolean { return this.current?.kind === 'music' || this.current?.kind === 'live' }

  watchSpectrum() {
    const ctx = this.audio
    const sampleRate = ctx?.sampleRate ?? 0
    // Up to 6 Hz per bin at common rates, ~85 ms to the window center.
    const fftSize = sampleRate && Math.min(32768, 2 ** Math.ceil(Math.log2(sampleRate / 6)))
    let tap: SpectrumTap | undefined
    let closed = false
    const follow = () => {
      const current = this.current
      const voice = !closed && ctx?.state === 'running' && this.volume > 0 &&
        (current?.kind === 'music' || current?.kind === 'live') ? current : undefined
      // An aligned loop edit keeps the input; a seek or swap needs fresh bins.
      if (tap?.input !== voice?.signal.input) {
        tap?.close()
        tap = voice && spectrumTap(voice, fftSize)
      }
      return tap
    }
    follow()
    return {
      sampleRate, fftSize,
      read(left: Float32Array<ArrayBuffer>, right: Float32Array<ArrayBuffer>) {
        const source = follow()
        if (!source) return false
        source.left.getFloatFrequencyData(left)
        if (source.right) source.right.getFloatFrequencyData(right)
        else right.set(left)
        return true
      },
      close() { closed = true; follow() },
    }
  }

  get position(): number {
    const voice = this.current
    if (voice?.kind !== 'music') return this.pausedAt
    return voice.from + (voice.offset + this.elapsed(voice)) % voice.duration
  }

  stop(): void {
    const voice = this.current
    if (!voice) return
    if (voice.kind === 'music') this.pausedAt = this.position
    this.current = undefined
    this.fadeOut(voice, this.context.currentTime)
    this.sleepWhenIdle()
  }

  private fadeOut(voice: Sweep | Scrub | Music | Live, when: number, keep?: Signal, end = when + FADE) {
    if (voice.kind === 'music' || voice.kind === 'live') {
      this.playback++
      voice.signal.listener?.cancel()
    }
    if (voice.kind === 'live') {
      window.clearInterval(voice.timer)
      window.clearTimeout(voice.opening)
      if (this.liveTap?.stream === voice.stream) {
        const { match, active: { curve, right, trimDb } } = voice.signal.bank
        this.liveTap.paused = { match, active: { curve, right, trimDb } }
      }
      this.retiring.set(voice.stream, voice)
      voice.signal.monitor.close(null, when, () => {
        try { voice.source.disconnect(voice.splitter) } catch { /* already disconnected */ }
        try { voice.source.disconnect(voice.gate) } catch { /* already disconnected */ }
        voice.splitter.disconnect()
        voice.left.disconnect()
        voice.right.disconnect()
        voice.gate.disconnect()
        voice.signal.bank.close()
        if (this.retiring.get(voice.stream) === voice) {
          this.retiring.delete(voice.stream)
          if (voice.release) this.releaseLive(voice.stream)
        }
      })
      return
    }
    if (voice.kind === 'music' && voice.signal !== keep) {
      // Close after the filters. Cancel an unstarted voice rather than
      // letting it briefly start during the monitor's final fade.
      if (when <= voice.started) voice.gate.disconnect()
      voice.signal.monitor.close(voice.source, when)
    } else {
      const gain = voice.gate.gain
      gain.cancelScheduledValues(when)
      if (when > voice.started && when <= voice.fadeEnd) {
        gain.linearRampToValueAtTime((when - voice.started) / (voice.fadeEnd - voice.started), when)
      } else gain.setValueAtTime(when <= voice.started ? 0 : 1, when)
      gain.linearRampToValueAtTime(0, end)
    }
    if (voice.kind === 'sweep' && voice.tail && end < voice.tail.until) voice.tail.source.stop(end)
    voice.source.stop(end)
  }

  private fadeIn<T extends AudioScheduledSourceNode>(source: T, gate: GainNode, started: number,
    output = this.master, fadeEnd = started + FADE): Voice<T> {
    gate.connect(output)
    source.onended = () => { source.disconnect(); gate.disconnect() }
    gate.gain.setValueAtTime(0, started)
    gate.gain.linearRampToValueAtTime(1, fadeEnd)
    return { source, gate, started, fadeEnd }
  }

  sweep(fromHz: number, toHz: number, seconds: number, curve: Curve, repeat: boolean,
    ceilingPeak = 0, linear = false, offsetSeconds?: number, signal: SweepSignal = 'sine', right?: Curve): void {
    const previous = this.current?.kind === 'scrub' || this.current?.kind === 'sweep' ? this.current : undefined
    const old = repeat && offsetSeconds === undefined && previous?.kind === 'sweep' && previous.repeat
      ? previous : undefined
    let tone = previous?.kind === 'scrub' && previous.signal === signal &&
      (previous.pink || !!previous.right === !!right) ? previous : undefined
    // Keep an outgoing signal audible while preparing the other carrier.
    const outgoing = old ?? (signal === 'pink' || previous?.signal === 'pink' ? previous : undefined)
    if (!outgoing && !tone) this.stop()
    const ctx = this.context, rate = ctx.sampleRate
    const from = sweepEndpoint(fromHz, rate), to = sweepEndpoint(toHz, rate)
    const length = Math.max(1, Math.round(seconds * rate))
    // At the far handle, finish the held note before wrapping to frame zero.
    const seek = sweepFrame(offsetSeconds ?? 0, rate, length, repeat && !tone)
    if (!repeat && seek === length) { this.stop(); return }
    if (old?.pink && signal === 'pink' && sameSweep(old.clock, from, to, linear, length)) {
      old.pink.set(curve, ceilingPeak, right)
      return
    }

    // A long pass uses the same native carrier as a drag. No PCM proportional
    // to the pass duration, which can hold up a phone, and no JS playback timer.
    if (!repeat && !tone) {
      tone = this.startScrub(pitch(from, to, seek / length, linear), curve, ceilingPeak, signal, right, outgoing)
    }

    // Only the *next* full review needs PCM. Keep the current sound audible
    // while it renders, then schedule both sides of the wrap on the same frame.
    const prepare = () => {
      const source = ctx.createBufferSource()
      const pink = signal === 'pink' ? this.pink ??= pinkTable() : undefined
      source.buffer = this.sweepBuffers.render(length, rate, from, to, curve, repeat, ceilingPeak, linear, pink, right)
      source.loop = repeat
      return source
    }
    if (tone) {
      const source = repeat ? prepare() : undefined
      tone.pink?.set(curve, ceilingPeak, right)
      const { clock, start, remaining, until } = sweepResume(ctx, from, to, linear, length, seek)
      const when = clock.started
      const { source: held, frequency, amplitude, gate, started, fadeEnd } = tone
      const now = ctx.currentTime
      hold(frequency, now)
      frequency.linearRampToValueAtTime(signal === 'pink' ? pinkRate(start, rate) : start, when)
      if (remaining) {
        const ramp = (hz: number, time: number) => {
          const value = signal === 'pink' ? pinkRate(hz, rate) : hz
          if (linear) frequency.linearRampToValueAtTime(value, time)
          else frequency.exponentialRampToValueAtTime(value, time)
        }
        if (signal === 'pink') {
          const knee = pinkKnee(rate)
          if (knee > Math.min(start, to) && knee < Math.max(start, to)) {
            ramp(knee, when + remaining * fraction(start, to, knee, linear))
          }
        }
        ramp(to, until)
      }
      if (tone.pink) {
        // Release after EQ so even a ringing bass filter is silent at the cut.
        amplitude.left.setValueAtTime(1, until - sweepFade).linearRampToValueAtTime(0, until)
        if (source) amplitude.left.linearRampToValueAtTime(1, until + FADE)
      } else automateLevel(amplitude, now, when, remaining, start, to, linear, curve, ceilingPeak, right)
      if (source) {
        startLoop(source, gate, until, tone.pink?.input)
        held.onended = () => held.disconnect()
      }
      held.stop(until)
      this.current = { kind: 'sweep', signal, pink: tone.pink, source: source ?? held, gate, started, fadeEnd, clock, repeat,
        tail: source && { source: held, amplitude, until } }
      return
    }

    const source = prepare()
    const pink = signal === 'pink' ? this.pinkEQ(ctx.createGain(), curve, ceilingPeak, right) : undefined
    const when = Math.max(old?.clock.started ?? 0, playbackStart(ctx))
    const { clock, frame } = old ? sweepHandoff(old.clock, from, to, linear, length, when, rate)
      : { clock: { from, to, linear, length, started: when, offset: seek / rate }, frame: seek }
    // Sine bakes EQ into its loop. Replace the not-yet-started buffer and
    // retune the running oscillator's gain without disturbing its phase.
    if (old?.tail && old.signal === 'sine' && signal === 'sine' && clock === old.clock && when < old.tail.until &&
        !!old.tail.amplitude.right === !!right) {
      const { amplitude, until } = old.tail
      const remaining = until - when
      if (remaining > sweepFade) {
        automateLevel(amplitude, ctx.currentTime, when, remaining, pitch(from, to, frame / length, linear), to, linear, curve, ceilingPeak, right)
      }
      const { gate, source: pending } = old
      startLoop(source, gate, until)
      pending.disconnect()
      pending.onended = null
      pending.stop()
      old.source = source
      return
    }
    const gate = pink?.output ?? ctx.createGain()
    source.connect(pink?.input ?? gate)
    const end = outgoing && outgoing.fadeEnd > when ? outgoing.fadeEnd : when + FADE
    const voice = this.fadeIn(source, gate, when, this.master, end)
    source.start(when, frame / rate)
    if (outgoing) this.fadeOut(outgoing, when, undefined, end)
    this.current = { ...voice, kind: 'sweep', signal, clock, repeat, pink }
  }

  scrub(hz: number, curve: Curve, ceilingPeak: number, signal: SweepSignal = 'sine', right?: Curve): void {
    const ctx = this.context
    try {
      hz = sweepEndpoint(hz, ctx.sampleRate)
    } catch (error) {
      this.stop()
      throw error
    }
    const voice = this.current
    if (voice?.kind === 'scrub' && voice.signal === signal && (voice.pink || !!voice.right === !!right)) {
      if (voice.pink) {
        voice.pink.set(curve, ceilingPeak, right)
        voice.frequency.setTargetAtTime(pinkRate(hz, ctx.sampleRate), ctx.currentTime, GLIDE)
        return
      }
      if (voice.curve !== curve || voice.right !== right || voice.ceilingPeak !== ceilingPeak) {
        voice.curve = curve
        voice.right = right
        voice.ceilingPeak = ceilingPeak
        voice.level = sweepLevel(curve, ceilingPeak, right)
      }
      const now = ctx.currentTime
      voice.frequency.setTargetAtTime(hz, now, GLIDE)
      voice.amplitude.left.setTargetAtTime(toneGain(curve, hz, voice.level), now, GLIDE)
      if (right) voice.amplitude.right!.setTargetAtTime(toneGain(right, hz, voice.level), now, GLIDE)
      return
    }

    const previous = voice?.kind === 'sweep' || voice?.kind === 'scrub' ? voice : undefined
    if (!previous) this.stop()
    this.current = this.startScrub(hz, curve, ceilingPeak, signal, right, previous)
  }

  private pinkCarrier() {
    if (!this.carrier) {
      const table = this.pink ??= pinkTable()
      this.carrier = this.context.createBuffer(1, table.length, this.context.sampleRate)
      this.carrier.copyToChannel(table, 0)
    }
    return this.carrier
  }

  /** Pink noise and its filter take a slow phone up to half a second. Have both ready before the first drag. */
  async preparePink(curve: Curve, ceilingPeak: number, right?: Curve) {
    const setting = { curve, right, ceilingPeak }
    if (!this.audio || this.carrier && this.pinkImpulses.take(setting)) return
    const result = await this.impulses.pink({ rate: this.audio.sampleRate, table: !this.pink, pink: setting })
    if (!result) return
    if (result.table) this.pink ??= result.table
    if (this.pink) this.pinkCarrier()
    if (!this.pinkImpulses.take(setting)) this.pinkImpulses.keep(setting, result.impulses[0])
  }

  private pinkEQ(output: GainNode, curve: Curve, ceilingPeak: number, right?: Curve) {
    const eq = new PinkEQ(this.pinkFilter ??= new PinkFilter(output.context.sampleRate), output, this.pinkImpulses)
    eq.set(curve, ceilingPeak, right)
    return eq
  }

  private startScrub(hz: number, curve: Curve, ceilingPeak: number, signal: SweepSignal,
    right?: Curve, previous?: Sweep | Scrub): Scrub {
    const ctx = this.context
    let source: AudioScheduledSourceNode, frequency: AudioParam
    if (signal === 'pink') {
      const noise = ctx.createBufferSource()
      noise.buffer = this.pinkCarrier()
      noise.loop = true
      noise.playbackRate.value = pinkRate(hz, ctx.sampleRate)
      source = noise
      frequency = noise.playbackRate
    } else {
      const oscillator = ctx.createOscillator()
      oscillator.frequency.value = hz
      source = oscillator
      frequency = oscillator.frequency
    }
    const gate = ctx.createGain(), left = ctx.createGain()
    const amplitude: Amplitude = { left: left.gain }
    const pink = signal === 'pink' ? this.pinkEQ(left, curve, ceilingPeak, right) : undefined
    const level = pink ? 1 : sweepLevel(curve, ceilingPeak, right)
    if (pink) {
      source.connect(pink.input)
      left.connect(gate)
    } else {
      left.gain.value = toneGain(curve, hz, level)
      source.connect(left)
      if (right) {
        const second = ctx.createGain(), stereo = ctx.createChannelMerger(2)
        amplitude.right = second.gain
        second.gain.value = toneGain(right, hz, level)
        left.connect(stereo, 0, 0)
        source.connect(second).connect(stereo, 0, 1)
        stereo.connect(gate)
      } else left.connect(gate)
    }
    const when = previous ? playbackStart(ctx) : ctx.currentTime
    const end = previous && previous.fadeEnd > when ? previous.fadeEnd : when + FADE
    const tone = this.fadeIn(source, gate, when, this.master, end)
    source.start(when)
    if (previous) this.fadeOut(previous, when, undefined, end)
    return { ...tone, kind: 'scrub', signal, frequency, amplitude, curve, right, ceilingPeak, level, pink }
  }

  releaseRecording(buffer: Recording) {
    this.excerpts.delete(buffer)
  }

  private excerpt(buffer: Recording, start: number, end: number): Excerpt {
    const cached = this.excerpts.get(buffer)
    const window = musicWindow(buffer, start, end, cached)
    if (cached === window) return cached
    const loop = this.context.createBuffer(buffer.numberOfChannels, window.last - window.first, buffer.sampleRate)
    for (let i = 0; i < buffer.numberOfChannels; i++) {
      spliceLoop(buffer.getChannelData(i), window.first, loop.getChannelData(i), buffer.sampleRate)
    }
    const power = window.first === 0 && window.last === buffer.length ? buffer.power
      : passagePower(buffer.passages, window.first / buffer.sampleRate, window.last / buffer.sampleRate)
    const excerpt = { ...window, loop, power }
    this.excerpts.set(buffer, excerpt)
    return excerpt
  }

  play(buffer: Recording, startSeconds: number, endSeconds: number, offsetSeconds: number | null,
    curve: Curve, right: Curve | undefined, comparison: Comparison, alternate?: Setting): void {
    // Prepare everything while the old loop still plays. The audio clock
    // schedules both fades together, with no deferred JS restart to cancel.
    const excerpt = this.excerpt(buffer, startSeconds, endSeconds)
    this.impulses.warm(excerpt.eq)
    const old = this.current, from = excerpt.first / buffer.sampleRate
    const follow = offsetSeconds === null && old?.kind === 'music'
    const sameSong = old?.kind === 'music' && old.signal.eq === excerpt.eq
    const continuing = follow && sameSong
    const match = matchLoop(excerpt.power, comparison, sameSong ? old.signal.bank : undefined)
    if (continuing && old.source.buffer === excerpt.loop) {
      // A new comparison can keep the same manually selected passage.
      old.signal.bank.rematch(match, curve, right)
      this.tune(curve, right, alternate)
      return
    }
    const source = this.context.createBufferSource(), gate = this.context.createGain()
    source.buffer = excerpt.loop
    source.loop = true
    source.connect(gate)
    let when = playbackStart(this.context)
    let offset = continuing ? musicOffset(excerpt, buffer.sampleRate, when, old) : 0
    let signal: Signal
    if (continuing && (offset > 0 || (old.signal.bank.match.comparison !== comparison && old.signal.bank.matches(curve, right)))) {
      // Crossfade before EQ for aligned edits and accepted previews, even
      // when the next question selects a different part of the song.
      signal = old.signal
      signal.bank.rematch(match, curve, right)
    } else {
      const input = this.context.createGain()
      const monitor = new Monitor(this.context, this.output, this.solo)
      const bank = new EQBank(input, monitor.input, excerpt.eq, match, this.volume, 1, curve, right, alternate)
      signal = { input, eq: excerpt.eq, bank, monitor, fadeEnd: 0 }
      when = playbackStart(this.context)
      // An encoding switch needs a new EQ bank but follows the same song clock.
      offset = musicOffset(excerpt, buffer.sampleRate, when, follow ? old : offsetSeconds)
    }
    // A third overlapping splice has to finish with the first two, or the
    // sum of the three gains would dip below unity during rapid edits.
    const end = old?.kind === 'music' && signal === old.signal && old.fadeEnd > when ? old.fadeEnd : when + FADE
    const voice = this.fadeIn(source, gate, when, signal.input, end)
    source.start(when, offset)
    if (old) this.fadeOut(old, when, signal, end)
    this.current = {
      ...voice, kind: 'music', signal, from, offset, duration: excerpt.loop.duration,
      // Check for digital silence without copying a playing AudioBuffer
      // back to JS or treating a deliberately quiet recording as a mute.
      audibleAt(time) {
        const { first, last } = excerpt, rate = buffer.sampleRate
        const frame = first + Math.round((offset + time - when) * rate) % (last - first)
        const count = Math.min(last - first, Math.round(Math.min(time - when, 0.01) * rate))
        for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
          const samples = buffer.getChannelData(channel)
          let i = frame
          for (let n = 0; n < count; n++) {
            if (i === first) i = last
            if (samples[--i]) return true
          }
        }
        return false
      },
    }
    if (continuing && signal === old.signal) this.tune(curve, right, alternate)
  }

  playLive(stream: MediaStream, curve: Curve, right: Curve | undefined, comparison: Comparison,
    alternate?: Setting, onState?: (state: LiveState) => void): void {
    if (this.current?.kind === 'live' && this.current.stream === stream) {
      this.current.onState = onState
      if (this.current.comparison !== comparison) {
        this.current.comparison = comparison
        const bank = this.current.signal.bank
        bank.rematch(matchLoop(this.current.meter.power, comparison, bank), curve, right)
      }
      this.tune(curve, right, alternate)
      return
    }
    this.stop()
    const ctx = this.context
    const tap = this.liveTap?.stream === stream ? this.liveTap : undefined
    const source = tap?.source ?? ctx.createMediaStreamSource(stream)
    const gate = ctx.createGain()
    gate.gain.value = 0
    const splitter = ctx.createChannelSplitter(2)
    const left = ctx.createAnalyser(), rightAnalyser = ctx.createAnalyser()
    // A mute is not a new song. Reuse this tab's spectrum and level anchor.
    const meter = tap?.meter ?? new LiveSpectrum(ctx.sampleRate)
    left.fftSize = rightAnalyser.fftSize = meter.size
    source.connect(splitter)
    splitter.connect(left, 0)
    splitter.connect(rightAnalyser, 1)
    const eq = tap?.eq ?? new MusicFilter(meter.base)
    const input = ctx.createGain()
    const monitor = new Monitor(ctx, this.output, this.solo)
    const bank = new EQBank(input, monitor.input, eq, matchLoop(meter.power, comparison, tap?.paused), this.volume, 1, curve, right, alternate)
    if (tap) tap.paused = undefined
    const signal: Signal = { input, eq, bank, monitor, fadeEnd: 0 }
    source.connect(gate).connect(input)

    const bufL = new Float32Array(left.fftSize)
    const bufR = new Float32Array(rightAnalyser.fftSize)
    let silentMs = 0, dirty = false
    let sampledAt = ctx.currentTime, rematchAt = sampledAt + 0.6
    const voice: Live = {
      kind: 'live', stream, source, gate, splitter, left, right: rightAnalyser,
      meter, signal, comparison, onState, timer: 0,
      // The meter updates more slowly than a drag. Check the actual audio
      // under this fade, not a previous song or a later return from silence.
      audibleAt(time) {
        const last = bufL.length - Math.round((ctx.currentTime - time) * ctx.sampleRate)
        const first = Math.max(0, last - Math.round(0.01 * ctx.sampleRate))
        if (last <= first) return false
        left.getFloatTimeDomainData(bufL)
        rightAnalyser.getFloatTimeDomainData(bufR)
        let power = 0
        for (let i = first; i < last; i++) power += bufL[i] ** 2 + bufR[i] ** 2
        return power >= 2 * (last - first) * LIVE_SILENCE_RMS ** 2
      },
    }
    // Chromium can deliver a block of silence before joining a stream
    // mid-wave. Start the ramp when PCM arrives, not while the capture
    // pipeline is still warming up. Don't gate a deliberately quiet tab
    // indefinitely or soften the next song's attack.
    const warmUntil = ctx.currentTime + 0.15
    const hasSignal = (v: number) => v !== 0
    function openGate() {
      left.getFloatTimeDomainData(bufL)
      rightAnalyser.getFloatTimeDomainData(bufR)
      const now = ctx.currentTime
      if (now < warmUntil && !bufL.some(hasSignal) && !bufR.some(hasSignal)) {
        voice.opening = window.setTimeout(openGate, 8)
        return
      }
      // The first capture packet can be followed by an empty 10 ms
      // packet while the browser aligns the stream to the device clock.
      const when = now + 0.02
      voice.fadeEnd = when + FADE
      gate.gain.setValueAtTime(0, when).linearRampToValueAtTime(1, voice.fadeEnd)
      signal.listener?.check()
    }
    openGate()
    voice.timer = window.setInterval(() => {
      if (this.current !== voice) return
      const now = ctx.currentTime, dt = now - sampledAt
      if (dt <= 0) return
      sampledAt = now
      left.getFloatTimeDomainData(bufL)
      rightAnalyser.getFloatTimeDomainData(bufR)
      const { rms, updated } = meter.push(bufL, bufR, dt)
      const active = rms >= LIVE_SILENCE_RMS
      silentMs = active ? 0 : silentMs + meter.intervalMs
      voice.onState?.({ active, level: Math.min(1, rms * 4), silentMs })
      if (updated) dirty = true
      if (now >= rematchAt && dirty && usesMusicMatch(voice.comparison.mode)) {
        dirty = false
        rematchAt = now + 0.6
        signal.bank.rematch(matchLoop(meter.power, voice.comparison, signal.bank))
      }
    }, meter.intervalMs)
    this.current = voice
  }

  tune(curve: Curve, right?: Curve, alternate?: Setting, blind = false): void {
    if (this.current?.kind !== 'music' && this.current?.kind !== 'live') return
    const music = this.current.signal
    music.listener?.cancel()
    if (music.bank.select(curve, right, alternate, blind)) {
      music.wanted = music.building = music.ready = undefined
      return
    }
    // Keep intermediate renders during a drag, not after changing the
    // comparison, trim or pair. Otherwise a slow worker can either starve
    // the slider or briefly play an unrelated EQ.
    const { match, limit } = music.bank, { comparison } = match
    const compatible = (pending: Tuning) => {
      const old = pending.match.comparison
      if (alternate || pending.alternate || old.mode !== comparison.mode || old.manualDb !== comparison.manualDb) return false
      if (old.adjustment || comparison.adjustment) return old.adjustment === comparison.adjustment
      return old.a === comparison.a && old.b === comparison.b && old.center === comparison.center && old.corners === comparison.corners
    }
    if (music.building && !compatible(music.building)) music.building = undefined
    if (music.ready && !compatible(music.ready)) music.ready = undefined
    music.wanted = { curve, right, alternate, match, limit,
      draft: this.volume ? this.onDraft : undefined, playback: this.playback }
    this.build(music)
  }

  /** Told about every filter that has fully faded in at the output, including those a drag passes through. */
  onDraft?: (curve: Curve) => void

  // Subscribe to this request only. Wait for worker delivery and the live
  // gate without polling, then check the device clock, not a wall timer.
  whenTuned(callback: () => void): () => void {
    const voice = this.current
    if (!this.volume || (voice?.kind !== 'music' && voice?.kind !== 'live')) return () => {}
    const music = voice.signal
    music.listener?.cancel()
    let timer: number | undefined
    const cancel = () => {
      if (music.listener?.cancel !== cancel) return
      music.listener = undefined
      window.clearTimeout(timer)
    }
    const check = () => {
      if (music.wanted || music.building || music.ready || voice.fadeEnd === undefined) return
      let end = Math.max(this.context.currentTime, voice.fadeEnd, music.fadeEnd, music.bank.fadeEnd)
      // Sample at the render head before long device latency can age the
      // samples out of the analyser. Only a held setting can wait for sound.
      let confirmed = false
      const notify = () => {
        if (music.listener?.cancel !== cancel) return
        if (this.context.state !== 'running') return cancel()
        if (music.bank.fadeEnd > end) {
          end = music.bank.fadeEnd
          confirmed = false
        }
        if (!confirmed && (voice.kind === 'music' || this.context.currentTime >= end)) {
          confirmed = voice.audibleAt(end)
          if (!confirmed) end = this.context.currentTime + 0.05
        }
        const remaining = end - (confirmed ? this.outputTime() : this.context.currentTime)
        if (!confirmed || remaining > 0) {
          timer = window.setTimeout(notify, Math.max(4, Math.ceil(remaining * 1000)))
          return
        }
        cancel()
        callback()
      }
      const now = voice.kind === 'live' ? this.context.currentTime : this.outputTime()
      timer = window.setTimeout(notify, Math.max(0, Math.ceil((end - now) * 1000)))
    }
    music.listener = { check, cancel }
    check()
    return cancel
  }

  private isPlaying(music: Signal) {
    return (this.current?.kind === 'music' || this.current?.kind === 'live') && this.current.signal === music
  }

  // Prepare the next filter while the last one still fades in, so the sound
  // stays as close to the slider as the fades allow.
  private build(music: Signal) {
    const tuning = music.wanted
    if (!tuning) return
    const primary = needsImpulse(music.eq, tuning)
    const other = tuning.alternate && needsImpulse(music.eq, tuning.alternate) ? tuning.alternate : undefined
    if (!primary && !other) {
      music.wanted = music.building = undefined
      music.ready = tuning
      this.swap(music)
      return
    }
    // Invalidating an obsolete result doesn't free the physical worker.
    if (music.rendering) return
    music.wanted = undefined
    music.building = tuning
    music.rendering = true
    const settings: Setting[] = primary ? [tuning] : []
    if (other) settings.push(other)
    void this.impulses.request(music.eq, settings).then(result => {
      if (!this.isPlaying(music)) return
      music.rendering = false
      if (music.building !== tuning) return this.build(music)
      music.building = undefined
      // A stalled worker can leave a much newer request queued. Synthesize
      // only that one on the main thread.
      if (result || !music.wanted) {
        if (primary) tuning.primary = result?.[0]
        if (other) tuning.secondary = result?.[primary ? 1 : 0]
        music.ready = tuning
        this.swap(music)
      }
      this.build(music)
    })
  }

  // Bound rapid edits to two banks.
  private swap(music: Signal) {
    if (!music.ready || music.outgoing) return
    const tuning = music.ready, old = music.bank
    music.ready = undefined
    // Each Off/Manual filter draft establishes its own headroom, unlike
    // Balance positions which share a reference and live spectrum.
    const reference = tuning.match.comparison.adjustment ? tuning : old
    const next = new EQBank(music.input, music.monitor.input, music.eq, reference.match, this.volume, 0,
      tuning.curve, tuning.right, tuning.alternate, tuning, reference.limit)
    music.bank = next
    music.outgoing = old
    const start = this.context.currentTime + 0.01, end = start + EQ_FADE
    old.mix.gain.setValueAtTime(1, start).linearRampToValueAtTime(0, end)
    next.mix.gain.setValueAtTime(0, start).linearRampToValueAtTime(1, end)
    music.fadeEnd = end
    music.listener?.check()
    const finish = () => {
      if (!this.isPlaying(music)) return
      const remaining = end - this.context.currentTime
      if (remaining > 0) { setTimeout(finish, Math.ceil(remaining * 1000)); return }
      old.close()
      music.outgoing = undefined
      // A seek can reuse the signal, and a mute can end before a pending
      // fade reaches the device. Neither may revive the old audition.
      const { draft, playback } = tuning, voice = this.current
      if (draft && draft === this.onDraft && playback === this.playback &&
          (voice?.kind === 'music' || voice?.kind === 'live') && voice.fadeEnd !== undefined && end >= voice.fadeEnd &&
          voice.audibleAt(end)) {
        const report = () => {
          if (draft !== this.onDraft || playback !== this.playback || this.context.state !== 'running') return
          const late = end - this.outputTime()
          if (late > 0) setTimeout(report, Math.max(4, Math.ceil(late * 1000)))
          else draft(tuning.curve)
        }
        report()
      }
      this.swap(music)
    }
    setTimeout(finish, 32)
  }
}
