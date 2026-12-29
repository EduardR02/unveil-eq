import { eqPath, linkedEQ, mainOrigin } from '../src/eqLink'
import type { Database } from './eqs'

export type Assets = { fetch(request: Request): Promise<Response> }

type Element = {
  setAttribute(name: string, value: string): void
  setInnerContent(text: string): void
  append(html: string, options: { html: true }): void
}
declare class HTMLRewriter {
  on(selector: string, handlers: { element(element: Element): void }): this
  transform(response: Response): Response
}

// Cloudflare adds public/_headers to files, but doesn't promise to for pages that a Worker changes.
export const pageHeaders = {
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; font-src 'self' data:; connect-src 'self' https://raw.githubusercontent.com https://itunes.apple.com https://audio-ssl.itunes.apple.com; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
}

// The app itself, with a title and description for link previews. It loads the EQ on its own.
export async function eqPage(request: Request, db: Database, assets: Assets) {
  const { origin, pathname } = new URL(request.url), id = linkedEQ(pathname)
  let eq: { name: string; model: string } | null | undefined
  try {
    eq = id ? await db.prepare('SELECT name, model FROM shared_eqs WHERE id = ? AND hidden <> 1').bind(id).first<{ name: string; model: string }>() : null
  } catch { /* The app still works without a preview. */ }

  const page = await assets.fetch(new Request(`${origin}/`))
  const headers = new Headers(page.headers)
  for (const name of ['ETag', 'Last-Modified', 'Content-Length']) headers.delete(name)
  for (const [name, value] of Object.entries(pageHeaders)) if (!headers.has(name)) headers.set(name, value)
  headers.set('Cache-Control', 'no-cache')

  // Names are written by strangers, so keep them out of search results.
  const rewriter = new HTMLRewriter().on('head', { element: head => head.append('<meta name="robots" content="noindex" />', { html: true }) })
  if (id && eq) {
    const title = `${eq.name} · ${eq.model}`, url = mainOrigin(origin) + eqPath(id, eq.name)
    // Attributes only have their quotes escaped.
    const set = (selector: string, attribute: string, value: string) =>
      rewriter.on(selector, { element: tag => tag.setAttribute(attribute, value.replaceAll('&', '&amp;')) })
    rewriter.on('title', { element: tag => tag.setInnerContent(title) })
    set('meta[property="og:title"]', 'content', title)
    for (const name of ['name="description"', 'property="og:description"']) {
      set(`meta[${name}]`, 'content', `An EQ for the ${eq.model}. Try it with your own music.`)
    }
    set('meta[property="og:url"]', 'content', url)
    set('link[rel="canonical"]', 'href', url)
  }
  return rewriter.transform(new Response(page.body, { status: eq === null ? 404 : page.status, headers }))
}
