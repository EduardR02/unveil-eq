import { validFeedback, validTuning } from '../src/tuningResearch'
import { musicEvents } from '../src/listening'
import { validActivity } from '../src/activity'

type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> }
type Env = {
  DB: { prepare(sql: string): { bind(...values: (string | number | null)[]): { run(): Promise<unknown> } } }
  VISITS: Limiter
  SUBMISSIONS: Limiter
}

const result = (status: number) => new Response(null, { status })

// Only counters are persisted. Stage bits mean first entry within a page load.
async function count(env: Env, country: string | undefined, counters: unknown) {
  if (!Array.isArray(counters) || counters.length !== 5 || !counters.every(n => Number.isInteger(n) && n >= 0)) return result(400)
  const [browser, visit, view, seconds, stages] = counters
  if (browser > visit || visit > view || view > 1 || seconds > 120 || stages > 31 || !(view || seconds || stages)) return result(400)
  const region = country && /^[A-Z]{2}$/.test(country) ? country : 'XX'
  await env.DB.prepare(`INSERT INTO traffic (country,browsers,visits,views,seconds,sweep,balance,fine_tune,compare,export)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(day,country) DO UPDATE SET
    browsers=browsers+excluded.browsers, visits=visits+excluded.visits, views=views+excluded.views,
    seconds=seconds+excluded.seconds, sweep=sweep+excluded.sweep, balance=balance+excluded.balance,
    fine_tune=fine_tune+excluded.fine_tune, compare=compare+excluded.compare, export=export+excluded.export`)
    .bind(region, browser, visit, view, seconds, stages & 1, stages >> 1 & 1, stages >> 2 & 1, stages >> 3 & 1, stages >> 4 & 1).run()
  return result(204)
}

export default {
  async fetch(request: Request & { cf?: { country?: string } }, env: Env) {
    const { pathname, origin } = new URL(request.url)
    const visit = pathname === '/api/visit', music = pathname === '/api/music', feedback = pathname === '/api/feedback'
    const activity = pathname === '/api/activity'
    if (!visit && !music && !activity && !feedback && pathname !== '/api/tuning') return result(404)
    if (request.method !== 'POST') return result(405)
    if (request.headers.get('Origin') !== origin) return result(403)
    if (request.headers.get('Content-Type') !== 'application/json' || request.headers.has('Content-Encoding')) return result(415)
    // Cloudflare supplies Content-Length for fixed-size bodies. Do not buffer unbounded streams.
    const size = Number(request.headers.get('Content-Length'))
    if (!Number.isSafeInteger(size) || size <= 0) return result(411)
    if (size > (visit || music ? 64 : activity ? 160 : feedback ? 8192 : 131072)) return result(413)
    // This key is only used for Cloudflare's short-lived abuse limit, never written to D1.
    const limiter = visit || music || activity ? env.VISITS : env.SUBMISSIONS
    try {
      if (!(await limiter.limit({ key: request.headers.get('CF-Connecting-IP') || 'local' })).success) return result(429)
    } catch { return result(503) }
    let body: unknown
    try { body = await request.json() } catch { return result(400) }
    try {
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
        await env.DB.prepare(`INSERT INTO feedback (tuning_ref, stock, previous_eq, comment) VALUES (?, ?, ?, ?)
          ON CONFLICT(tuning_ref) DO NOTHING`).bind(body.tuningRef, body.stock, body.previousEQ, body.comment.trim()).run()
        return result(204)
      }
      if (!validTuning(body)) return result(400)
      let fine = 0, ties = 0
      for (const choice of body.choices) {
        if (choice.fineTune) fine++
        if (choice.value === null) ties++
      }
      await env.DB.prepare('INSERT OR IGNORE INTO tunings (data, fine_tunes, ties) VALUES (?, ?, ?)').bind(JSON.stringify(body), fine, ties).run()
      return result(204)
    } catch { return result(500) }
  }
}
