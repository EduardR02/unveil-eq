import { memo, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react'
import type { Recording } from './audio'
import { clipSelector, passageSeconds, type WaveLevels } from './excerpts'
import type { Prepared, Samples } from './track.worker'
import { adjust, ClipDrag, type Loop } from './clip'
import { clamp, type Curve } from './grid'
import { canCaptureTab, captureTabAudio, type LiveState } from './liveMatch'
import { LIVE_CLIP_SECONDS, MIN_LIVE_CLIP_SECONDS, trimLiveClip, type LiveRecorder } from './liveRing'
import type { MusicProfile } from './musicProfile'
import type { Comparison } from './loudness'
import type { ChoiceRange } from './inference'
import { clock, player, type Session } from './session'
import { tracks } from './tracks'
import { isTrackKey } from './listening'
import { countMusic } from './traffic'
import { SongArea, SongChoice, SongPicker } from './SongChoice'
import { Icon } from './ui'
import './deck.css'

type Source = typeof tracks[number] | File
type Format = 'ogg' | 'flac'
type LiveSource = { stream: MediaStream; label: string }
type FrozenClip = { track: Track; label: string }
type Track = {
  buffer: Recording & { duration: number }; wave: WaveLevels; best: (direction: ArrayLike<number>) => number
  format: Format | null; anchor?: { focus: ArrayLike<number>; start: number }
}
const formatKey = 'eq.musicFormat'
const idleLive: LiveState = { active: false, level: 0, silentMs: 0 }
const vorbis = !!document.createElement('audio').canPlayType('audio/ogg; codecs="vorbis"')
function preferredFormat(): Format {
  if (!vorbis) return 'flac'
  try { return localStorage.getItem(formatKey) === 'flac' ? 'flac' : 'ogg' } catch { return 'ogg' }
}
function releaseStream(stream?: MediaStream | null) {
  if (!stream) return
  for (const track of stream.getTracks()) {
    track.onended = null
    track.stop()
  }
}
const contain = (loop: Loop, position: number) => position >= loop.start && position < loop.end ? position : loop.start
const time = (seconds: string) => `${clock(Number(seconds))}${seconds.slice(seconds.indexOf('.'))}`

const title = (source: Source) => source instanceof File ? source.name : source.title

async function preparePcm(sampleRate: number, channels: Float32Array<ArrayBuffer>[], format: Format | null, signal: AbortSignal): Promise<Track> {
  signal.throwIfAborted()
  const numberOfChannels = channels.length
  const length = channels[0].length
  const duration = length / sampleRate
  const worker = new Worker('./track.worker.js', { type: 'module' })
  try {
    const { channels: out, analysis, power, passages } = await new Promise<Prepared>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      worker.onerror = worker.onmessageerror = reject
      worker.onmessage = ({ data }: MessageEvent<Prepared>) => resolve(data)
      worker.postMessage({ sampleRate, channels } satisfies Samples, channels.map(c => c.buffer))
    })
    const buffer = { sampleRate, numberOfChannels, length, duration, power, passages, getChannelData: (i: number) => out[i] }
    return { buffer, wave: analysis.wave, best: clipSelector(analysis), format }
  } finally { worker.terminate() }
}

async function prepare(source: Source, format: Format, fallback: boolean, signal: AbortSignal): Promise<Track> {
  async function decode() {
    const audio = source instanceof File ? source : await fetch(`${source.file}.${format}`, { signal })
    if (audio instanceof Response && !audio.ok) throw new Error(`Audio request failed: ${audio.status}`)
    const data = await audio.arrayBuffer()
    signal.throwIfAborted()
    return player.decodeAudioData(data)
  }
  let decoded: AudioBuffer
  try { decoded = await decode() }
  catch (error) {
    // HTML media support doesn't guarantee that Web Audio can decode the file.
    if (!fallback || signal.aborted || source instanceof File) throw error
    format = format === 'ogg' ? 'flac' : 'ogg'
    decoded = await decode()
  }
  signal.throwIfAborted()
  // Move ownership both ways. The decoder's AudioBuffer becomes detached;
  // keep the returned PCM directly and only allocate a Web Audio clip at play.
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i))
  return preparePcm(decoded.sampleRate, channels, source instanceof File ? null : format, signal)
}

