import { afterEach, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { fileNumbers } from '../src/listening'
import { SongChoice } from '../src/SongChoice'
import { isPreview, loadPreview, parseSongs, previewIndex, searchPath, SongList, songSearch, type Song } from '../src/SongSearch'

const audio = 'https://audio-ssl.itunes.apple.com/itunes-assets/a.m4a'
const result = { kind: 'song', trackId: 7, trackName: 'Sorry', artistName: 'Justin Bieber', previewUrl: audio, trackViewUrl: 'https://music.apple.com/us/album/sorry/1?i=7' }
const song: Song = { id: 7, title: 'Sorry', artist: 'Justin Bieber', url: result.trackViewUrl }
const chrome = {
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  mediaDevices: { getDisplayMedia() {} } as unknown as MediaDevices,
}
const signal = new AbortController().signal

const realFetch = globalThis.fetch, realNavigator = globalThis.navigator
afterEach(() => {
  globalThis.fetch = realFetch
  Object.defineProperty(globalThis, 'navigator', { value: realNavigator, configurable: true, writable: true })
})
function answer(reply: (url: string) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return reply(url) }) as unknown as typeof fetch
  return calls
}

test('previews are open where a tab can’t be shared, and one link away where it can', () => {
  const choice = (previewing = false) => renderToStaticMarkup(
    <SongChoice playing={false} add={() => {}} addPreview={async () => {}} previewing={previewing} captureTab={() => {}} />)
  for (const userAgent of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15']) {
    Object.defineProperty(globalThis, 'navigator', { value: { ...chrome, userAgent }, configurable: true, writable: true })
    const search = choice()
    expect(search).toContain('type="search"')
    expect(search).toContain('Previews provided courtesy of iTunes')
    expect(search).toContain('https://music.apple.com/us/song/1440829610')
    expect(search).toContain('Choose music files')
    expect(search).not.toContain('Or search 30-second previews')
    expect(search).not.toContain('youtube.com/watch')
  }

  Object.defineProperty(globalThis, 'navigator', { value: chrome, configurable: true, writable: true })
  const tab = choice()
  expect(tab).toContain('Listen from a tab')
  expect(tab).toContain('Or search 30-second previews')
  expect(tab).toContain('youtube.com/watch')
  expect(tab).not.toContain('type="search"')
  // Someone already listening to previews comes back to them.
  const back = choice(true)
  expect(back).toContain('Listen from a tab')
  expect(back).toContain('type="search"')
  expect(back).not.toContain('youtube.com/watch')
})

test('results keep songs with a preview from Apple and drop repeats', () => {
  expect(parseSongs({ results: [
    result, { ...result, trackId: 8 }, null, { ...result, trackName: 'No preview', previewUrl: undefined },
    { ...result, trackName: 'Elsewhere', previewUrl: 'https://example.com/a.m4a' },
    { ...result, trackName: 'Bad link', trackViewUrl: 'javascript:alert(1)' }, { ...result, kind: 'music-video' },
  ] })).toEqual([{ ...song, preview: audio }])
  expect(parseSongs({ results: [] })).toEqual([])
  expect(() => parseSongs({ errorMessage: 'no' })).toThrow()
})

test('searches leave out media=music, which iPhones can’t follow', () => {
  const params = new URLSearchParams(searchPath('AC/DC & friends').split('?')[1])
  expect(params.get('term')).toBe('AC/DC & friends')
  expect(params.get('entity')).toBe('song')
  expect(params.has('media')).toBe(false)
})

test('old songs stay while the next search runs, and go when the field is emptied', async () => {
  const calls = answer(() => Response.json({ results: [result] }))
  let visible: Song[] | 'failed' | null = null, waiting = false
  const search = songSearch(value => { visible = value }, value => { waiting = value })
  search.change('Sorry')
  expect(waiting).toBe(true)
  await search.submit()
  expect(waiting).toBe(false)
  expect(visible).toEqual([{ ...song, preview: audio }])
  search.change('Justin')
  expect(waiting).toBe(true)
  expect(visible).toEqual([{ ...song, preview: audio }])
  const pending = search.submit()
  search.change('   ')
  expect(calls[1].init?.signal?.aborted).toBe(true)
  expect(waiting).toBe(false)
  await pending
  await search.submit()
  expect(visible).toBeNull()
  expect(calls).toHaveLength(2)
})

