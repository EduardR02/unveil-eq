import { expect, test } from 'bun:test'
import { activityDelta, type ActivityHistory } from '../src/activity'
import { normalizeReferrer, validReferrer, validTelemetry, type TelemetryPayload } from '../src/telemetry'
import { createTelemetryBatcher, detectContext, IDLE_TIMEOUT_MS, VISIBILITY_COOLDOWN_MS } from '../src/traffic'

test('normalizeReferrer extracts clean public hostnames and rejects IPv4, local TLDs, private, invalid or same-origin URLs', () => {
  const origin = 'https://unveil-eq.lightconelabs.workers.dev'
  expect(normalizeReferrer('', origin)).toBe('direct')
  expect(normalizeReferrer('not a url', origin)).toBe('direct')
  expect(normalizeReferrer(`${origin}/sweep`, origin)).toBe('direct')
  expect(normalizeReferrer('http://localhost:5173/', origin)).toBe('direct')
  expect(normalizeReferrer('http://127.0.0.1:5173/', origin)).toBe('direct')
  expect(normalizeReferrer('http://192.168.1.5/test', origin)).toBe('direct')
  expect(normalizeReferrer('http://macbook.local/app', origin)).toBe('direct')
  expect(normalizeReferrer('http://app.localhost/foo', origin)).toBe('direct')
  expect(normalizeReferrer('https://docs.internal/eq', origin)).toBe('direct')
  expect(normalizeReferrer('http://router.lan/', origin)).toBe('direct')
  expect(normalizeReferrer('file:///C:/Users/me/index.html', origin)).toBe('direct')
  expect(normalizeReferrer('https://www.Reddit.com/r/headphones/comments/xyz?foo=bar', origin)).toBe('reddit.com')
  expect(normalizeReferrer('https://news.ycombinator.com/item?id=123', origin)).toBe('news.ycombinator.com')
  expect(normalizeReferrer('https://WWW.YouTube.com./watch?v=123', origin)).toBe('youtube.com')
  expect(normalizeReferrer('https://example.xn--p1ai/page', origin)).toBe('example.xn--p1ai')

  for (const bad of ['127.0.0.1', '192.168.1.5', 'nas.local', 'dev.localhost', 'corp.internal', 'box.lan', 'bad.123', 'a.xn--']) {
    expect(validReferrer(bad)).toBe(false)
  }
  for (const good of ['direct', 'reddit.com', 'm.youtube.com', 'example.xn--p1ai']) {
    expect(validReferrer(good)).toBe(true)
  }
})

