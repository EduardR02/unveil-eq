import { memo, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { clock as animate, fluid, inView } from './motion'
import { passageSeconds } from './excerpts'
import { balanceSeconds, balanceSelector } from './passage'
import { preparedTrack, TrackCache, type Track } from './trackCache'
import type { Prepared, Samples } from './track.worker'
import { adjust, ClipDrag, type Loop } from './clip'
import { clamp, type Curve } from './grid'
import { canCaptureTab, captureTabAudio, type LiveState } from './liveMatch'
import { LIVE_CLIP_SECONDS, MIN_LIVE_CLIP_SECONDS, trimLiveClip, type LiveRecorder } from './liveRing'
import type { MusicProfile } from './musicProfile'
import type { Comparison } from './loudness'
import type { ChoiceRange } from './inference'
import { clock, idCurve, player, type Session } from './session'
import { countAction, countMusic } from './traffic'
import { MusicPrompt, SongArea, SongChoice, SongPicker } from './SongChoice'
import { songSearchOn, isPreview, loadPreview, previewIndex, SongSearch, type Song } from './SongSearch'
import { Icon } from './ui'
import './deck.css'

type LiveSource = { stream: MediaStream; label: string }
type FrozenClip = { track: Track; label: string }
type ClipTarget = {
  track: Track; stage: Session['resume']; focus: ArrayLike<number>; frozen: boolean
  reviewA: MusicProfile | null; reviewB: MusicProfile | null; secondFocus?: Curve; balanceLoop?: Loop
}
function excerpt(track: Track, focus: ArrayLike<number>, seconds = passageSeconds): Loop {
  const { duration } = track.buffer
  const start = Math.min(track.best(focus), Math.max(0, duration - seconds))
  return { start, end: Math.min(start + seconds, duration) }
}
function suggestClip({ track, focus, frozen, reviewA, reviewB, secondFocus, balanceLoop }: ClipTarget): Loop {
  if (balanceLoop) return balanceLoop
  if (reviewA && reviewB) {
    const aR = reviewA.right ?? reviewA.curve, bR = reviewB.right ?? reviewB.curve
    const midpoint = reviewA.curve.map((db, i) => (db + aR[i] + reviewB.curve[i] + bR[i]) / 4)
    const phrase = track.review(focus, midpoint, null, secondFocus)
    if (phrase) return phrase
  }
  const { duration } = track.buffer
  if (frozen) return { start: 0, end: duration }
  // With no useful contrast, prefer lively music to a trace of in-band noise.
  return excerpt(track, reviewA ? [] : focus)
}

const idleLive: LiveState = { active: false, level: 0, silentMs: 0 }
const liveStatus = ({ active, silentMs }: LiveState) => active ? 'active' : silentMs >= 2500 ? 'silent' : 'waiting'

function useLiveMeter() {
  const [status, setStatus] = useState(liveStatus(idleLive))
  const latest = useRef(idleLive), repaint = useRef<(() => void) | null>(null)
  const bind = useCallback((bar: HTMLElement | null) => {
    if (!bar) return
    const draw = () => {
      if (!document.hidden) bar.style.transform = `scaleX(${clamp(latest.current.level, 0, 1)})`
    }
    repaint.current = draw
    draw()
    document.addEventListener('visibilitychange', draw)
    return () => {
      document.removeEventListener('visibilitychange', draw)
      repaint.current = null
    }
  }, [])
  const meter = useCallback((state: LiveState) => {
    const previous = latest.current
    latest.current = state
    if (previous.level !== state.level) repaint.current?.()
    // Audibility and the delayed silence cue must follow the stream even
    // while the listener is in the shared tab or the music guide is open.
    const next = liveStatus(state)
    if (next !== liveStatus(previous)) setStatus(next)
  }, [])
  return { status, bind, meter }
}

type ClipProgress = { seconds: number; display?: (seconds: number) => void }

function FreezeButton({ progress, freezing, canFreeze, capture }: {
  progress: RefObject<ClipProgress>; freezing: boolean; canFreeze: boolean; capture: () => void
}) {
  const [bufferedSec, setBufferedSec] = useState(0)
  useLayoutEffect(() => {
    const current = progress.current
    current.display = setBufferedSec
    setBufferedSec(current.seconds)
    return () => { current.display = undefined }
  }, [progress])
  const seconds = Math.min(LIVE_CLIP_SECONDS, Math.floor(bufferedSec))
  const label = freezing ? 'Capturing…'
    : bufferedSec >= LIVE_CLIP_SECONDS - 0.5 ? `Loop last ${LIVE_CLIP_SECONDS}s`
    : bufferedSec >= MIN_LIVE_CLIP_SECONDS ? `Loop last ${seconds}s` : 'Loop clip'
  return <button className="ghost dk-live-btn dk-freeze" disabled={!canFreeze} onClick={capture}
    title={canFreeze
      ? `Repeat the last ${seconds}s and trim the loop to compare the same passage`
      : 'Let the track play for a couple seconds to capture a loop'}>
    <Icon name="loop" size={15} /><span>{label}</span>
  </button>
}

const outputError = 'Couldn’t start audio. Check your output device and press Play again.'
async function unlockOutput() {
  try { await player.unlock(); return true }
  catch { return false }
}
function releaseStream(stream: MediaStream) {
  for (const track of stream.getTracks()) track.onended = null
  player.releaseLive(stream)
}
const contain = (loop: Loop, position: number) => position >= loop.start && position < loop.end ? position : loop.start
const time = (seconds: string) => `${clock(Number(seconds))}${seconds.slice(seconds.indexOf('.'))}`

declare const TRACK_WORKER_URL: string | undefined
const trackWorkerUrl = typeof TRACK_WORKER_URL !== 'undefined' ? TRACK_WORKER_URL : './track.worker.js'

async function preparePcm(sampleRate: number, channels: Samples['channels'], signal: AbortSignal, tail?: Samples['tail']): Promise<Track> {
  signal.throwIfAborted()
  const length = channels[0].length + (tail?.[0].length ?? 0)
  const worker = new Worker(trackWorkerUrl, { type: 'module' })
  try {
    const prepared = await new Promise<Prepared>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      worker.onerror = worker.onmessageerror = reject
      worker.onmessage = ({ data }: MessageEvent<Prepared>) => resolve(data)
      // A wrapped live clip's tail aliases the same two transferred buffers.
      worker.postMessage({ sampleRate, channels, tail } satisfies Samples, channels.map(c => c.buffer))
    })
    // A worker served after a rollback may have ignored the wrapped tail.
    if (prepared.channels[0].length !== length) throw new Error('Incomplete audio returned by track worker')
    return preparedTrack(prepared)
  } finally { worker.terminate() }
}

