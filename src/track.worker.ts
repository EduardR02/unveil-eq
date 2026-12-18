import { analyze, type Analysis } from './excerpts'
import { buildPassages, type PassageIndex } from './passage'
import { measureSpectrum, type Spectrum } from './playback-dsp'

export type Samples = { sampleRate: number; channels: Float32Array<ArrayBuffer>[] }
export type Prepared = Samples & { analysis: Analysis; power: Spectrum; passages: PassageIndex }

self.onmessage = ({ data: { sampleRate, channels } }: MessageEvent<Samples>) => {
  const power = measureSpectrum(sampleRate, sampleRate, channels[0], channels[1])
  const passages = buildPassages(sampleRate, channels[0], channels[1])
  const analysis = analyze(sampleRate, channels)
  const transfer = [power.leftPower.buffer, passages.sums.buffer, passages.levels.buffer, passages.energy.buffer]
  if (power.rightPower !== power.leftPower) transfer.push(power.rightPower.buffer)
  transfer.push(analysis.wave.peaks.buffer, analysis.wave.rms.buffer)
  for (const channel of channels) transfer.push(channel.buffer)
  if (analysis.coverage) transfer.push(analysis.coverage.powers.buffer, analysis.coverage.grid.buffer)
  self.postMessage({ sampleRate, channels, analysis, power, passages } satisfies Prepared, { transfer })
}