test('detectContext matches canCaptureTab for desktop Firefox/Safari and classifies landscape iPadOS as mobile without misclassifying touch laptops', () => {
  const displayMedia = { getDisplayMedia: async () => ({} as MediaStream) } as MediaDevices
  const win = (queries: Record<string, boolean>, innerWidth: number) => ({
    matchMedia: (q: string) => ({ matches: !!queries[q] }) as MediaQueryList,
    innerWidth,
    location: { origin: 'https://unveil.example' } as Location,
  })

  // Desktop Chrome -> tabAudio true
  expect(detectContext(
    { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36', mediaDevices: displayMedia },
    win({}, 1440),
    'https://www.reddit.com/r/headphones',
  )).toEqual({ device: 'desktop', tabAudio: true, referrer: 'reddit.com' })

  // Desktop Firefox with getDisplayMedia -> tabAudio false
  expect(detectContext(
    { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0', mediaDevices: displayMedia },
    win({}, 1440),
    '',
  )).toEqual({ device: 'desktop', tabAudio: false, referrer: 'direct' })

  // Desktop Safari with getDisplayMedia -> tabAudio false
  expect(detectContext(
    { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', mediaDevices: displayMedia },
    win({}, 1440),
    '',
  )).toEqual({ device: 'desktop', tabAudio: false, referrer: 'direct' })

  // Landscape iPadOS (Macintosh UA + multi-touch, wide viewport) -> mobile, tabAudio false
  expect(detectContext(
    { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', mediaDevices: displayMedia, maxTouchPoints: 5 },
    win({}, 1366),
    '',
  )).toEqual({ device: 'mobile', tabAudio: false, referrer: 'direct' })

  // Landscape touch-only tablet via (hover: none) and (pointer: coarse) -> mobile
  expect(detectContext(
    { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0', mediaDevices: displayMedia },
    win({ '(hover: none) and (pointer: coarse)': true, '(pointer: coarse)': true }, 1280),
    '',
  )).toEqual({ device: 'mobile', tabAudio: false, referrer: 'direct' })

  // Desktop Windows touch laptop (hover: hover, pointer: fine, wide screen, maxTouchPoints: 10) -> desktop
  expect(detectContext(
    { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0', mediaDevices: displayMedia, maxTouchPoints: 10 },
    win({}, 1440),
    '',
  )).toEqual({ device: 'desktop', tabAudio: true, referrer: 'direct' })
})

test('client telemetry batcher coalesces counters, respects visibility cooldown, caps seconds, flushes on pagehide, restores on pageshow, and clears on opt-out', () => {
  let clock = 0
  const sent: TelemetryPayload[] = []
  let allowed = true
  let playing = false
  const batcher = createTelemetryBatcher({
    send: payload => {
      expect(validTelemetry(payload)).toBe(true)
      sent.push(payload)
    },
    canSend: () => allowed,
    now: () => clock,
    hidden: false,
    isActive: () => playing,
  })

  const seen: ActivityHistory = {}
  batcher.addVisit(1, 1, 1)
  batcher.setContext({ device: 'desktop', tabAudio: true, referrer: 'reddit.com' })
  batcher.addActivity(activityDelta(seen, '2026-12-22', 'open'))
  batcher.addStage(1) // Sweep
  batcher.addActivity(activityDelta(seen, '2026-12-22', 'see_sweep'))
  batcher.addActivity(activityDelta(seen, '2026-12-22', 'sweep_play', 'start_none'))
  batcher.addActivity(activityDelta(seen, '2026-12-22', 'sweep_play'))
  batcher.addMusic('add:files')
  batcher.addMusic('add:files')

  // Initial flush at 4s sends visit, context, coalesced activity and music in 1 request.
  clock = 4_000
  expect(batcher.flush(true)).toBe(true)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toEqual({
    visit: [1, 1, 1, 4, 1],
    context: { device: 'desktop', tabAudio: true, referrer: 'reddit.com' },
    activity: [
      ['open', 1, 1, 1],
      ['see_sweep', 1, 1, 1],
      ['sweep_play', 2, 1, 1],
      ['start_none', 1, 1, 1],
      ['start_any', 1, 1, 1],
      ['sweep_listen', 2, 1, 1],
    ],
    music: [['add:files', 2]],
  })

  // Rapid alt-tabbing within cooldown with no queued events skips flushing while preserving elapsed seconds.
  clock += 10_000
  batcher.onVisibility(true)
  expect(sent).toHaveLength(1)

  // Return to tab, wait 5s, alt-tab again — still inside 30s cooldown, still skipped.
  clock += 5_000
  batcher.onVisibility(false)
  clock += 5_000
  batcher.onVisibility(true)
  expect(sent).toHaveLength(1)

  // Return to tab and exceed cooldown; hiding now flushes all 15 + 20 = 35 accumulated foreground seconds.
  clock += VISIBILITY_COOLDOWN_MS
  batcher.onVisibility(false)
  clock += 20_000
  batcher.onVisibility(true)
  expect(sent).toHaveLength(2)
  expect(sent[1]).toEqual({ visit: [0, 0, 0, 35, 0] })

  // Long active playback interval is capped at 600s per flush.
  playing = true
  batcher.onVisibility(false)
  clock += 1_200_000
  expect(batcher.flush(true)).toBe(true)
  expect(sent).toHaveLength(3)
  expect(sent[2]).toEqual({ visit: [0, 0, 0, 600, 0] })
  playing = false

  // pagehide flushes immediately even inside the visibility cooldown; returning via pageshow resumes timing.
  clock += 3_000
  batcher.onPageHide()
  expect(sent).toHaveLength(4)
  expect(sent[3]).toEqual({ visit: [0, 0, 0, 3, 0] })

  clock += 60_000
  batcher.onVisibility(false) // simulates pageshow bfcache restore
  clock += 7_000
  expect(batcher.flush(true)).toBe(true)
  expect(sent).toHaveLength(5)
  expect(sent[4]).toEqual({ visit: [0, 0, 0, 7, 0] })

  // Opt-out clears queued events immediately and never flushes them.
  clock += 5_000
  batcher.addActivity(activityDelta(seen, '2026-12-22', 'sweep_noise'))
  batcher.addMusic('play:tab')
  batcher.clear()
  allowed = false
  expect(batcher.flush(true)).toBe(false)
  expect(sent).toHaveLength(5)
})

test('idle visible tabs stop accumulating time and suppress empty periodic flushes until user interacts or audio plays', () => {
  let clock = 0
  let playing = false
  const sent: TelemetryPayload[] = []
  const batcher = createTelemetryBatcher({
    send: payload => sent.push(payload),
    now: () => clock,
    hidden: false,
    isActive: () => playing,
  })

  // Flush initial 4s.
  batcher.addVisit(1, 1, 1)
  clock = 4_000
  expect(batcher.flush(true)).toBe(true)
  expect(sent).toHaveLength(1)

  // Tab sits open and idle for 5 minutes: flushes only the 296s up to idle cutoff, then pauses.
  clock = IDLE_TIMEOUT_MS
  expect(batcher.flush(true)).toBe(true)
  expect(sent).toHaveLength(2)
  expect(sent[1]).toEqual({ visit: [0, 0, 0, 296, 0] })

  // Further 5-minute periodic ticks while still idle do NOT send anything!
  clock += IDLE_TIMEOUT_MS
  expect(batcher.flush(true)).toBe(false)
  clock += IDLE_TIMEOUT_MS
  expect(batcher.flush(true)).toBe(false)
  expect(sent).toHaveLength(2)

  // User returns and clicks after 10 idle minutes -> timing resumes from now (does not count the idle gap).
  batcher.touch()
  clock += 12_000
  expect(batcher.flush(true)).toBe(true)
  expect(sent).toHaveLength(3)
  expect(sent[2]).toEqual({ visit: [0, 0, 0, 12, 0] })

  // While audio is actively playing, periodic flushes continue even without mouse/keyboard input.
  playing = true
  clock += IDLE_TIMEOUT_MS
  expect(batcher.flush(true)).toBe(true)
  expect(sent).toHaveLength(4)
  expect(sent[3]).toEqual({ visit: [0, 0, 0, 300, 0] })
})