async function prepare(source: File, signal: AbortSignal): Promise<Track> {
  const data = await source.arrayBuffer()
  signal.throwIfAborted()
  const decoded = await player.decodeAudioData(data)
  signal.throwIfAborted()
  // Move ownership both ways. The decoder's AudioBuffer becomes detached;
  // keep the returned PCM directly and only allocate a Web Audio clip at play.
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i))
  return preparePcm(decoded.sampleRate, channels, signal)
}

type Playhead = RefObject<((pausedAt: number | null) => void) | null>

const Waveform = memo(function Waveform({ track, loop, playhead, select, seek }: {
  track: Track; loop: Loop; playhead: Playhead
  select: (range: Loop) => void; seek: (at: number) => void
}) {
  const { duration } = track.buffer
  const wave = useRef<HTMLDivElement>(null), drag = useRef<ClipDrag | null>(null)
  const editor = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null), elapsed = useRef<HTMLSpanElement>(null)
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

  useLayoutEffect(() => {
    const marker = head.current!, label = elapsed.current!
    let pixelsPerSecond = 0, second = -1, visible = false, last = -1, settled = 0
    let pausedAt: number | null = null, travel: Animation | undefined
    const period = loop.end - loop.start
    const transform = (at: number) => `translateX(${pixelsPerSecond * at}px)`
    // Follow the audio clock on every frame until the sound has run for a second. From then on the
    // marker moves linearly, including across a loop, so only check it when the counter changes.
    function paint() {
      const at = pausedAt ?? player.position, whole = Math.floor(at), offset = at - loop.start, now = performance.now()
      if (second !== whole) {
        second = whole
        label.textContent = clock(at)
      }
      if (travel) {
        const gap = Math.abs(offset - Number(travel.currentTime) / 1000 % period)
        if (Math.min(gap, period - gap) * pixelsPerSecond <= .5) return Math.max(fluid, (Math.min(whole + 1, loop.end) - at) * 1000)
        travel.cancel()
        travel = undefined
        settled = now + 1000
      }
      marker.style.transform = transform(at)
      if (at === last) settled = now + 1000 // not audible yet
      last = at
      if (pausedAt === null && now > settled) {
        travel = marker.animate([{ transform: transform(loop.start) }, { transform: transform(loop.end) }], { duration: period * 1000, iterations: Infinity })
        travel.startTime = Number(document.timeline.currentTime) - offset * 1000
      }
      return 0
    }
    const run = animate(paint)
    function sync() {
      run(false)
      if (!visible) { travel?.pause(); return }
      travel?.cancel()
      travel = undefined
      if (!pixelsPerSecond) return
      settled = performance.now() + 1000
      if (pausedAt === null) run(true)
      paint()
    }
    playhead.current = at => { pausedAt = at; sync() }
    // Local CSS pixels stay aligned under zoom. Observe the whole editor
    // for visibility so the clock keeps ticking while only the times show.
    const resize = new ResizeObserver(([entry]) => {
      pixelsPerSecond = entry.contentRect.width / duration
      sync()
    })
    resize.observe(wave.current!)
    const leave = inView(editor.current!, next => { visible = next; sync() })
    return () => {
      playhead.current = null
      resize.disconnect()
      leave()
      travel?.cancel()
    }
  }, [duration, playhead, loop.start, loop.end])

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
  return <div className="dk-editor" ref={editor}>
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
      <div className="ribbon mu-bleed" aria-hidden>
        <svg viewBox={`0 -100 ${width} 200`} preserveAspectRatio="none"><use href={`#${id}`} x={-width} /><use href={`#${id}`} x={width} /></svg>
      </div>
      <svg viewBox={`0 -100 ${width} 200`} preserveAspectRatio="none" aria-hidden>
        <clipPath id={`${id}-loop`}>
          <rect x={start * width / duration} y={-100} width={(end - start) * width / duration} height={200} />
        </clipPath>
        {envelope}
        <use href={`#${id}`} clipPath={`url(#${id}-loop)`} fill="var(--step-line)" />
      </svg>
      <div className="mu-selection" style={{ left: percent(start), right: percent(duration - end) }}>{grip('start')}{grip('end')}</div>
      <div className="mu-head" ref={head} />
    </div>
    <div className="dk-times">
      <span><span ref={elapsed} /> / {duration < 1 ? time(to) : clock(duration)}</span>
      <span className="dk-range"><Icon name="loop" size={16} />{time(from)} – {time(to)}</span>
    </div>
  </div>
})

