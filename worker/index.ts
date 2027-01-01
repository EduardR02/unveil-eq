import { tuningStateHash, validFeedback, validTuning } from '../src/tuningResearch'
import { validTelemetry, type TelemetryPayload } from '../src/telemetry'
import { reloadScript } from '../src/outdated'
import { network } from './browser'
import { eqRoute, handleEQs, type Database, type Statement } from './eqs'
import { eqPage, type Assets } from './page'

type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> }
type Env = {
  DB: Database
  VISITS: Limiter
  SUBMISSIONS: Limiter
  ASSETS: Assets
  TURNSTILE_SECRET?: string // Publishing needs a Turnstile token once this is set.
}

const result = (status: number) => new Response(null, { status })

function visitStatement(env: Env, country: string | undefined, counters: [number, number, number, number, number]) {
  const [browser, visit, view, seconds, stages] = counters
  const region = country && /^[A-Z]{2}$/.test(country) ? country : 'XX'
  return env.DB.prepare(`INSERT INTO traffic (country,browsers,visits,views,seconds,sweep,balance,fine_tune,compare,export)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(day,country) DO UPDATE SET
    browsers=browsers+excluded.browsers, visits=visits+excluded.visits, views=views+excluded.views,
    seconds=seconds+excluded.seconds, sweep=sweep+excluded.sweep, balance=balance+excluded.balance,
    fine_tune=fine_tune+excluded.fine_tune, compare=compare+excluded.compare, export=export+excluded.export`)
    .bind(region, browser, visit, view, seconds, stages & 1, stages >> 1 & 1, stages >> 2 & 1, stages >> 3 & 1, stages >> 4 & 1)
}

async function ingestTelemetry(env: Env, country: string | undefined, payload: TelemetryPayload) {
  const statements: Statement[] = []
  if (payload.visit) {
    statements.push(visitStatement(env, country, payload.visit))
    if (payload.context && payload.visit[1] > 0) {
      const [browsers, visits] = payload.visit
      const { device, tabAudio, referrer } = payload.context
      statements.push(env.DB.prepare(`INSERT INTO device_daily (device,tab_audio,visits,browsers) VALUES (?,?,?,?)
        ON CONFLICT(day,device,tab_audio) DO UPDATE SET
          visits=visits+excluded.visits, browsers=browsers+excluded.browsers`)
        .bind(device, tabAudio ? 1 : 0, visits, browsers))
      statements.push(env.DB.prepare(`INSERT INTO referrer_daily (host,visits,browsers) VALUES (?,?,?)
        ON CONFLICT(day,host) DO UPDATE SET
          visits=visits+excluded.visits, browsers=browsers+excluded.browsers`)
        .bind(referrer, visits, browsers))
    }
  }
  if (payload.activity) {
    statements.push(env.DB.prepare(`INSERT INTO activity (event,actions,browsers,firsts)
      SELECT value->>0, value->>1, value->>2, value->>3 FROM json_each(?) WHERE true
      ON CONFLICT(day,event) DO UPDATE SET
        actions=actions+excluded.actions,
        browsers=browsers+excluded.browsers,
        firsts=firsts+excluded.firsts`)
      .bind(JSON.stringify(payload.activity)))
  }
  if (payload.music) {
    statements.push(env.DB.prepare(`INSERT INTO music_usage (event,total)
      SELECT value->>0, value->>1 FROM json_each(?) WHERE true
      ON CONFLICT(day,event) DO UPDATE SET total=total+excluded.total`)
      .bind(JSON.stringify(payload.music)))
  }
  await env.DB.batch(statements)
  return result(204)
}

function refuseBody(request: Request, origin: string, limit: number) {
  if (request.headers.get('Origin') !== origin) return result(403)
  if (request.headers.get('Content-Type') !== 'application/json' || request.headers.has('Content-Encoding')) return result(415)
  // Cloudflare supplies Content-Length for fixed-size bodies. Do not buffer unbounded streams.
  const size = Number(request.headers.get('Content-Length'))
  if (!Number.isSafeInteger(size) || size <= 0) return result(411)
  return size > limit ? result(413) : null
}