const Waveform = memo(function Waveform({ track, loop, head, elapsed, select, seek }: {
  track: Track; loop: Loop; head: RefObject<HTMLDivElement | null>; elapsed: RefObject<HTMLSpanElement | null>
  select: (range: Loop) => void; seek: (at: number) => void
}) {
  const { duration } = track.buffer
  const wave = useRef<HTMLDivElement>(null), drag = useRef<ClipDrag | null>(null)
  const [preview, setPreview] = useState<Loop | null>(null)
  const { start, end } = preview ?? loop
  // Subsecond recordings always loop in full. Keep even a single frame
  // distinguishable from zero, and round before splitting minutes/seconds.
  const precision = duration < 0.1 ? Math.max(3, Math.ceil(-Math.log10(duration))) : 1
  const from = start.toFixed(precision), to = end.toFixed(precision)
  const percent = (s: number) => `${100 * s / duration}%`
  const id = useId()
  const { peaks, rms } = track.wave
  const width = peaks.length * 2
  const envelope = useMemo(() => {
    // Scale both layers to this recording, not its playback gain. A mild
    // power curve keeps quieter passages visible without lifting silence.
    const max = peaks.reduce((level, v) => Math.max(level, v), 0) || 1
    function area(levels: Float32Array) {
      let d = 'M0 0'
      for (let i = 0; i < levels.length; i++) {
        d += ` ${2 * i + 1} ${Math.round(100 * (levels[i] / max) ** 0.75)}`
      }
      return `${d} ${width} 0Z`
    }
    return <g id={id}>
      <g id={`${id}-half`}>
        <path d={area(peaks)} fillOpacity=".58" />
        <path d={area(rms)} />
      </g>
      <use href={`#${id}-half`} transform="scale(1 -1)" />
    </g>
  }, [id, peaks, rms, width])

  const cancel = useCallback(() => {
    const current = drag.current
    if (!current) return
    drag.current = null
    if (wave.current) {
      delete wave.current.dataset.dragging
      if (wave.current.hasPointerCapture(current.id)) wave.current.releasePointerCapture(current.id)
    }
    setPreview(null)
  }, [])

  useLayoutEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && drag.current) { e.preventDefault(); cancel() }
    }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', cancel)
      cancel()
    }
  }, [cancel, loop.start, loop.end, track])

  function abort(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id === e.pointerId) cancel()
  }

  function grip(handle: 'start' | 'end') {
    const at = handle === 'start' ? start : end
    return <span className={`mu-grip mu-${handle}`} role="slider" tabIndex={0} data-edge={handle}
      aria-label={`Loop ${handle}`} aria-valuenow={at} aria-valuetext={`${handle === 'start' ? from : to} seconds`}
      aria-valuemin={handle === 'start' ? 0 : start + Math.min(duration, 1)} aria-valuemax={handle === 'start' ? end - Math.min(duration, 1) : duration}
      onKeyDown={e => {
        const step = e.shiftKey ? 0.1 : 1
        const delta = ({ ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step, Home: -duration, End: duration } as Record<string, number>)[e.key]
        if (delta !== undefined) {
          e.preventDefault()
          if (!drag.current) select(adjust(loop, handle, delta, duration))
        }
      }} />
  }
  return <>
    <div className="mu-wave" ref={wave} tabIndex={-1} onPointerDown={e => {
      if (e.button !== 0 || !e.isPrimary || drag.current) return
      e.preventDefault()
      e.currentTarget.focus({ preventScroll: true })
      const edge = (e.target as HTMLElement).dataset.edge
      const handle = edge === 'start' || edge === 'end' ? edge : 'move'
      drag.current = new ClipDrag(e.pointerId, e.clientX, handle, loop, duration, e.currentTarget.getBoundingClientRect())
      e.currentTarget.setPointerCapture(e.pointerId)
      e.currentTarget.dataset.dragging = handle
    }} onPointerMove={e => {
      const current = drag.current
      if (current?.id === e.pointerId) setPreview(current.preview(e.clientX))
    }} onPointerUp={e => {
      const current = drag.current
      if (current?.id !== e.pointerId) return
      const result = current.release(e.clientX)
      cancel()
      if (typeof result === 'number') seek(result)
      else if (result) select(result)
    }} onPointerCancel={abort} onLostPointerCapture={e => { if (e.target === e.currentTarget) abort(e) }}>
      <svg viewBox={`0 -100 ${width} 200`} preserveAspectRatio="none" aria-hidden>
        <clipPath id={`${id}-loop`}>
          <rect x={start * width / duration} y={-100} width={(end - start) * width / duration} height={200} />
        </clipPath>
        {envelope}
        <use href={`#${id}`} clipPath={`url(#${id}-loop)`} fill="var(--step)" />
      </svg>
      <div className="mu-selection" style={{ left: percent(start), right: percent(duration - end) }}>{grip('start')}{grip('end')}</div>
      <div className="mu-head" ref={head} />
    </div>
    <div className="dk-times">
      <span><span ref={elapsed} /> / {duration < 1 ? time(to) : clock(duration)}</span>
      <span className="dk-range"><Icon name="loop" size={16} />{time(from)} – {time(to)}</span>
    </div>
  </>
})