// Files can't be saved with a session. Keep the picks for this page, so
// changing sessions, which remounts the deck, doesn't ask for them again.
const picked: { songs: File[]; index: number } = { songs: [], index: 0 }

export function useDeck(enabled: boolean, muted: boolean, stage: Session['resume'], curve: Curve, focus: ArrayLike<number>, comparison: Comparison, right?: Curve,
  selection: ChoiceRange | null = null, alternate?: MusicProfile, firstBalance = false, reviewing = false, secondFocus?: Curve, blindCue?: symbol, headphones = '') {
  const [songs, setSongs] = useState(picked.songs)
  const [index, setIndex] = useState(picked.index)
  const [musicView, setMusicView] = useState<'initial' | 'player' | 'guide'>(songs.length ? 'player' : 'initial')
  const [live, setLive] = useState<LiveSource | null>(null)
  const [frozen, setFrozen] = useState<FrozenClip | null>(null)
  const progress = useRef<ClipProgress>({ seconds: 0 })
  const [bufferReady, setBufferReady] = useState(false)
  const setBufferedSec = useCallback((seconds: number) => {
    // Only eligibility affects the deck. Keep the countdown local to its
    // button, retaining the latest duration while the guide replaces it.
    const current = progress.current
    const ready = seconds >= MIN_LIVE_CLIP_SECONDS
    if (ready !== (current.seconds >= MIN_LIVE_CLIP_SECONDS)) setBufferReady(ready)
    current.seconds = seconds
    current.display?.(seconds)
  }, [])
  const [freezing, setFreezing] = useState(false)
  const { status, bind, meter } = useLiveMeter()
  const [liveError, setLiveError] = useState('')
  const [tabEnded, setTabEnded] = useState(false)
  const liveRef = useRef<LiveSource | null>(null)
  liveRef.current = live
  const frozenRef = useRef<FrozenClip | null>(null)
  frozenRef.current = frozen
  const recorderRef = useRef<LiveRecorder | null>(null)
  const pauseStamp = useRef<number | null>(null)
  const wasFrozen = useRef(false)
  const freezeAbort = useRef<AbortController | null>(null)
  const tabSupported = useMemo(() => canCaptureTab(), [])
  const liveMode = !!live && !frozen
  const guide = stage === 'Balance' && musicView === 'guide'
  const choosing = guide || (firstBalance && musicView === 'initial')
  useLayoutEffect(() => {
    if (stage !== 'Balance' && musicView === 'guide') setMusicView('player')
  }, [stage, musicView])
  // Ending a share must never start a previously loaded file.
  const source = live || frozen || tabEnded ? undefined : songs[index]
  const hasSource = !!(source || live || frozen)
  const active = enabled && hasSource && (!choosing || liveMode)
  const [expanded, setExpanded] = useState(false)
  const [searching, setSearching] = useState(false)
  // The tab picker and song search can both outlive the choice that opened
  // them. Only the newest request may replace the current source.
  const sourceRequest = useRef<{ kind: 'tab' | 'preview'; controller: AbortController; play: boolean } | null>(null)
  const cancelSource = useCallback(() => {
    sourceRequest.current?.controller.abort()
    sourceRequest.current = null
  }, [])
  function requestSource(kind: 'tab' | 'preview') {
    cancelSource()
    return sourceRequest.current = { kind, controller: new AbortController(), play: true }
  }
  // The deck stays mounted behind Start, dialogs and other stages.
  useLayoutEffect(() => cancelSource, [stage, cancelSource])
  useLayoutEffect(() => () => { if (sourceRequest.current) sourceRequest.current.play = false }, [enabled])
  const next = index + 1 < songs.length ? index + 1 : 0
  const options = useMemo(() => songs.map((song, i) =>
    <option key={i} value={i}>{song.name}</option>
  ), [songs])
  const [track, setTrack] = useState<Track | null>(null), [error, setError] = useState('')
  const [cache] = useState(() => new TrackCache())
  const selectedFile = songs[index]
  useLayoutEffect(() => {
    if (!track) return
    return () => {
      player.releaseRecording(track.buffer)
      cache.keep(selectedFile, track)
    }
  }, [cache, selectedFile, track])
  const [manual, setManual] = useState<Loop | null>(null), [cursor, setCursor] = useState({ at: 0 })
  const [run, setRun] = useState<number | null>(null)
  const [solo, setSolo] = useState(false)
  const playId = useRef(0), intent = useRef<'play' | 'preview' | null>(null)
  const seek = useCallback((at: number) => setCursor({ at }), [])
  const activeTrack = frozen?.track ?? (source && track)
  // Remember file selections for this Balance visit without keeping every
  // decoded recording alive.
  const [balanceFiles] = useState(() => new Map<File, { pin: Loop | null; track: WeakRef<Track> }>())
  useLayoutEffect(() => {
    if (stage !== 'Balance') balanceFiles.clear()
    else if (source && track) balanceFiles.set(source, { pin: manual, track: new WeakRef(track) })
  }, [balanceFiles, stage, source, track, manual])
  // The last automatic Balance passage in each song, so that the next
  // question can stay there.
  const [passages] = useState(() => new WeakMap<File, Loop>())
  // Follow the endpoints, not the current side, slider position or trim.
  const reviewA = reviewing ? comparison.a : null, reviewB = reviewing ? comparison.b : null
  const { center, a, b } = comparison
  const balance = useMemo(() => {
    if (!active || !activeTrack || stage !== 'Balance' || focus === idCurve) return
    // "Loop last …" is an explicit choice of the whole captured clip.
    const pin = manual ?? (frozen && { start: 0, end: activeTrack.buffer.duration })
    return balanceSelector(activeTrack.review, focus, { center, a, b }, pin, activeTrack.buffer.duration,
      () => excerpt(activeTrack, [], balanceSeconds), source && passages.get(source))
  }, [active, activeTrack, stage, focus, manual, frozen, center, a, b, source, passages])
  const balanceLoop = balance?.loop
  useLayoutEffect(() => {
    if (source && balanceLoop && !manual) passages.set(source, balanceLoop)
  }, [passages, source, balanceLoop, manual])
  const target = useMemo<ClipTarget | null>(() => activeTrack && !manual
    ? { track: activeTrack, stage, focus, frozen: !!frozen, reviewA, reviewB, secondFocus, balanceLoop } : null,
    [activeTrack, manual, stage, focus, frozen, reviewA, reviewB, secondFocus, balanceLoop])
  const [auto, setAuto] = useState<{ target: ClipTarget; loop: Loop } | null>(null)
  let suggestion = auto
  if (!target) suggestion = null
  else if (active && target !== auto?.target) {
    // Carry the passage, not a manual pin. A fresh question, mark review or
    // change of pair within Compare can still choose a more revealing clip.
    const carry = auto?.target.track === target.track && !reviewing &&
      (focus === idCurve || stage === 'Compare' && auto.target.stage !== stage)
    suggestion = { target, loop: carry ? auto.loop : suggestClip(target) }
  }
  if (suggestion !== auto) setAuto(suggestion)
  const loop = manual ?? suggestion?.loop
  const reviewTrack = active ? activeTrack ?? null : null
  const reviewSource: object | null = reviewTrack
  const reviewCoverage = useCallback((direction: ArrayLike<number>, midpoint: ArrayLike<number>, second?: Curve) =>
    reviewTrack?.review(direction, midpoint, manual, second)?.coverage ?? 0, [reviewTrack, manual])
  const startTime = loop?.start, endTime = loop?.end
  const activeLoop = useMemo(() => startTime === undefined || endTime === undefined ? null
    : { start: startTime, end: endTime }, [activeTrack, startTime, endTime])
  const reviewLoop: object | null = liveMode ? live.stream : reviewSource && activeLoop
  const last = useRef<{ loop: Loop; cursor: typeof cursor; comparison: Comparison; track: Track } | null>(null)
  const lastLive = useRef<{ stream: MediaStream; comparison: Comparison } | null>(null)
  const requested = active && run !== null
  const loaded = liveMode || !!activeTrack
  const ready = active && loaded
  const playing = requested && ready
  const audible = playing && !muted && (!liveMode || status === 'active')
  const heardTrack = audible ? source ?? 'tab' as const : null
  useEffect(() => {
    if (heardTrack !== null && !(heardTrack instanceof File && isPreview(heardTrack))) countMusic(heardTrack instanceof File ? 'play:file' : `play:${heardTrack}`)
  }, [heardTrack])
  const monitoring = ready && !!selection && solo

  const mounted = useRef(true)
  const disconnectTab = useCallback(() => {
    if (freezeAbort.current) {
      freezeAbort.current.abort()
      freezeAbort.current = null
      if (mounted.current) setFreezing(false)
    }
    const current = liveRef.current
    if (!current) return
    // Keep the source feeding the output fade until the player releases it.
    if (player.playingLive) player.stop()
    player.detachLiveBuffer()
    recorderRef.current = null
    liveRef.current = null
    releaseStream(current.stream)
  }, [])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      disconnectTab()
    }
  }, [disconnectTab])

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
  const stopPlayback = useCallback(() => {
    ++playId.current
    intent.current = null
    if (player.playingLive) player.stop()
    else if (player.playingMusic) { setCursor({ at: player.position }); player.stop() }
    last.current = null
    lastLive.current = null
    meter(idleLive)
    setRun(null)
  }, [meter])
  const stop = useCallback(() => {
    cancelSource()
    stopPlayback()
  }, [cancelSource, stopPlayback])
  // A song that is still loading stays welcome after a pause, but it won't start by itself.
  const pause = useCallback(() => {
    if (sourceRequest.current) sourceRequest.current.play = false
    stopPlayback()
  }, [stopPlayback])
  useLayoutEffect(() => {
    if (!active) return
    // Keep live capture alive when the listener switches to their music tab.
    function hide() { if (document.hidden && (!liveRef.current || frozenRef.current)) pause() }
    window.addEventListener('pagehide', stop)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', hide)
      // The old tab may have ended while its replacement was loading.
      stopPlayback()
    }
  }, [active, stop, pause, stopPlayback])
  useLayoutEffect(() => {
    if (active && stage === 'Fine tune') return () => {
      // Silence a borrowed preview before removing its filter. Ordinary
      // playback stays on the same clock and returns to the full mix.
      if (intent.current === 'preview') stop()
      player.setSolo(null)
      setSolo(false)
    }
  }, [active, stage, stop])

  async function startTabCapture() {
    if (sourceRequest.current?.kind === 'tab') return
    const request = requestSource('tab')
    const { signal } = request.controller
    // The picker can be cancelled. Keep the current source until a new tab is ready.
    // Unlock on the gesture, then again if the context idled in the picker.
    void unlockOutput()
    try {
      const captured = await captureTabAudio()
      const release = () => releaseStream(captured.stream)
      if (signal.aborted) { release(); return }
      signal.addEventListener('abort', release, { once: true })
      const awake = await unlockOutput()
      signal.removeEventListener('abort', release)
      if (signal.aborted) return
      if (!captured.stream.active) { release(); return }
      const canPlay = awake && request.play
      const onEnded = () => {
        if (liveRef.current?.stream !== captured.stream) return
        disconnectTab()
        setBufferedSec(0)
        setLive(null)
        meter(idleLive)
        if (!frozenRef.current) {
          stopPlayback()
          setLiveError('')
          setTabEnded(true)
        }
      }
      for (const mediaTrack of captured.stream.getAudioTracks()) mediaTrack.onended = onEnded
      disconnectTab()
      setBufferedSec(0)
      try {
        recorderRef.current = player.attachLiveBuffer(captured.stream, setBufferedSec)
      } catch (error) {
        release()
        setLive(null)
        if (liveMode) { stopPlayback(); setTabEnded(true) }
        throw error
      }
      countMusic('connect:tab')
      // Otherwise let playLive hand off the file when the new voice starts.
      if (!canPlay && player.playingMusic) player.stop()
      last.current = null
      lastLive.current = null
      wasFrozen.current = false
      pauseStamp.current = null
      setFrozen(null)
      setManual(null)
      setCursor({ at: 0 })
      setError('')
      meter(idleLive)
      setTabEnded(false)
      liveRef.current = captured
      setLive(captured)
      setMusicView('player')
      setSearching(false)
      const id = ++playId.current
      intent.current = canPlay ? 'play' : null
      setRun(canPlay ? id : null)
      if (!awake) countAction('err_audio_context')
      setLiveError(awake ? '' : 'Tab connected, but audio couldn’t start. Check your output device and unmute.')
    } catch (err) {
      if (signal.aborted) return
      const name = err instanceof DOMException || err instanceof Error ? err.name : ''
      const message = err instanceof Error ? err.message : ''
      if (name === 'AbortError' || name === 'NotAllowedError') return
      countAction('err_tab_capture')
      setLiveError(message || 'Couldn’t capture tab audio. Keep “Share tab audio” checked and try again.')
    } finally {
      if (sourceRequest.current === request) sourceRequest.current = null
    }
  }

  const canFreeze = liveMode && !freezing && bufferReady
  async function freezeClip() {
    const currentLive = liveRef.current, recorder = recorderRef.current
    if (!currentLive || !recorder || !canFreeze) return
    cancelSource()
    setFreezing(true)
    setLiveError('')
    const ac = new AbortController()
    freezeAbort.current?.abort()
    freezeAbort.current = ac
    try {
      // A muted tab can have a suspended worklet with a valid buffered clip.
      const awake = await unlockOutput()
      if (!mounted.current || ac.signal.aborted || liveRef.current?.stream !== currentLive.stream) return
      if (!awake) { countAction('err_audio_context'); setLiveError('Couldn’t start audio. Check your output device and try again.'); return }
      recorder.setRecording(false)
      const snap = await recorder.snapshot()
      if (!mounted.current || ac.signal.aborted || liveRef.current?.stream !== currentLive.stream) return
      const trimmed = snap ? trimLiveClip(snap.left, snap.right, snap.sampleRate, snap.start) : null
      if (!trimmed) {
        setLiveError('Let the track play for a couple seconds first.')
        if (intent.current) recorder.setRecording(true)
        return
      }
      const prepared = await preparePcm(trimmed.sampleRate, [trimmed.left, trimmed.right], ac.signal, trimmed.tail)
      if (!mounted.current || ac.signal.aborted) return
      // Inherit the current request rather than overriding a pause or turning
      // a temporary solo into playback while the snapshot was being prepared.
      const id = playId.current
      const canPlay = !intent.current || await unlockOutput()
      if (!mounted.current || ac.signal.aborted) return
      if (document.hidden) stopPlayback()
      else if (!canPlay && id === playId.current) { stopPlayback(); countAction('err_audio_context'); setLiveError(outputError) }
      last.current = null
      lastLive.current = null
      setFrozen({ track: prepared, label: currentLive.label })
      countAction('tab_loop')
      setManual(null)
      setCursor({ at: 0 })
      return true
    } catch {
      if (mounted.current && !ac.signal.aborted) {
        setLiveError('Couldn’t capture that clip. Keep playing and try again.')
        if (intent.current && recorderRef.current === recorder) recorder.setRecording(true)
      }
    } finally {
      if (freezeAbort.current === ac) {
        freezeAbort.current = null
        if (mounted.current) setFreezing(false)
      }
    }
  }

  async function unfreezeClip() {
    const current = liveRef.current
    if (!current) {
      void startTabCapture()
      return
    }
    // Leave the clip and its controls intact until the live output is ready.
    cancelSource()
    const id = playId.current
    const awake = await unlockOutput()
    if (!mounted.current || id !== playId.current || current !== liveRef.current) return
    if (!awake) { countAction('err_audio_context'); setLiveError('Couldn’t resume live audio. Check your output device and try again.'); return }
    last.current = null
    lastLive.current = null
    wasFrozen.current = true
    pauseStamp.current = null
    setLiveError('')
    meter(idleLive)
    setBufferedSec(0)
    setFrozen(null)
    setManual(null)
    setCursor({ at: 0 })
    intent.current = 'play'
    setRun(++playId.current)
  }

  function takeTrack(file: File) {
    if (file === selectedFile) return track
    return cache.take(file) ?? balanceFiles.get(file)?.track.deref() ?? null
  }

  function choose(next: number, prepared?: Track) {
    cancelSource()
    // Keep playback across playlist skips, but don't carry a tab's unmute
    // or a borrowed solo into a file. A preview has its own play request.
    if (!source || prepared || intent.current === 'preview') stopPlayback()
    else if (player.playingMusic) player.stop()
    if (!source) {
      disconnectTab()
      setLive(null)
      setFrozen(null)
      setBufferedSec(0)
      setTabEnded(false)
    }
    last.current = null
    picked.index = next
    const file = picked.songs[next]
    setIndex(next); setTrack(prepared ?? takeTrack(file)); setManual(balanceFiles.get(file)?.pin ?? null)
    setAuto(null); setCursor({ at: 0 }); setError(''); setLiveError('')
    setMusicView('player')
  }

  function addSongs(added: File[]) {
    countMusic('add:files')
    const next = picked.songs.length
    picked.songs = [...picked.songs, ...added]
    setSongs(picked.songs)
    choose(next)
  }

  async function addPreview(song: Song, signal: AbortSignal) {
    if (signal.aborted) return
    const request = requestSource('preview')
    const { controller } = request
    const abort = () => controller.abort()
    signal.addEventListener('abort', abort, { once: true })
    try {
      // Wake on the tap, not after the network round trip.
      const waking = unlockOutput()
      let index = previewIndex(picked.songs, song)
      let file = index < 0 ? await loadPreview(song, controller.signal) : picked.songs[index]
      if (controller.signal.aborted) return
      if (index < 0 && file.lastModified !== song.id) {
        index = previewIndex(picked.songs, song, file.lastModified)
        if (index >= 0) file = picked.songs[index]
      }
      // Keep the old source, including its capture, until the preview is playable.
      const cached = index < 0 ? null : takeTrack(file)
      const prepared = cached ?? await prepare(file, controller.signal).catch(error => {
        if (!controller.signal.aborted) countAction('err_file_decode')
        throw error
      })
      if (controller.signal.aborted) return
      // The output may have idled during a download. Don't strand the player
      // if the phone requires another tap before it will answer resume().
      const awake = cached ? waking : unlockOutput()
      const canPlay = await Promise.race([awake, new Promise<false>(resolve => setTimeout(resolve, 1000, false))])
      if (controller.signal.aborted) return
      sourceRequest.current = null
      if (index < 0) {
        index = picked.songs.length
        picked.songs = [...picked.songs, file]
        setSongs(picked.songs)
      }
      countMusic('add:preview')
      choose(index, prepared)
      setSearching(false)
      if (!canPlay || !request.play || document.hidden) return
      intent.current = 'play'
      setRun(++playId.current)
    } finally {
      signal.removeEventListener('abort', abort)
      if (sourceRequest.current === request) sourceRequest.current = null
    }
  }

  const load = active && !track && !error
  // Cancel the previous file's decode before a late result can replace
  // a restored song, including while waiting for the audio device.
  useLayoutEffect(() => {
    if (!load || !source) return
    const request = new AbortController()
    prepare(source, request.signal).then(async result => {
      if (request.signal.aborted) return
      // A long decode or track change can outlast the initial gesture unlock.
      // Keep the prepared track playable if the output device failed to wake.
      const id = playId.current
      const canPlay = !intent.current || await unlockOutput()
      if (request.signal.aborted) return
      if (!canPlay && id === playId.current) { stopPlayback(); countAction('err_audio_context'); setError(outputError) }
      setTrack(result)
    }, () => {
      if (request.signal.aborted) return
      stopPlayback()
      countAction('err_file_decode')
      setError(`Couldn’t open ${source.name}. ${isPreview(source) ? 'Try another song.' : 'Try a shorter, unprotected WAV or MP3.'}`)
    })
    return () => request.abort()
  }, [load, source, stopPlayback])

  async function start(preview = false) {
    if (!active || intent.current || (!liveMode && !activeTrack && error)) return
    if (!preview && sourceRequest.current) sourceRequest.current.play = true
    intent.current = preview ? 'preview' : 'play'
    const id = ++playId.current
    try {
      await player.unlock()
      if (id === playId.current) { setError(''); setLiveError(''); setRun(id) }
    } catch {
      if (id === playId.current) {
        intent.current = null
        countAction('err_audio_context')
        if (liveRef.current || frozenRef.current) setLiveError(outputError); else setError(outputError)
      }
    }
  }
  function replay() {
    if (!reviewSource && !liveMode) return
    // A fixed passage restarts on its first frame, even when changing
    // questions. A live comparison just switches EQ on the current stream.
    if (reviewSource) seek(0)
    if (intent.current === 'preview') intent.current = 'play'
    else void start()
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
  // Playback and audition credit must describe the very same request, including
  // a seek, a change of loop and a new blind label with an identical response.
  const tuning = useMemo(() => Symbol(), [active, run, liveMode, live, frozen, activeTrack, activeLoop, comparison, cursor, curve, right, alternate, blindCue, meter, stop])
  useLayoutEffect(() => {
    if (run !== playId.current) return
    if (!active) {
      // The picker can focus the shared tab before capture resolves. Leave it
      // connected but muted; a later unmute wakes the idle output context.
      if (liveMode) stop()
      return
    }
    if (liveMode && live) {
      try {
        const previous = lastLive.current
        if (!player.playingLive || previous?.stream !== live.stream || previous.comparison !== comparison) {
          player.playLive(live.stream, curve, right, comparison, alternate, meter)
          lastLive.current = { stream: live.stream, comparison }
        } else player.tune(curve, right, alternate, !!blindCue)
      } catch {
        stopPlayback(); countAction('err_tab_capture'); setLiveError('Live playback failed. Try re-capturing the tab.')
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
      } else player.tune(curve, right, alternate, !!blindCue)
    } catch {
      stopPlayback(); countAction('err_audio_context'); (frozen ? setLiveError : setError)('Playback failed. Try another track or a shorter loop.')
    }
  }, [tuning])

  // Paint after the playback effect has installed the new track, loop or
  // seek. A child layout effect would still read the previous audio clock.
  const playhead: Playhead = useRef(null)
  useLayoutEffect(() => {
    if (liveMode || !activeTrack || !activeLoop) return
    const position = contain(activeLoop, cursor.at)
    // A paused loop edit can displace the cursor. Keep that visible position
    // when the next edit widens the loop again.
    if (active && !requested && position !== cursor.at) setCursor({ at: position })
    playhead.current?.(playing ? null : position)
  }, [liveMode, active, stage, activeTrack, activeLoop, cursor, playing, requested])
  const toggle = () => intent.current ? pause() : void start()
  const name = source?.name ?? ''
  const full = source && isPreview(source) ? 'Full preview' : 'Full track'
  const extension = name.match(/\.[a-z0-9]{1,6}$/i)?.[0] ?? ''
  const infoLabel = frozen ? 'Captured loop controls and loudness matching'
    : liveMode ? 'Live tab audio, clip looping and loudness matching'
    : 'Loop controls and loudness matching'
  const matching = <div><h3>Loudness matching</h3>
    <p>{comparison.mode === 'off' ? 'Matching is off, so a bass boost can make the whole song sound louder.'
      : comparison.mode === 'manual' ? 'You set the difference by ear. If you change songs or trim the loop, check that A and B still sound equally loud.'
      : liveMode ? `We estimate loudness from up to the last ${LIVE_CLIP_SECONDS} seconds of tab audio. Loop a clip to compare the same passage.`
      : 'We estimate loudness from the music in your loop and update it as you trim. For very short or sparse loops, we also use nearby music.'}</p>
    <p>Choose a mode in <strong>Listening options</strong>. All modes ignore fixed volume offsets in EQs and can lower both sounds together to avoid clipping. This only affects playback.</p>
  </div>
  const frozenTrimmed = !!frozen && !!activeLoop && (activeLoop.start > 0.05 || activeLoop.end < frozen.track.buffer.duration - 0.05)
  const back = guide ? () => { cancelSource(); setMusicView('player') } : undefined
  const filesButton = songs.length ? <button className="ghost dk-live-btn" onClick={() => choose(index)}>
    <Icon name="music" size={15} /><span>Return to files</span>
  </button> : <SongPicker add={addSongs} compact />
  // The deck keeps the recording on Sweep and Export, but neither shows its waveform.
  const waveform = activeTrack && activeLoop && (stage === 'Balance' || stage === 'Fine tune' || stage === 'Compare') &&
    <Waveform key={frozen ? `${stage}-frozen` : stage} track={activeTrack} loop={activeLoop} playhead={playhead} select={setManual} seek={seek} />
  const panel = choosing ? <SongChoice headphones={headphones} playing={playing} add={addSongs} addPreview={addPreview} previewing={songs.some(isPreview)} back={back} captureTab={startTabCapture} liveError={liveError} />
    : !hasSource ? <MusicPrompt add={addSongs} addPreview={addPreview} ended={tabEnded} captureTab={startTabCapture}
      resumeFiles={songs.length ? () => choose(index) : undefined} liveError={liveError} />
    : frozen ? <SongArea add={addSongs}>
    <div className="dk-head">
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
        {filesButton}
      </div>
      <button className="dk-info ghost icon" aria-expanded={expanded} aria-controls="track-info"
        aria-label={infoLabel} title={infoLabel} onClick={() => setExpanded(!expanded)}>
        <Icon name="info" size={20} />
      </button>
    </div>
    {liveError && <div className="row dk-error" role="alert"><span>{liveError}</span></div>}
    {waveform}
    <div id="track-info" className="dk-details" hidden={!expanded}>
      <div><h3>Captured loop</h3>
        <p>This clip isn’t saved. It’s gone when you return to live audio or leave the page. Drag either edge to shorten it, or tap inside to seek.</p>
        <p className="sw-shortcut">Space plays or pauses. ← / → skip 5 seconds.</p>
      </div>
      {matching}
    </div>
  </SongArea> : live ? <SongArea add={addSongs}>
    <div className="dk-head">
      <div className="dk-source">
        <button className={`icon dk-mute ${requested ? 'primary' : ''}`} disabled={!active}
          aria-label={requested ? 'Mute EQ output' : 'Unmute EQ output'}
          aria-pressed={!requested}
          title={requested ? 'Mute EQ output (Space) · tab stays playing' : 'Unmute EQ output (Space)'} onClick={toggle}>
          <Icon size={20} name={requested ? 'audio' : 'muted'} />
        </button>
        <div className="dk-live-meta">
          <div className="dk-live-title">
            <span className="dk-live-badge" data-state={!requested ? 'paused' : status === 'silent' ? 'silent' : 'active'}>
              <i aria-hidden />{requested ? 'Live' : 'Muted'}
            </span>
            <span className="dk-live-sep" aria-hidden>·</span>
            <strong className="dk-live-label" title={live.label}>{live.label}</strong>
          </div>
          <div className="dk-live-sub">
            <span className="dk-live-meter" aria-hidden>
              <i ref={bind} />
            </span>
            <span className="dk-live-status">
              {!requested ? 'Output muted · tab keeps playing' : status === 'active' ? 'Streaming through EQ' : 'Waiting for tab audio…'}
            </span>
          </div>
        </div>
      </div>
      <div className="dk-tools dk-live-tools" role="group" aria-label="Live tab controls">
        <FreezeButton progress={progress} freezing={freezing} canFreeze={canFreeze} capture={() => void freezeClip()} />
        <button className="ghost dk-live-btn" onClick={() => void startTabCapture()}>
          <Icon name="tab" size={16} /><span>Switch tab</span>
        </button>
        {filesButton}
      </div>
      <button className="dk-info ghost icon" aria-expanded={expanded} aria-controls="track-info"
        aria-label={infoLabel} title={infoLabel} onClick={() => setExpanded(!expanded)}>
        <Icon name="info" size={20} />
      </button>
    </div>
    {playing && status === 'silent' && <p className="dk-live-cue" role="status">
      Press Play in your music tab. If Spotify Web stays silent, try YouTube or local files.
    </p>}
    {liveError && <div className="row dk-error" role="alert"><span>{liveError}</span></div>}
    <div id="track-info" className="dk-details" hidden={!expanded}>
      <div><h3>Live tab audio</h3>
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
        {songs.length > 1 && <button className="ghost icon dk-next" aria-label="Next track" title={`Next: ${songs[next].name}`} onClick={() => choose(next)}>
          <Icon name="skip" size={21} />
        </button>}
        <div className="dk-live-meta">
          <div className="dk-picker">
            <strong title={name}><span>{name.slice(0, name.length - extension.length)}</span>{extension}</strong>
            {songs.length > 1 && <>
              <Icon name="chevron" size={16} />
              <select aria-label="Choose track" value={index} onChange={e => choose(Number(e.target.value))}>{options}</select>
            </>}
          </div>
        </div>
      </div>
      <div className="dk-tools dk-file-tools">
        {track && loop && <div className="dk-loop" role="group" aria-label="Loop controls">
        <button className="icon ghost" aria-label="Restart clip" title="Restart clip" onClick={() => seek(loop.start)}><Icon name="rewind" /></button>
        <div className="seg">
          <button aria-pressed={!manual} onClick={() => { setManual(null); setAuto(null) }}
            title={`Start with a suggested clip of up to ${balance ? balanceSeconds : passageSeconds} seconds. Drag either edge to change its length.`}>Auto clip</button>
          <button aria-pressed={manual?.start === 0 && manual.end === track.buffer.duration}
            onClick={() => setManual({ start: 0, end: track.buffer.duration })}>{full}</button>
        </div>
        </div>}
        <SongPicker add={addSongs} />
        {tabSupported && <button className="ghost dk-live-btn dk-tab" title="Capture live audio from another browser tab" onClick={() => void startTabCapture()}>
          <Icon name="tab" size={16} /><span>Capture tab</span>
        </button>}
        {songSearchOn && <button className="ghost dk-live-btn" title="Search songs" aria-expanded={searching} onClick={() => setSearching(!searching)}>
          <Icon name="search" size={16} /><span>Search songs</span>
        </button>}
      </div>
      <button className="dk-info ghost icon" aria-expanded={expanded} aria-controls="track-info"
        aria-label={infoLabel} title={infoLabel} onClick={() => setExpanded(!expanded)}>
        <Icon name="info" size={20} />
      </button>
    </div>
    {liveError && <div className="row dk-error" role="alert"><span>{liveError}</span></div>}
    {error && <div className="row dk-error" role="alert">
      <span>{error}</span>{!track && <button onClick={() => setError('')}>Retry</button>}
    </div>}
    {searching && <SongSearch add={addPreview} autoFocus />}
    {active && !track && !error && <div className="dk-loading" role="status">Preparing track…</div>}
    {waveform}
    <div id="track-info" className="dk-details" hidden={!expanded}>
      <div><h3>Loop controls</h3>
        <p><strong>Auto clip</strong> suggests a starting loop. Your selection always repeats. Drag either edge to resize it, up to the {full.toLowerCase()}. Tap inside to jump to that point. Tap outside or drag to move the loop.</p>
        <p className="sw-shortcut">← / → skip 5 seconds. With an edge selected, the arrows move it by 1 second, or 0.1 seconds with Shift.</p>
      </div>
      {matching}
    </div>
  </SongArea>
  return { panel, choosing, openGuide: () => setMusicView('guide'), back, live: liveMode, playing, audible, heardTrack, tuning, hasSource,
    stop, start, toggle, skip, loaded, ready, solo: monitoring, setSolo, reviewSource, reviewLoop, reviewCoverage, replay,
    balanceSupport: balance?.support }
}