async function overLimit(request: Request, limiter: Limiter, purpose = '') {
  // This key is only used for Cloudflare's short-lived abuse limit, never written to D1.
  try {
    return (await limiter.limit({ key: purpose + network(request.headers.get('CF-Connecting-IP') || 'local') })).success ? null : result(429)
  } catch { return result(503) }
}

async function passesTurnstile(secret: string, body: unknown) {
  const token = (body as { turnstile?: unknown } | null)?.turnstile
  if (typeof token !== 'string' || !token || token.length > 2048) return false
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', body: new URLSearchParams({ secret, response: token }), signal: AbortSignal.timeout(10000),
  })
  return (await response.json() as { success?: unknown }).success === true
}

async function sharedEQs(request: Request, env: Env, pathname: string, origin: string) {
  const route = eqRoute(request.method, pathname)
  if (typeof route === 'number') return result(route)
  const { action } = route, hasBody = action === 'publish' || action === 'like'
  // The other writes take no body, and anything sent is never read.
  const refused = (hasBody ? refuseBody(request, origin, action === 'publish' ? 32768 : 1024)
    : request.method !== 'GET' && request.headers.get('Origin') !== origin ? result(403) : null)
    ?? await overLimit(request, action === 'publish' ? env.SUBMISSIONS : env.VISITS)
  if (refused) return refused
  let body: unknown
  if (hasBody) try { body = await request.json() } catch { return result(400) }
  try {
    if (action === 'publish' && env.TURNSTILE_SECRET && !await passesTurnstile(env.TURNSTILE_SECRET, body)) {
      return Response.json({ error: 'turnstile' }, { status: 422 })
    }
    return await handleEQs(request, env.DB, route, () => overLimit(request, env.SUBMISSIONS, 'new '), body)
  } catch { return result(500) }
}

export default {
  async fetch(request: Request & { cf?: { country?: string } }, env: Env) {
    const { pathname, origin } = new URL(request.url)
    if (pathname === '/api/eqs' || pathname.startsWith('/api/eqs/')) {
      const response = await sharedEQs(request, env, pathname, origin)
      if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'no-store')
      return response
    }
    if (pathname.startsWith('/eq/')) {
      return request.method === 'GET' || request.method === 'HEAD' ? eqPage(request, env.DB, env.ASSETS) : result(405)
    }
    // The page is from an earlier release. Anything but a working script would leave it blank.
    if (/^\/main-\w+\.js$/.test(pathname)) {
      return new Response(reloadScript, { headers: { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' } })
    }
    const telemetry = pathname === '/api/telemetry', feedback = pathname === '/api/feedback'
    if (!telemetry && !feedback && pathname !== '/api/tuning') return result(404)
    if (request.method !== 'POST') return result(405)
    const refused = refuseBody(request, origin, telemetry ? 4096 : feedback ? 8192 : 131072)
      ?? await overLimit(request, telemetry ? env.VISITS : env.SUBMISSIONS)
    if (refused) return refused
    let body: unknown
    try { body = await request.json() } catch { return result(400) }
    try {
      if (telemetry) {
        if (!validTelemetry(body)) return result(400)
        return await ingestTelemetry(env, request.cf?.country, body)
      }
      if (feedback) {
        if (!validFeedback(body)) return result(400)
        await env.DB.prepare(`INSERT INTO feedback (tuning_ref, session_id, stock, previous_eq, comment) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(tuning_ref) DO NOTHING`)
          .bind(body.tuningRef, body.sessionId ?? null, body.stock, body.previousEQ, body.comment.trim()).run()
        return result(204)
      }
      if (!validTuning(body)) return result(400)
      let fine = 0, ties = 0
      for (const choice of body.choices) {
        if (choice.fineTune) fine++
        if (choice.value === null) ties++
      }
      const sessionId = body.version === 4 ? body.sessionId : null
      const stateHash = await tuningStateHash(body)
      await env.DB.prepare('INSERT OR IGNORE INTO tunings (data, fine_tunes, ties, session_id, state_hash) VALUES (?, ?, ?, ?, ?)')
        .bind(JSON.stringify(body), fine, ties, sessionId, stateHash).run()
      return result(204)
    } catch { return result(500) }
  }
}