test('retained rows cannot play or navigate during debounce or while fetching', async () => {
  answer(() => Response.json({ results: [result] }))
  let results: Song[] | null = null, waiting = false
  const search = songSearch(value => { results = Array.isArray(value) ? value : null }, value => { waiting = value })
  const list = () => renderToStaticMarkup(<SongList results={results} waiting={waiting} preview={null} load={() => {}} />)
  function inactive() {
    const html = list()
    expect(html).toMatch(/<ol [^>]*inert/)
    expect(html).toMatch(/<button [^>]*disabled/)
    expect(html).not.toContain('href=')
    return html
  }

  search.change('Sorry')
  inactive()
  await search.submit()
  expect(list()).toContain(`href="${song.url}"`)
  search.change('Justin')
  expect(inactive()).toContain(song.title)
  const pending = search.submit()
  expect(inactive()).toContain(song.title)
  await pending
  expect(list()).not.toMatch(/disabled|inert/)
  expect(list()).toContain(`href="${song.url}"`)
  search.change('')
  expect(list()).toContain('href="https://music.apple.com/us/song/')
})

test('a queued play action cannot start a stale preview, but current results allow retries', async () => {
  answer(() => Response.json({ results: [result] }))
  let attempts = 0, state: string | undefined
  const search = songSearch(() => {}, undefined, preview => { state = preview?.state })
  const play = () => search.load(song, async () => {
    if (++attempts === 1) throw new Error('download failed')
  })
  search.change('Sorry')
  await play()
  const pending = search.submit()
  await Promise.all([play(), pending])
  expect(attempts).toBe(0)
  await play()
  expect(state).toBe('failed')
  await play()
  expect(attempts).toBe(2)
  expect(state).toBeUndefined()
})

test('an older response cannot replace a newer search even if the network ignores cancellation', async () => {
  const late = Promise.withResolvers<Response>()
  const calls = answer(url => url.includes('term=old') ? late.promise : Response.json({ results: [result] }))
  let visible: Song[] | 'failed' | null = null
  const search = songSearch(value => { visible = value })
  search.change('old')
  const first = search.submit()
  search.change('new')
  expect(calls[0].init?.signal?.aborted).toBe(true)
  await search.submit()
  late.resolve(Response.json({ results: [] }))
  await first
  expect(visible).toEqual([{ ...song, preview: audio }])
})

test('editing or clearing a query cancels its preview, but whitespace and repeated Enter do not', async () => {
  answer(() => Response.json({ results: [result] }))
  let state: string | undefined
  const search = songSearch(() => {}, undefined, preview => { state = preview?.state })
  const requests: AbortSignal[] = []
  const late = Promise.withResolvers<void>()
  const load = () => search.load(song, (_, signal) => { requests.push(signal); return late.promise })

  search.change('Sorry')
  await search.submit()
  const first = load()
  search.change(' Sorry ')
  await search.submit()
  expect(requests[0].aborted).toBe(false)
  expect(state).toBe('loading')
  search.change('Justin')
  expect(requests[0].aborted).toBe(true)
  expect(state).toBeUndefined()
  await search.submit()
  const second = load()
  search.change(' ')
  expect(requests[1].aborted).toBe(true)
  late.reject(new Error('late download failure'))
  await Promise.all([first, second])
  expect(state).toBeUndefined()
})

test('retrying a failed search cancels a pick, and late previews cannot clear a newer selection', async () => {
  answer(() => new Response('', { status: 503 }))
  let state: string | undefined
  const search = songSearch(() => {}, undefined, preview => { state = preview?.state })
  search.change('Sorry')
  await search.submit()

  const requests: AbortSignal[] = []
  const late = Promise.withResolvers<void>()
  const pick = () => search.load(song, (_, signal) => { requests.push(signal); return late.promise })
  const first = pick()
  await search.submit()
  expect(requests[0].aborted).toBe(true)
  const second = pick()
  const latest = Promise.withResolvers<void>()
  const third = search.load(song, (_, signal) => { requests.push(signal); return latest.promise })
  expect(requests[1].aborted).toBe(true)
  late.resolve()
  await Promise.all([first, second])
  expect(state).toBe('loading')
  search.cancel()
  expect(requests[2].aborted).toBe(true)
  latest.resolve()
  await third
})

