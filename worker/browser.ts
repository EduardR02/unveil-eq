import type { Database } from './eqs'

// A browser is a random value in a cookie, signed so that a script can't make them up.
// Only its hash is stored, so the database can't be used to act as someone.
export type Browser = { hash: string; cookie: string }

const cookie = /(?:^|;\s*)eq_browser=([0-9a-f]{32})\.([0-9a-f]{64})(?:;|$)/
const hex = (bytes: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
const unhex = (text: string) => Uint8Array.from(text.match(/../g)!, byte => parseInt(byte, 16))
const encode = (text: string) => new TextEncoder().encode(text)

// Keep the key, not a promise for it. A Worker can't wait for another request's query.
const keys = new WeakMap<Database, CryptoKey>()
async function signingKey(db: Database) {
  let key = keys.get(db)
  if (!key) {
    const row = await db.prepare('SELECT key FROM shared_key').bind().first<{ key: string }>()
    key = await crypto.subtle.importKey('raw', unhex(row!.key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
    keys.set(db, key)
  }
  return key
}

async function browser(token: string, signature: string): Promise<Browser> {
  return {
    hash: hex(await crypto.subtle.digest('SHA-256', encode(token))),
    // Sent with every write, so it only expires for people who stay away.
    cookie: `eq_browser=${token}.${signature}; Path=/api; Max-Age=${400 * 86400}; HttpOnly; Secure; SameSite=Strict`,
  }
}

// Null without a cookie, or with one that isn't ours.
export async function knownBrowser(db: Database, request: Request) {
  const match = cookie.exec(request.headers.get('Cookie') ?? '')
  if (!match) return null
  const [, token, signature] = match
  return await crypto.subtle.verify('HMAC', await signingKey(db), unhex(signature), encode(token)) ? browser(token, signature) : null
}

export async function newBrowser(db: Database) {
  const token = hex(crypto.getRandomValues(new Uint8Array(16)))
  return browser(token, hex(await crypto.subtle.sign('HMAC', await signingKey(db), encode(token))))
}

// One household can have a whole /64 of IPv6 addresses, so count it as one.
export function network(ip: string) {
  if (!ip.includes(':')) return ip
  const [start, end] = ip.split('::').map(part => part.split(':').filter(Boolean))
  return [...start, ...Array<string>(end ? 8 - start.length - end.length : 0).fill('0'), ...end ?? []].slice(0, 4).join(':')
}
