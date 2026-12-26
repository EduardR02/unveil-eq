import { analyze, type Analysis } from './excerpts'
import { joinChannel } from './liveRing'
import { buildPassages, type PassageIndex } from './passage'
import { measureSpectrum, type Spectrum } from './playback-dsp'

type Channels = Float32Array<ArrayBuffer>[]
export type Samples = { sampleRate: number; channels: Channels; tail?: Channels }
export type Prepared = { sampleRate: number; channels: Channels; analysis: Analysis; power: Spectrum; passages: PassageIndex }

self.onmessage = ({ data: { sampleRate, channels, tail } }: MessageEvent<Samples>) => {
  if (tail) {
    for (let i = 0; i < channels.length; i++) channels[i] = joinChannel(channels[i], tail[i])
  }
  const analysis = analyze(sampleRate, channels)
  const power = measureSpectrum(sampleRate, sampleRate, channels[0], channels[1], analysis.wave.rawPeak)
  const passages = buildPassages(sampleRate, channels[0], channels[1])
  const transfer = [power.leftPower.buffer, passages.sums.buffer, passages.levels.buffer, passages.energy.buffer]
  if (power.rightPower !== power.leftPower) transfer.push(power.rightPower.buffer)
  transfer.push(analysis.wave.peaks.buffer, analysis.wave.rms.buffer)
  for (const channel of channels) transfer.push(channel.buffer)
  if (analysis.coverage) transfer.push(analysis.coverage.powers.buffer, analysis.coverage.grid.buffer)
  self.postMessage({ sampleRate, channels, analysis, power, passages } satisfies Prepared, { transfer })
}