test('Enter and automatic submission share pending and completed searches but allow retries after failure', async () => {
  let fail = true
  const calls = answer(() => fail ? new Response('', { status: 503 }) : Response.json({ results: [] }))
  let visible: Song[] | 'failed' | null = null
  const search = songSearch(value => { visible = value })
  search.change('  Sorry')
  await Promise.all([search.submit(), search.submit()])
  expect(calls).toHaveLength(1)
  expect(visible).toBe('failed')
  fail = false
  await search.submit()
  search.change('Sorry ')
  await search.submit()
  expect(visible).toEqual([])
  expect(calls).toHaveLength(2)
})

test('closing search discards an outstanding answer', async () => {
  const calls = answer(() => Response.json({ results: [result] }))
  let visible: Song[] | 'failed' | null = null
  const search = songSearch(value => { visible = value })
  search.change('Sorry')
  const pending = search.submit()
  search.cancel()
  await pending
  expect(calls[0].init?.signal?.aborted).toBe(true)
  expect(visible).toBeNull()
})

test('a preview comes straight from Apple, uncached, and is recognized when loaded again', async () => {
  const calls = answer(url => url === audio ? new Response(new Uint8Array(9)) : Response.json({ results: [result] }))
  const file = await loadPreview(song, signal), again = await loadPreview({ ...song, preview: audio }, signal)
  expect(calls.map(({ url }) => url)).toEqual(['https://itunes.apple.com/lookup?id=7', audio, audio])
  expect(calls[1].init?.cache).toBe('no-store')
  expect(file.name).toBe('Sorry · Justin Bieber')
  expect(file.size).toBe(9)
  expect([isPreview(file), isPreview(new File([], file.name))]).toEqual([true, false])
  const number = fileNumbers([])
  expect(number(again)).toBe(number(file))
})

test('featured fallback skips covers and variants and uses the matching release’s identity', async () => {
  const other = { ...result, previewUrl: `${audio}?wrong` }
  const release = { ...result, trackId: 99, trackName: 'SORRY' }
  const calls = answer(url => url === audio ? new Response('x') : Response.json({ results: url.includes('lookup') ? [] : [
    { ...other, artistName: 'Cover band' }, { ...other, trackName: 'Sorry (Live)' }, release,
  ] }))
  const file = await loadPreview(song, signal)
  expect(calls.map(call => call.url).slice(2)).toEqual([audio])
  expect(file.lastModified).toBe(release.trackId)
  expect(file.name).toBe('Sorry · Justin Bieber')
  const fromSearch = { ...song, title: '  SORRY', artist: 'Justin Bieber ', id: release.trackId }
  const local = new File([], file.name, { lastModified: release.trackId })
  expect(previewIndex([local, file], fromSearch)).toBe(1)
  expect(previewIndex([file], song, release.trackId)).toBe(0)
  expect(previewIndex([file], { ...fromSearch, title: 'Sorry (Live)' })).toBe(-1)
  expect(previewIndex([file], song)).toBe(-1)
})

test('a reassigned ID and unrelated search hits do not download another song', async () => {
  const calls = answer(url => Response.json({ results: url.includes('lookup')
    ? [{ ...result, trackName: 'Another song' }]
    : [{ ...result, artistName: 'Another artist' }, { ...result, trackName: 'Sorry (Remix)' }] }))
  await expect(loadPreview(song, signal)).rejects.toThrow('No preview')
  expect(calls.map(call => new URL(call.url).pathname)).toEqual(['/lookup', '/search'])
})

test('a missing track ID falls back to search, and failures are reported', async () => {
  const calls = answer(url => url === audio ? new Response('x') : Response.json({ results: url.includes('lookup') ? [] : [result] }))
  await loadPreview(song, signal)
  expect(calls[1].url).toContain('/search?entity=song')
  answer(() => Response.json({ results: [] }))
  await expect(loadPreview(song, signal)).rejects.toThrow()
  answer(() => new Response('', { status: 403 }))
  await expect(loadPreview(song, signal)).rejects.toThrow()
})
