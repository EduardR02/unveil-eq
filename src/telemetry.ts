import { validBatchedActivity, type BatchedActivity } from './activity'
import { musicEvents } from './listening'

export type TelemetryContext = {
  device: 'mobile' | 'desktop'
  tabAudio: boolean
  referrer: string
}

export type TelemetryPayload = {
  visit?: [number, number, number, number, number]
  activity?: BatchedActivity[]
  music?: [string, number][]
  context?: TelemetryContext
}

const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const tld = '(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59}[a-z0-9])'
const validHost = new RegExp(`^(?:${label}\\.)+${tld}$`)
const localTlds = new Set(['local', 'localhost', 'internal', 'lan'])
const allowedKeys = new Set(['visit', 'activity', 'music', 'context'])

export function validReferrer(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 128) return false
  if (value === 'direct') return true
  if (!validHost.test(value)) return false
  const last = value.slice(value.lastIndexOf('.') + 1)
  return !localTlds.has(last)
}

export function normalizeReferrer(raw: string, currentOrigin: string): string {
  if (!raw) return 'direct'
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'direct'
    if (currentOrigin && url.origin === currentOrigin) return 'direct'
    const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
    return validReferrer(host) ? host : 'direct'
  } catch {
    return 'direct'
  }
}

export function validVisitTuple(counters: unknown, maxSeconds: number): counters is [number, number, number, number, number] {
  if (!Array.isArray(counters) || counters.length !== 5 || !counters.every(n => Number.isInteger(n) && n >= 0)) return false
  const [browser, visit, view, seconds, stages] = counters
  return browser <= visit && visit <= view && view <= 1 && seconds <= maxSeconds && stages <= 31 && !!(view || seconds || stages)
}

function validContext(value: unknown): value is TelemetryContext {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== 3 || !Object.hasOwn(value, 'device') || !Object.hasOwn(value, 'tabAudio') || !Object.hasOwn(value, 'referrer')) {
    return false
  }
  const { device, tabAudio, referrer } = value as Record<string, unknown>
  return (device === 'mobile' || device === 'desktop') && typeof tabAudio === 'boolean' && validReferrer(referrer)
}

function validBatchedMusic(value: unknown): value is [string, number][] {
  if (!Array.isArray(value) || !value.length || value.length > musicEvents.size) return false
  const used = new Set<string>()
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || !musicEvents.has(row[0]) || used.has(row[0])) return false
    if (!Number.isInteger(row[1]) || row[1] < 1 || row[1] > 1000) return false
    used.add(row[0])
  }
  return true
}

export function validTelemetry(value: unknown): value is TelemetryPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (!keys.length || !keys.every(k => allowedKeys.has(k))) return false
  const payload = value as Record<string, unknown>
  const hasVisit = Object.hasOwn(payload, 'visit')
  const hasActivity = Object.hasOwn(payload, 'activity')
  const hasMusic = Object.hasOwn(payload, 'music')
  const hasContext = Object.hasOwn(payload, 'context')
  if (!hasVisit && !hasActivity && !hasMusic) return false
  if (hasVisit && !validVisitTuple(payload.visit, 600)) return false
  if (hasContext && (!hasVisit || !validContext(payload.context))) return false
  if (hasActivity && !validBatchedActivity(payload.activity)) return false
  if (hasMusic && !validBatchedMusic(payload.music)) return false
  return true
}
