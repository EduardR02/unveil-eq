import { expect, test } from 'bun:test'
import { activityDelta, type ActivityHistory } from '../src/activity'
import { normalizeReferrer, validTelemetry, type TelemetryPayload } from '../src/telemetry'
import { createTelemetryBatcher, detectContext, VISIBILITY_COOLDOWN_MS } from '../src/traffic'

test('normalizeReferrer extracts clean public hostnames and collapses private, invalid or same-origin URLs to direct', () => {
  const origin = 'https://unveil-eq.lightconelabs.workers.dev'
  expect(normalizeReferrer('', origin)).toBe('direct')
  expect(normalizeReferrer('not a url', origin)).toBe('direct')
  expect(normalizeReferrer(`${origin}/sweep`, origin)).toBe('direct')
  expect(normalizeReferrer('http://localhost:5173/', origin)).toBe('direct')
  expect(normalizeReferrer('file:///C:/Users/me/index.html', origin)).toBe('direct')
  expect(normalizeReferrer('https://www.Reddit.com/r/headphones/comments/xyz?foo=bar', origin)).toBe('reddit.com')
  expect(normalizeReferrer('https://news.ycombinator.com/item?id=123', origin)).toBe('news.ycombinator.com')
  expect(normalizeReferrer('https://WWW.YouTube.com./watch?v=123', origin)).toBe('youtube.com')
})

test('detectContext classifies desktop/mobile and tabAudio without leaking full UA strings', () => {
  const desktop = detectContext(
    { userAgent: 'Mozilla/5.0 Chrome/130.0', mediaDevices: { getDisplayMedia: async () => ({} as MediaStream) } as MediaDevices },
    { matchMedia: () => ({ matches: false }) as MediaQueryList, innerWidth: 1440, location: { origin: 'https://unveil.example' } as Location },
    'https://www.reddit.com/r/headphones',
  )
  expect(desktop).toEqual({ device: 'desktop', tabAudio: true, referrer: 'reddit.com' })

  const mobile = detectContext(
    { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', mediaDevices: { getDisplayMedia: async () => ({} as MediaStream) } as MediaDevices },
    { matchMedia: () => ({ matches: true }) as MediaQueryList, innerWidth: 390, location: { origin: 'https://unveil.example' } as Location },
    '',
  )
  expect(mobile).toEqual({ device: 'mobile', tabAudio: false, referrer: 'direct' })

  const coarseTouch = detectContext(
    { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', mediaDevices: undefined as unknown as MediaDevices },
    { matchMedia: () => ({ matches: true }) as MediaQueryList, innerWidth: 800, location: { origin: 'https://unveil.example' } as Location },
    'https://unveil.example/',
  )
  expect(coarseTouch).toEqual({ device: 'mobile', tabAudio: false, referrer: 'direct' })
})

test('client telemetry batcher coalesces counters, respects visibility cooldown, caps seconds, flushes on pagehide, and clears on opt-out', () => {
  let clock = 0
  const sent: TelemetryPayload[] = []
  let allowed = true
  const batcher = createTelemetryBatcher({
    send: payload => {
      expect(validTelemetry(payload)).toBe(true)
      sent.push(payload)
    },
    canSend: () => allowed,
    now: () => clock,
    hidden: false,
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

  // Long foreground interval is capped at 600s per flush.
  batcher.onVisibility(false)
  clock += 1_200_000
  expect(batcher.flush(true)).toBe(true)
  expect(sent).toHaveLength(3)
  expect(sent[2]).toEqual({ visit: [0, 0, 0, 600, 0] })

  // pagehide flushes immediately even inside the visibility cooldown.
  clock += 3_000
  batcher.onPageHide()
  expect(sent).toHaveLength(4)
  expect(sent[3]).toEqual({ visit: [0, 0, 0, 3, 0] })

  // Opt-out clears queued events immediately and never flushes them.
  batcher.onVisibility(false)
  clock += 5_000
  batcher.addActivity(activityDelta(seen, '2026-12-22', 'sweep_noise'))
  batcher.addMusic('play:tab')
  batcher.clear()
  allowed = false
  expect(batcher.flush(true)).toBe(false)
  expect(sent).toHaveLength(4)
})
