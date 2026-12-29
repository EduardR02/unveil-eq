import { useLayoutEffect, useRef, useState } from 'react'
import { picks } from './listening'
import { Icon } from './ui'

// Set to false to remove song search everywhere.
export const songSearchOn: boolean = true

export type Song = { id: number; title: string; artist: string; url: string; preview?: string }
export type AddPreview = (song: Song, signal: AbortSignal) => Promise<void>

// The featured tracks in Apple's catalog.
const featured: Record<string, number> = {
  fRh_vgS2dFE: 1440829610, Z5NoQg8LdDk: 1651577212, nmDbC9IsWgw: 1175484439, fuhHU_BZXSk: 1322209816,
}
const songs = picks.filter(({ id }) => featured[id]).map(({ id, title, artist, genre }) =>
  ({ id: featured[id], title, artist, genre, url: `https://music.apple.com/us/song/${featured[id]}` }))

// Songs without a preview are left out, and so are other releases of the same recording.
export function parseSongs(data: unknown): Song[] {
  const results = (data as { results?: unknown } | null)?.results
  if (!Array.isArray(results)) throw new Error('Unexpected answer from Apple')
  const seen = new Set<string>()
  return results.flatMap(result => {
    const { kind, trackId: id, trackName: title, artistName: artist, previewUrl, trackViewUrl } = result ?? {}
    if (kind !== 'song' || !Number.isSafeInteger(id) || typeof title !== 'string' || typeof artist !== 'string') return []
    if (!/^https:\/\/audio-ssl\.itunes\.apple\.com\//.test(previewUrl) || !/^https:\/\/(music|itunes)\.apple\.com\//.test(trackViewUrl)) return []
    const key = recordingKey(title, artist)
    if (seen.has(key)) return []
    seen.add(key)
    return [{ id, title, artist, url: trackViewUrl, preview: previewUrl }]
  })
}

// Everything goes straight from this browser to Apple. Without a country, both use the US store, so the IDs work everywhere.
async function ask(path: string, signal: AbortSignal) {
  const response = await fetch(`https://itunes.apple.com/${path}`, { signal, credentials: 'omit' })
  if (!response.ok) throw new Error(`Apple answered ${response.status}`)
  return parseSongs(await response.json())
}

export function searchPath(term: string) {
  // No media=music: with it, iPhones and iPads are redirected to the Music app and the request fails.
  return `search?${new URLSearchParams({ entity: 'song', limit: '10', term })}`
}

type SearchResult = Song[] | 'failed' | null

// Apple allows about 20 searches a minute. Enter and the debounce share one request.
// The last results stay until the next ones arrive, so the list doesn't jump on every word.
export function songSearch(show: (result: SearchResult) => void, wait: (waiting: boolean) => void = () => {}) {
  let term = '', failed = false, timer: ReturnType<typeof setTimeout> | undefined
  let request: AbortController | undefined

  async function submit() {
    clearTimeout(timer)
    if (!term || request) return
    if (failed) show(null)
    failed = false
    wait(true)
    const { signal } = request = new AbortController()
    try {
      const songs = await ask(searchPath(term), signal)
      if (signal.aborted) return
      show(songs)
    } catch {
      if (signal.aborted) return
      request = undefined // Only a failed search can be retried for the same term.
      failed = true
      show('failed')
    }
    wait(false)
  }

  function cancel() {
    clearTimeout(timer)
    request?.abort()
    request = undefined
  }

  function change(text: string) {
    const next = text.trim()
    if (next === term) return
    cancel()
    term = next
    if (!term || failed) show(null)
    failed = false
    wait(!!term)
    if (term) timer = setTimeout(submit, 700)
  }

  return { change, submit, cancel }
}

function recordingKey(title: string, artist: string) {
  return `${title.trim()}\n${artist.trim()}`.toLowerCase()
}

async function findFeatured(song: Song, signal: AbortSignal) {
  // A retired catalog ID may have another release. Never take the top search hit on faith.
  const key = recordingKey(song.title, song.artist)
  const matches = (track: Song) => recordingKey(track.title, track.artist) === key
  const tracks = await ask(`lookup?id=${song.id}`, signal)
  return tracks.find(track => track.id === song.id && matches(track))
    ?? (await ask(searchPath(`${song.artist} ${song.title}`), signal)).find(matches)
}

const previews = new WeakMap<File, string>()
export function isPreview(file: File) { return previews.has(file) }

export function previewIndex(files: File[], song: Song, id = song.id) {
  const key = recordingKey(song.title, song.artist)
  return files.findIndex(file => file.lastModified === id && previews.get(file) === key)
}

// Kept in memory only, like any other song in the deck.
export async function loadPreview(song: Song, signal: AbortSignal): Promise<File> {
  const track = song.preview ? song : await findFeatured(song, signal)
  if (!track?.preview) throw new Error('No preview')
  const response = await fetch(track.preview, { signal, credentials: 'omit', cache: 'no-store' })
  if (!response.ok) throw new Error(`Apple answered ${response.status}`)
  // Keep the display name but identify the release by its resolved catalog ID.
  const file = new File([await response.arrayBuffer()], `${song.title} · ${song.artist}`, { lastModified: track.id })
  previews.set(file, recordingKey(song.title, song.artist))
  return file
}

export function SongSearch({ add, autoFocus, titled }: { add: AddPreview; autoFocus?: boolean; titled?: boolean }) {
  const [found, setFound] = useState<SearchResult>(null)
  const [waiting, setWaiting] = useState(false)
  const [search] = useState(() => songSearch(setFound, setWaiting))
  const [loading, setLoading] = useState<number | null>(null)
  const [failed, setFailed] = useState<number | null>(null)
  const request = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => {
    search.cancel()
    request.current?.abort()
  }, [search])

  async function load(song: Song) {
    request.current?.abort()
    const { signal } = request.current = new AbortController()
    setLoading(song.id); setFailed(null)
    try {
      await add(song, signal)
    } catch (error) {
      if (!signal.aborted && (error as { name?: string } | null)?.name !== 'AbortError') setFailed(song.id)
    } finally {
      if (!signal.aborted) {
        request.current = null
        setLoading(null)
      }
    }
  }

  function row(song: Song, genre?: string) {
    return <li key={song.id}>
      <button className="ghost" aria-busy={loading === song.id || undefined} onClick={() => void load(song)}>
        <Icon name="play" size={14} />
        <span className="song-meta"><strong>{song.title}</strong>{failed === song.id
          ? <small role="alert">Couldn’t load. Try again.</small> : <small>{song.artist}</small>}</span>
        {genre && <span className="song-genre">{genre}</span>}
      </button>
      <a href={song.url} target="_blank" rel="noopener noreferrer" aria-label={`${song.title} on Apple Music`}><Icon name="next" size={16} /></a>
    </li>
  }
  const results = found && found !== 'failed' && found.length ? found : null
  return <div className="song-search">
    {titled && <h2>{results ? 'Results' : 'Our top picks'}</h2>}
    <form role="search" onSubmit={event => {
      event.preventDefault()
      void search.submit()
      // Closes the phone's keyboard, which would cover the songs.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    }}>
      <input type="search" enterKeyHint="search" placeholder="Search any song" aria-label="Search any song" maxLength={100} autoFocus={autoFocus}
        autoComplete="off" spellCheck={false} onChange={event => search.change(event.target.value)} />
    </form>
    {found === 'failed' ? <small role="alert">Couldn’t search. Try again in a minute.</small>
      : found && !found.length && <small role="status">No songs found.</small>}
    <ol className={results ? 'song-list is-results' : 'song-list'} key={results ? 'results' : 'picks'} data-waiting={waiting || undefined}>{results ? results.map(song => row(song)) : songs.map(song => row(song, song.genre))}</ol>
    <small>Previews provided courtesy of iTunes</small>
  </div>
}
