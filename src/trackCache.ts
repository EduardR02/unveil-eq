import { clipSelector, type WaveLevels } from './excerpts'
import { reviewSelector, type ReviewSelector } from './passage'
import type { Recording } from './audio'
import type { Prepared } from './track.worker'

export type Track = {
  buffer: Recording & { duration: number }; wave: WaveLevels
  best: (direction: ArrayLike<number>) => number; review: ReviewSelector
  bytes: number
}

export function preparedTrack({ sampleRate, channels, analysis, power, passages }: Prepared): Track {
  const { wave, coverage } = analysis, { length } = channels[0]
  const buffer = { sampleRate, numberOfChannels: channels.length, length, duration: length / sampleRate,
    power, passages, getChannelData: (i: number) => channels[i] }
  // Count the backing stores, including views into a larger capture and shared mono power.
  let bytes = wave.peaks.byteLength + wave.rms.byteLength + passages.sums.byteLength + passages.levels.byteLength
    + passages.energy.byteLength + power.leftPower.byteLength
  for (const channel of channels) bytes += channel.buffer.byteLength
  if (power.rightPower !== power.leftPower) bytes += power.rightPower.byteLength
  if (coverage) bytes += coverage.powers.byteLength + coverage.grid.byteLength
  return { buffer, wave, bytes, best: clipSelector(analysis), review: reviewSelector(passages) }
}

// Only inactive tracks count against the budget. A typical 3-minute stereo file or
// several short previews fit; an oversized file can't evict the entire playlist.
export class TrackCache {
  private readonly idle = new Map<File, Track>()
  private bytes = 0

  constructor(private readonly limit = 80 * 1024 * 1024) {}

  take(file: File) {
    const track = this.idle.get(file)
    if (track) {
      this.idle.delete(file)
      this.bytes -= track.bytes
    }
    return track
  }

  keep(file: File, track: Track) {
    if (track.bytes > this.limit) return
    this.take(file)
    while (this.bytes + track.bytes > this.limit) this.take(this.idle.keys().next().value!)
    this.idle.set(file, track)
    this.bytes += track.bytes
  }
}