export function useDeck(enabled: boolean, stage: Session['resume'], curve: Curve, focus: ArrayLike<number>, comparison: Comparison, right?: Curve,
  selection: ChoiceRange | null = null, alternate?: MusicProfile, firstBalance = false) {
  const [songs, setSongs] = useState<readonly Source[]>(tracks)
  const [musicView, setMusicView] = useState<'initial' | 'player' | 'guide'>('initial')
  const [live, setLive] = useState<LiveSource | null>(null)
  const [frozen, setFrozen] = useState<FrozenClip | null>(null)
  const [bufferedSec, setBufferedSec] = useState(0)
  const [freezing, setFreezing] = useState(false)
  const [liveState, setLiveState] = useState<LiveState>(idleLive)
  const [liveError, setLiveError] = useState('')
  const [liveNotice, setLiveNotice] = useState('')
  const liveRef = useRef<LiveSource | null>(null)
  liveRef.current = live
  const frozenRef = useRef<FrozenClip | null>(null)
  frozenRef.current = frozen
  const recorderRef = useRef<LiveRecorder | null>(null)
  const pauseStamp = useRef<number | null>(null)
  const wasFrozen = useRef(false)
  const freezeAbort = useRef<AbortController | null>(null)
  const capturing = useRef(false)
  const tabSupported = useMemo(() => canCaptureTab(), [])
  const liveMode = !!live && !frozen
  const guide = stage === 'Balance' && musicView === 'guide'
  const choosing = guide || (firstBalance && musicView === 'initial')
  useLayoutEffect(() => {
    if (stage !== 'Balance' && musicView === 'guide') setMusicView('player')
  }, [stage, musicView])
  const active = enabled && !choosing
  const [index, setIndex] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [format, setFormat] = useState(preferredFormat)
  const [formatError, setFormatError] = useState('')
  const source = songs[index], next = (index + 1) % songs.length
  const options = useMemo(() => songs.map((song, i) =>
    <option key={i} value={i}>{title(song)}{song instanceof File ? '' : ` · ${song.artist}`}</option>
  ), [songs])
  const [track, setTrack] = useState<Track | null>(null), [error, setError] = useState('')
  const [manual, setManual] = useState<Loop | null>(null), [cursor, setCursor] = useState({ at: 0 })
  const [run, setRun] = useState<number | null>(null)
  const [solo, setSolo] = useState(false)
  const playId = useRef(0), intent = useRef<'play' | 'preview' | null>(null)
  const seek = useCallback((at: number) => setCursor({ at }), [])
  const suggested = useMemo(() => {
    if (!track) return null
    const start = track.anchor?.focus === focus ? track.anchor.start : track.best(focus)
    return { start, end: Math.min(start + passageSeconds, track.buffer.duration) }
  }, [track, focus])
  const loop = manual ?? suggested
  const activeTrack = frozen?.track ?? track
  const activeLoop = useMemo(() => {
    if (frozen) return manual ?? { start: 0, end: frozen.track.buffer.duration }
    return loop
  }, [frozen, manual, loop])
  const last = useRef<{ loop: Loop; cursor: typeof cursor; comparison: Comparison; track: Track } | null>(null)
  const lastLive = useRef<{ stream: MediaStream; comparison: Comparison } | null>(null)
  const requested = active && run !== null
  const ready = active && (liveMode ? true : !!activeTrack)
  const playing = requested && ready
  const audible = playing && (!liveMode || liveState.active)
  const heardTrack = useMemo(() => {
    if (!audible) return null
    if (live || frozen) return 'tab'
    if (source instanceof File) return source
    const key = source.file.slice(2)
    return isTrackKey(key) ? key : null
  }, [audible, live, frozen, source])
  useEffect(() => {
    if (heardTrack !== null) countMusic(heardTrack instanceof File ? 'play:file' : `play:${heardTrack}`)
  }, [heardTrack])
  const monitoring = ready && !!selection && solo

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      freezeAbort.current?.abort()
      player.detachLiveBuffer()
      recorderRef.current = null
      releaseStream(liveRef.current?.stream)
    }
  }, [])

  useEffect(() => {
    const recorder = recorderRef.current
    if (!live || !recorder) return
    if (frozen) {
      wasFrozen.current = true
      pauseStamp.current = null
      recorder.setRecording(false)
      return
    }
    if (!playing) {
      if (pauseStamp.current === null) pauseStamp.current = performance.now()
      recorder.setRecording(false)
      return
    }
    const reset = wasFrozen.current || (pauseStamp.current !== null && performance.now() - pauseStamp.current > 500)
    wasFrozen.current = false
    pauseStamp.current = null
    recorder.setRecording(true, reset)
  }, [live, frozen, playing])

  function skip(seconds: number) {
    if (liveMode || !activeTrack || !activeLoop) return
    const { start, end } = activeLoop, span = end - start
    const { duration, length, sampleRate } = activeTrack.buffer
    const position = playing ? player.position : cursor.at
    setCursor(current => {
      // Repeated keys queued before the next render build on the pending seek.
      const from = contain(activeLoop, current === cursor ? position : current.at)
      // The exact end rounds to frame zero when playback resumes.
      const at = start === 0 && end === duration
        ? clamp(from + seconds, 0, (length - 1) / sampleRate)
        : start + ((from - start + seconds) % span + span) % span
      return at === from ? current : { at }
    })
  }
  const stop = useCallback(() => {
    ++playId.current
    intent.current = null
    if (player.playingLive) player.stop()
    else if (player.playingMusic) { setCursor({ at: player.position }); player.stop() }
    last.current = null
    lastLive.current = null
    setLiveState(idleLive)
    setRun(null)
  }, [])
  useLayoutEffect(() => {
    if (!active) return
    // Keep live capture alive when the listener switches to their music tab.
    function hide() { if (document.hidden && (!liveRef.current || frozenRef.current)) stop() }
    window.addEventListener('pagehide', stop)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', hide)
      stop()
      if (stage === 'Fine tune') { player.setSolo(null); setSolo(false) }
    }
  }, [active, stage, stop])

  async function startTabCapture() {
    if (capturing.current) return
    capturing.current = true
    setLiveError('')
    setLiveNotice('')
    // Unlock audio within the click gesture before the browser picker opens.
    void player.unlock().catch(() => {})
    try {
      const captured = await captureTabAudio()
      if (!mounted.current) { releaseStream(captured.stream); return }
      countMusic('connect:tab')
      const onEnded = () => {
        if (liveRef.current?.stream !== captured.stream) return
        player.detachLiveBuffer()
        recorderRef.current = null
        setBufferedSec(0)
        releaseStream(captured.stream)
        setLive(null)
        setLiveState(idleLive)
        if (!frozenRef.current) {
          stop()
          setLiveError('')
          setLiveNotice('Tab sharing ended. Capture another tab or pick a track below.')
        }
      }
      for (const mediaTrack of captured.stream.getAudioTracks()) mediaTrack.onended = onEnded
      freezeAbort.current?.abort()
      player.detachLiveBuffer()
      recorderRef.current = null
      releaseStream(liveRef.current?.stream)
      if (player.playingMusic || player.playingLive) player.stop()
      last.current = null
      lastLive.current = null
      wasFrozen.current = false
      pauseStamp.current = null
      setFrozen(null)
      setManual(null)
      setCursor({ at: 0 })
      setBufferedSec(0)
      setError('')
      setLiveState(idleLive)
      try {
        await player.unlock()
      } catch {
        if (!mounted.current) { releaseStream(captured.stream); return }
        recorderRef.current = player.attachLiveBuffer(captured.stream, setBufferedSec)
        setLive(captured)
        setMusicView('player')
        setLiveError('Tab connected, but audio couldn’t start. Check your output device and press Play.')
        return
      }
      if (!mounted.current) { releaseStream(captured.stream); return }
      recorderRef.current = player.attachLiveBuffer(captured.stream, setBufferedSec)
      const id = ++playId.current
      intent.current = 'play'
      setLive(captured)
      setMusicView('player')
      setRun(id)
    } catch (err) {
      const name = err instanceof DOMException || err instanceof Error ? err.name : ''
      const message = err instanceof Error ? err.message : ''
      if (name === 'AbortError' || name === 'NotAllowedError') {
        setLiveError(liveRef.current
          ? 'Kept your current tab — tab switch was cancelled.'
          : 'Tab capture was cancelled. Pick a music tab and click Share to listen live.')
      } else if (/audio/i.test(message)) {
        setLiveError(message)
      } else {
        setLiveError(message || 'Couldn’t capture tab audio. Keep “Share tab audio” checked and try again.')
      }
    } finally {
      capturing.current = false
    }
  }

  async function freezeClip() {
    const currentLive = liveRef.current, recorder = recorderRef.current
    if (!currentLive || !recorder || freezing || bufferedSec < MIN_LIVE_CLIP_SECONDS) return
    setFreezing(true)
    setLiveError('')
    setLiveNotice('')
    recorder.setRecording(false)
    const ac = new AbortController()
    freezeAbort.current?.abort()
    freezeAbort.current = ac
    try {
      const snap = await recorder.snapshot()
      if (!mounted.current || ac.signal.aborted || liveRef.current?.stream !== currentLive.stream) return
      const trimmed = snap ? trimLiveClip(snap.left, snap.right, snap.sampleRate) : null
      if (!trimmed) {
        setLiveError('Not enough audio yet — let the track play for a couple seconds.')
        if (playing) recorder.setRecording(true)
        return
      }
      const prepared = await preparePcm(trimmed.sampleRate, [trimmed.left, trimmed.right], null, ac.signal)
      if (!mounted.current || ac.signal.aborted) return
      try { await player.unlock() } catch { /* handled on play if output blocked */ }
      if (!mounted.current || ac.signal.aborted) return
      last.current = null
      lastLive.current = null
      const id = ++playId.current
      intent.current = 'play'
      setFrozen({ track: prepared, label: currentLive.label })
      setManual({ start: 0, end: prepared.buffer.duration })
      setCursor({ at: 0 })
      setRun(id)
    } catch {
      if (mounted.current && !ac.signal.aborted) {
        setLiveError('Couldn’t capture that clip. Keep playing and try again.')
        if (playing && recorderRef.current === recorder) recorder.setRecording(true)
      }
    } finally {
      if (mounted.current) setFreezing(false)
    }
  }

  async function unfreezeClip() {
    if (!liveRef.current) {
      void startTabCapture()
      return
    }
    freezeAbort.current?.abort()
    last.current = null
    lastLive.current = null
    wasFrozen.current = true
    pauseStamp.current = null
    setLiveError('')
    setLiveNotice('')
    setBufferedSec(0)
    setFrozen(null)
    setManual(null)
    setCursor({ at: 0 })
    const id = ++playId.current
    intent.current = 'play'
    try {
      await player.unlock()
      if (mounted.current && id === playId.current) setRun(id)
    } catch {
      if (mounted.current && id === playId.current) {
        intent.current = null
        setLiveError('Couldn’t resume live audio. Check your output device and press Play.')
      }
    }
  }

  function clearTabState() {
    freezeAbort.current?.abort()
    player.detachLiveBuffer()
    recorderRef.current = null
    releaseStream(liveRef.current?.stream)
    wasFrozen.current = false
    pauseStamp.current = null
    setLive(null)
    setFrozen(null)
    setBufferedSec(0)
    setManual(null)
    setCursor({ at: 0 })
    setLiveState(idleLive)
    setLiveError('')
    setLiveNotice('')
  }

  function useFiles() {
    stop()
    clearTabState()
  }

  function choose(next: number) {
    // Keep the play request across song changes, including rapid skips.
    // Pause, changing stages or hiding the page cancels it even while loading.
    if (intent.current === 'preview') stop()
    else if (player.playingMusic) player.stop()
    last.current = null
    setIndex(next); setTrack(null); setManual(null); setCursor({ at: 0 }); setError(''); setFormatError(''); setLiveError(''); setLiveNotice('')
  }

  function addSongs(added: File[]) {
    countMusic('add:files')
    if (liveRef.current || frozenRef.current) {
      stop()
      clearTabState()
    }
    setSongs([...songs, ...added])
    choose(songs.length)
    setMusicView('player')
  }

  // Warm only the first compressed excerpt. Other tracks, especially FLAC,
  // should cost nothing until the listener selects them.
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
  const warmFirst = !saveData && format === 'ogg' && (!stage || stage === 'Sweep') && source === tracks[0]
  const switching = !!track?.format && track.format !== format
  const load = !live && !frozen && !error && (active || warmFirst) && (!track || switching)

  function changeFormat(next: Format) {
    setError(''); setFormatError(''); setFormat(next)
    try { localStorage.setItem(formatKey, next) } catch { /* Still applies to this session. */ }
  }

  const loaded = useEffectEvent((next: Track | null) => {
    const actual = next?.format ?? track?.format
    if (actual && actual !== format) {
      setFormat(actual)
      setFormatError(`Couldn’t load ${format === 'ogg' ? 'Vorbis' : 'FLAC'}. Using ${actual === 'ogg' ? 'Vorbis' : 'FLAC'} instead.`)
    }
    if (next) {
      // Keep the selected passage when only the encoding changes.
      if (track && suggested) {
        next.anchor = { focus, start: suggested.start }
        if (manual && manual.end === track.buffer.duration) setManual({ ...manual, end: next.buffer.duration })
      }
      setTrack(next)
    } else if (!track) {
      stop()
      setError(source instanceof File
        ? `Couldn’t open ${source.name}. Try a shorter, unprotected WAV or MP3.`
        : `Couldn’t load ${title(source)}. You can also choose another track or add a song.`)
    }
  })
  useEffect(() => {
    if (!load) return
    const request = new AbortController()
    // Leave the old version playing while a replacement downloads.
    prepare(source, format, !switching && vorbis, request.signal).then(result => {
      if (!request.signal.aborted) loaded(result)
    }, () => {
      if (!request.signal.aborted) loaded(null)
    })
    return () => request.abort()
  }, [load, source, format, switching])

  async function start(preview = false) {
    if (!active || intent.current || (!liveMode && !activeTrack && error)) return
    intent.current = preview ? 'preview' : 'play'
    const id = ++playId.current
    try {
      await player.unlock()
      if (id === playId.current) { setError(''); setLiveError(''); setLiveNotice(''); setRun(id) }
    } catch {
      if (id === playId.current) {
        intent.current = null
        const msg = 'Couldn’t start audio. Check your output device and press Play again.'
        if (liveRef.current || frozenRef.current) setLiveError(msg); else setError(msg)
      }
    }
  }
  // Stop a borrowed preview while it is still filtered. Otherwise the full
  // mix leaks into the fade to silence. Ongoing playback returns to full mix.
  useLayoutEffect(() => {
    if (!monitoring && intent.current === 'preview') stop()
    if (active && stage === 'Fine tune') player.setSolo(monitoring ? selection : null)
    if (!selection || !ready) setSolo(false)
  }, [active, stage, monitoring, selection, ready, stop])

  const startPreview = useEffectEvent(() => { void start(true) })
  useLayoutEffect(() => {
    if (monitoring) startPreview()
  }, [monitoring])
  useLayoutEffect(() => {
    if (!active || run !== playId.current) return
    if (liveMode && live) {
      try {
        const previous = lastLive.current
        if (!player.playingLive || previous?.stream !== live.stream || previous.comparison !== comparison) {
          player.playLive(live.stream, curve, right, comparison, alternate, setLiveState)
          lastLive.current = { stream: live.stream, comparison }
        } else player.tune(curve, right, alternate)
      } catch {
        stop(); setLiveError('Live playback failed. Try re-capturing the tab.')
      }
      return
    }
    if (!activeTrack || !activeLoop) return
    try {
      const previous = last.current
      if (!player.playingMusic || player.playingLive || previous?.cursor !== cursor || previous.comparison !== comparison ||
          previous.track !== activeTrack || previous.loop.start !== activeLoop.start || previous.loop.end !== activeLoop.end) {
        const pos = previous?.cursor === cursor && player.playingMusic && !player.playingLive ? null : contain(activeLoop, cursor.at)
        player.play(activeTrack.buffer, activeLoop.start, activeLoop.end, pos, curve, right, comparison, alternate)
        last.current = { loop: activeLoop, cursor, comparison, track: activeTrack }
      } else player.tune(curve, right, alternate)
    } catch {
      stop(); (frozen ? setLiveError : setError)('Playback failed. Try another track or a shorter loop.')
    }
  }, [active, run, liveMode, live, frozen, activeTrack, activeLoop, comparison, cursor, curve, right, alternate, stop])

  // Paint after the playback effect has installed the new track, loop or
  // seek. A child layout effect would still read the previous audio clock.
  const head = useRef<HTMLDivElement>(null), elapsed = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (liveMode || !active || !activeTrack || !activeLoop) return
    const { duration } = activeTrack.buffer
    const position = contain(activeLoop, cursor.at)
    // A paused loop edit can displace the cursor. Keep that visible position
    // when the next edit widens the loop again.
    if (!requested && position !== cursor.at) setCursor({ at: position })
    let frame: number, second = -1
    function paint() {
      const at = playing ? player.position : position
      head.current!.style.left = `${100 * at / duration}%`
      if (second !== Math.floor(at)) {
        second = Math.floor(at)
        elapsed.current!.textContent = clock(at)
      }
      if (playing) frame = requestAnimationFrame(paint)
    }
    paint()
    return () => cancelAnimationFrame(frame)
  }, [liveMode, active, stage, activeTrack, activeLoop, cursor, playing, requested])
  const toggle = () => intent.current ? stop() : void start()
  const name = title(source)
  const extension = source instanceof File ? name.match(/\.[a-z0-9]{1,6}$/i)?.[0] ?? '' : ''
  const recording = source instanceof File ? null : source
  const infoLabel = frozen ? 'Captured loop controls and loudness matching'
    : liveMode ? 'Live tab audio, clip looping and loudness matching'
    : recording ? 'Loop controls, loudness matching, audio quality and track credits' : 'Loop controls, loudness matching and track info'
  const matching = <div><h3>Loudness matching</h3>
    <p>{comparison.mode === 'off' ? 'Matching is off, so a bass boost can make the whole song sound louder.'
      : liveMode ? 'We estimate loudness from the last few seconds of music. After changing songs, give it a few seconds or capture a loop to compare the same passage.'
      : 'We estimate loudness from the music in your loop and update it as you trim. For very short or sparse loops, we also use nearby music.'}</p>
    <p>Choose a mode in <strong>Listening options</strong>. All modes ignore fixed volume offsets in EQs and can lower both sounds together to avoid clipping. This only affects playback.</p>
  </div>
  const canFreeze = bufferedSec >= MIN_LIVE_CLIP_SECONDS && !freezing
  const freezeSeconds = Math.min(LIVE_CLIP_SECONDS, Math.floor(bufferedSec))
  const freezeLabel = freezing ? 'Capturing…'
    : bufferedSec >= LIVE_CLIP_SECONDS - 0.5 ? `Loop last ${LIVE_CLIP_SECONDS}s`
    : bufferedSec >= MIN_LIVE_CLIP_SECONDS ? `Loop last ${freezeSeconds}s` : 'Loop clip'
  const frozenTrimmed = !!frozen && !!activeLoop && (activeLoop.start > 0.05 || activeLoop.end < frozen.track.buffer.duration - 0.05)
  const back = guide ? () => setMusicView('player') : undefined
  const panel = choosing ? <SongChoice add={addSongs} back={back} skip={() => {
    countMusic('choose:builtIn')
    setLiveError(''); setLiveNotice(''); setMusicView('player')
  }}
    captureTab={() => void startTabCapture()} liveError={liveError} liveNotice={liveNotice} /> : frozen ? <SongArea add={addSongs} live>
    <div className="dk-head dk-head-live">
      <div className="dk-source">
        <button className="primary icon dk-play" disabled={!active} aria-label={requested ? 'Pause' : 'Play'} title="Play or pause (Space)" onClick={toggle}>
          <Icon size={22} name={requested ? 'pause' : 'play'} />
        </button>
        <div className="dk-live-meta">
          <div className="dk-live-title">
            <span className="dk-live-badge" data-state="loop">
              <Icon name="loop" size={13} />Loop
            </span>
            <span className="dk-live-sep" aria-hidden>·</span>
            <strong className="dk-live-label" title={frozen.label}>{frozen.label}</strong>
          </div>
          <div className="dk-live-sub">
            <span className="dk-live-status">
              {live ? 'Captured clip · tab connected' : 'Captured clip · shared tab closed'}
            </span>
          </div>
        </div>
      </div>
      <div className="dk-tools dk-live-tools" role="group" aria-label="Captured loop controls">
        {activeLoop && <button className="icon ghost" aria-label="Restart clip" title="Restart clip" onClick={() => seek(activeLoop.start)}>
          <Icon name="rewind" />
        </button>}
        {frozenTrimmed && <button className="ghost dk-live-btn" onClick={() => setManual({ start: 0, end: frozen.track.buffer.duration })}>
          Full clip
        </button>}
        <button className="ghost dk-live-btn dk-back-live" onClick={() => void unfreezeClip()}
          title={live ? 'Return to live streaming from your shared tab' : 'Capture live audio from a browser tab'}>
          {live ? <i className="dk-dot" aria-hidden /> : <Icon name="tab" size={16} />}
          <span>{live ? 'Back to live' : 'Capture tab'}</span>
        </button>
        <button className="ghost dk-live-btn" onClick={useFiles}>
          <Icon name="music" size={15} /><span>Use files</span>
        </button>
      </div>
      <button className="dk-info ghost icon" aria-expanded={expanded} aria-controls="track-info"
        aria-label={infoLabel} title={infoLabel} onClick={() => setExpanded(!expanded)}>
        <Icon name="info" size={20} />
      </button>
    </div>
    {liveError && <div className="row dk-error" role="alert"><span>{liveError}</span></div>}
    {active && activeLoop && <div className="dk-editor">
      <Waveform key={`${stage}-frozen`} track={frozen.track} loop={activeLoop} head={head} elapsed={elapsed} select={setManual} seek={seek} />
    </div>}
    <div id="track-info" className="dk-details is-live" hidden={!expanded}>
      <div><h3>Captured loop</h3>
        <p>This clip lives only in memory while you compare EQs and disappears when you return to live audio or leave the page. Drag either edge to isolate a shorter phrase, or tap inside to seek.</p>
        <p>Space plays or pauses. ← / → skip 5 seconds.</p>
      </div>
      {matching}
    </div>
  </SongArea> : live ? <SongArea add={addSongs} live>
    <div className="dk-head dk-head-live">
      <div className="dk-source">
        <button className={`icon dk-mute ${requested ? 'primary' : ''}`} disabled={!active}
          aria-label={requested ? 'Mute EQ output' : 'Unmute EQ output'}
          aria-pressed={!requested}
          title={requested ? 'Mute EQ output (Space) · tab stays playing' : 'Unmute EQ output (Space)'} onClick={toggle}>
          <Icon size={20} name={requested ? 'audio' : 'muted'} />
        </button>
        <div className="dk-live-meta">
          <div className="dk-live-title">
            <span className="dk-live-badge" data-state={!requested ? 'paused' : liveState.silentMs >= 2500 ? 'silent' : 'active'}>
              <i aria-hidden />{requested ? 'Live' : 'Muted'}
            </span>
            <span className="dk-live-sep" aria-hidden>·</span>
            <strong className="dk-live-label" title={live.label}>{live.label}</strong>
          </div>
          <div className="dk-live-sub">
            <span className="dk-live-meter" aria-hidden>
              <i style={{ transform: `scaleX(${playing ? clamp(liveState.level, 0, 1) : 0})` }} />
            </span>
            <span className="dk-live-status">
              {!requested ? 'Output muted · tab keeps playing' : liveState.active ? 'Streaming through EQ' : 'Waiting for tab audio…'}
            </span>
          </div>
        </div>
      </div>
      <div className="dk-tools dk-live-tools" role="group" aria-label="Live tab controls">
        <button className="ghost dk-live-btn dk-freeze" disabled={!canFreeze} onClick={() => void freezeClip()}
          title={canFreeze
            ? `Repeat the last ${freezeSeconds}s and trim the loop to compare the same passage`
            : 'Let the track play for a couple seconds to capture a loop'}>
          <Icon name="loop" size={15} /><span>{freezeLabel}</span>
        </button>
        <button className="ghost dk-live-btn" onClick={() => void startTabCapture()}>
          <Icon name="tab" size={16} /><span>Switch tab</span>
        </button>
        <button className="ghost dk-live-btn" onClick={useFiles}>
          <Icon name="music" size={15} /><span>Use files</span>
        </button>
      </div>
      <button className="dk-info ghost icon" aria-expanded={expanded} aria-controls="track-info"
        aria-label={infoLabel} title={infoLabel} onClick={() => setExpanded(!expanded)}>
        <Icon name="info" size={20} />
      </button>
    </div>
    {playing && liveState.silentMs >= 2500 && <p className="dk-live-cue" role="status">
      Waiting for audio from the shared tab — press Play in your music tab (if using Spotify Web and it stays silent, try YouTube or local files).
    </p>}
    {liveError && <div className="row dk-error" role="alert"><span>{liveError}</span></div>}
    <div id="track-info" className="dk-details is-live" hidden={!expanded}>
      <div><h3>Live tab audio &amp; quick loops</h3>
        <p>Unveil EQ processes the audio on this device without saving or uploading it. Click <strong>Loop last {LIVE_CLIP_SECONDS}s</strong> to repeat what you just heard, then drag the edges of the loop to trim it.</p>
      </div>
      {matching}
    </div>
  </SongArea> : <SongArea add={addSongs}>
    <div className="dk-head">
      <div className="dk-source">
        <button className="primary icon dk-play" disabled={!active || (!track && !!error)} aria-label={requested ? 'Pause' : 'Play'} title="Play or pause (Space)" onClick={toggle}>
          <Icon size={22} name={requested ? 'pause' : 'play'} />
        </button>
        <button className="ghost icon" aria-label="Next track" title={`Next: ${title(songs[next])}`} onClick={() => choose(next)}>
          <Icon name="skip" size={21} />
        </button>
        <div className="dk-track">
          <div className="dk-picker">
            <strong title={name}><span>{name.slice(0, name.length - extension.length)}</span>{extension}</strong>
            <Icon name="chevron" size={16} />
            <select aria-label="Choose track" value={index} onChange={e => choose(Number(e.target.value))}>{options}</select>
          </div>
          <div className="dk-byline">
            {recording ? <a href={recording.source} target="_blank" rel="noopener noreferrer">{recording.artist}</a> : 'Your song'}
          </div>
        </div>
        <SongPicker add={addSongs} />
        {tabSupported && <button className="ghost dk-tab" title="Capture live audio from another browser tab" onClick={() => void startTabCapture()}>
          <Icon name="tab" size={17} /><span>Capture tab</span>
        </button>}
      </div>
      {active && track && loop && <div className="dk-tools" role="group" aria-label="Loop controls">
        <button className="icon ghost" aria-label="Restart clip" title="Restart clip" onClick={() => seek(loop.start)}><Icon name="rewind" /></button>
        <div className="seg">
          <button aria-pressed={!manual} onClick={() => setManual(null)}
            title={`Start with a suggested clip of up to ${passageSeconds} seconds. Drag either edge to change its length.`}>Auto clip</button>
          <button aria-pressed={manual?.start === 0 && manual.end === track.buffer.duration}
            onClick={() => setManual({ start: 0, end: track.buffer.duration })}>Full track</button>
        </div>
      </div>}
      <button className="dk-info ghost icon" aria-expanded={expanded} aria-controls="track-info"
        aria-label={infoLabel} title={infoLabel} onClick={() => setExpanded(!expanded)}>
        <Icon name="info" size={20} />
      </button>
    </div>
    {liveError && <div className="row dk-error" role="alert"><span>{liveError}</span></div>}
    {!liveError && liveNotice && <div className="row dk-live-notice" role="status"><span>{liveNotice}</span></div>}
    {error && <div className="row dk-error" role="alert">
      <span>{error}</span>{!track && <button onClick={() => setError('')}>Retry</button>}
    </div>}
    {active && !track && !error && <div className="dk-loading" role="status">Preparing track…</div>}
    {active && track && loop && <div className="dk-editor">
      <Waveform key={stage} track={track} loop={loop} head={head} elapsed={elapsed} select={setManual} seek={seek} />
    </div>}
    <div id="track-info" className="dk-details" hidden={!expanded}>
      <div><h3>Loop controls</h3>
        <p><strong>Auto clip</strong> suggests a starting loop. Your selection always repeats. Drag either edge to resize it, up to the full track. Tap inside to jump to that point. Tap outside or drag to move the loop.</p>
        <p>← / → skip 5 seconds. With an edge selected, the arrows move it by 1 second, or 0.1 seconds with Shift.</p>
      </div>
      {matching}
      <div><h3>{recording ? 'Audio quality' : 'Track info'}</h3>
        {recording ? <>
          <div className="seg dk-quality" role="group" aria-label="Bundled music quality">
            <button disabled={!vorbis} aria-pressed={format === 'ogg'} onClick={() => changeFormat('ogg')}>Vorbis 320 kbps</button>
            <button aria-pressed={format === 'flac'} onClick={() => changeFormat('flac')}>FLAC</button>
          </div>
          <p role="status">{switching ? `Loading ${format === 'ogg' ? 'Vorbis' : 'FLAC'}…` : formatError || (!vorbis
            ? 'This browser uses FLAC because it doesn’t support Vorbis.'
            : 'FLAC preserves the source audio but uses more data. Your choice applies to all built-in tracks.')}</p>
          <details className="mu-more dk-credits">
            <summary>Track credits<Icon name="chevron" size={15} /></summary>
            <p>{recording.notes}</p>
            <p>{recording.description}</p>
            <p><a href={recording.source} target="_blank" rel="noopener noreferrer">Track source</a>
              {' · '}<a href={recording.licenseUrl} target="_blank" rel="noopener noreferrer">{recording.license}</a></p>
          </details>
        </> : <p>Your music stays on this device.</p>}
      </div>
    </div>
  </SongArea>
  return { panel, choosing, openGuide: () => setMusicView('guide'), back, live: liveMode, playing, audible, heardTrack,
    stop, start, toggle, skip, ready, solo: monitoring, setSolo }
}
