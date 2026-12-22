import { tuningStateHash, validFeedback, validTuning } from '../src/tuningResearch'
import { musicEvents } from '../src/listening'
import { validActivity } from '../src/activity'
import { validTelemetry, validVisitTuple, type TelemetryPayload } from '../src/telemetry'

type PreparedStatement = { run(): Promise<unknown> }
type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> }
type Env = {
  DB: {
    prepare(sql: string): { bind(...values: (string | number | null)[]): PreparedStatement }
    batch(statements: PreparedStatement[]): Promise<unknown>
  }
  VISITS: Limiter
  SUBMISSIONS: Limiter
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

// Legacy single-counter endpoint kept active for open tabs during rollout.
async function count(env: Env, country: string | undefined, counters: unknown) {
  if (!validVisitTuple(counters, 120)) return result(400)
  await visitStatement(env, country, counters).run()
  return result(204)
}

async function ingestTelemetry(env: Env, country: string | undefined, payload: TelemetryPayload) {
  const statements: PreparedStatement[] = []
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

export default {
  async fetch(request: Request & { cf?: { country?: string } }, env: Env) {
    const { pathname, origin } = new URL(request.url)
    const telemetry = pathname === '/api/telemetry'
    const visit = pathname === '/api/visit', music = pathname === '/api/music', feedback = pathname === '/api/feedback'
    const activity = pathname === '/api/activity'
    if (!telemetry && !visit && !music && !activity && !feedback && pathname !== '/api/tuning') return result(404)
    if (request.method !== 'POST') return result(405)
    if (request.headers.get('Origin') !== origin) return result(403)
    if (request.headers.get('Content-Type') !== 'application/json' || request.headers.has('Content-Encoding')) return result(415)
    // Cloudflare supplies Content-Length for fixed-size bodies. Do not buffer unbounded streams.
    const size = Number(request.headers.get('Content-Length'))
    if (!Number.isSafeInteger(size) || size <= 0) return result(411)
    const limit = telemetry ? 4096 : visit || music ? 64 : activity ? 160 : feedback ? 8192 : 131072
    if (size > limit) return result(413)
    // This key is only used for Cloudflare's short-lived abuse limit, never written to D1.
    const limiter = telemetry || visit || music || activity ? env.VISITS : env.SUBMISSIONS
    try {
      if (!(await limiter.limit({ key: request.headers.get('CF-Connecting-IP') || 'local' })).success) return result(429)
    } catch { return result(503) }
    let body: unknown
    try { body = await request.json() } catch { return result(400) }
    try {
      if (telemetry) {
        if (!validTelemetry(body)) return result(400)
        return await ingestTelemetry(env, request.cf?.country, body)
      }
      if (visit) return await count(env, request.cf?.country, body)
      if (activity) {
        if (!validActivity(body)) return result(400)
        // Apply the action and its rollups atomically, retaining only daily sums.
        await env.DB.prepare(`INSERT INTO activity (event,actions,browsers,firsts)
          SELECT value->>0, 1, (value->>1)>0, (value->>1)=2 FROM json_each(?) WHERE true
          ON CONFLICT(day,event) DO UPDATE SET actions=actions+1,
            browsers=browsers+excluded.browsers, firsts=firsts+excluded.firsts`)
          .bind(JSON.stringify(body)).run()
        return result(204)
      }
      if (music) {
        if (typeof body !== 'string' || !musicEvents.has(body)) return result(400)
        await env.DB.prepare(`INSERT INTO music_usage (event,total) VALUES (?,1)
          ON CONFLICT(day,event) DO UPDATE SET total=total+1`).bind(body).run()
        return result(204)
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
