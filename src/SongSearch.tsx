import { useLayoutEffect, useState } from 'react'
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
type Preview = { id: number; state: 'loading' | 'failed' } | null

// Apple allows about 20 searches a minute. Enter and the debounce share one request.
// The last results stay until the next ones arrive, so the list doesn't jump on every word.
export function songSearch(show: (result: SearchResult) => void, wait: (waiting: boolean) => void = () => {},
  preview: (value: Preview) => void = () => {}) {
  let term = '', timer: ReturnType<typeof setTimeout> | undefined
  let state: 'ready' | 'waiting' | 'failed' = 'ready'
  let request: AbortController | undefined, selection: AbortController | undefined

  async function load(song: Song, add: AddPreview) {
    if (state === 'waiting') return
    selection?.abort()
    const { signal } = selection = new AbortController()
    preview({ id: song.id, state: 'loading' })
    let error = false
    try {
      await add(song, signal)
    } catch (reason) {
      error = (reason as { name?: string } | null)?.name !== 'AbortError'
    }
    if (signal.aborted) return
    selection = undefined
    preview(error ? { id: song.id, state: 'failed' } : null)
  }

  async function submit() {
    clearTimeout(timer)
    if (!term || request) return
    if (state === 'failed') begin(term)
    const { signal } = request = new AbortController()
    try {
      const songs = await ask(searchPath(term), signal)
      if (signal.aborted) return
      state = 'ready'
      show(songs)
    } catch {
      if (signal.aborted) return
      request = undefined // Only a failed search can be retried for the same term.
      state = 'failed'
      show('failed')
    }
    wait(false)
  }

  function cancel() {
    clearTimeout(timer)
    request?.abort()
    request = undefined
    selection?.abort()
    selection = undefined
  }

  // A selection belongs to the current list, including picks shown after an error.
  function begin(next: string) {
    cancel()
    term = next
    preview(null)
    if (!term || state === 'failed') show(null)
    state = term ? 'waiting' : 'ready'
    wait(state === 'waiting')
  }

  function change(text: string) {
    const next = text.trim()
    if (next === term) return
    begin(next)
    if (term) timer = setTimeout(submit, 700)
  }

  return { change, submit, cancel, load }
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

export function SongList({ results, waiting, preview, load }: {
  results: Song[] | null; waiting: boolean; preview: Preview; load: (song: Song) => void
}) {
  function row(song: Song, genre?: string) {
    const state = preview?.id === song.id ? preview.state : null
    return <li key={song.id}>
      <button className="ghost" disabled={waiting} aria-busy={state === 'loading' || undefined} onClick={() => load(song)}>
        <Icon name="play" size={14} />
        <span className="song-meta"><strong>{song.title}</strong>{state === 'failed'
          ? <small role="alert">Couldn’t load. Try again.</small> : <small>{song.artist}</small>}</span>
        {genre && <span className="song-genre">{genre}</span>}
      </button>
      <a href={waiting ? undefined : song.url} target="_blank" rel="noopener noreferrer" aria-label={`${song.title} on Apple Music`}><Icon name="next" size={16} /></a>
    </li>
  }
  return <ol className={results ? 'song-list is-results' : 'song-list'} key={results ? 'results' : 'picks'} inert={waiting}>
    {results ? results.map(song => row(song)) : songs.map(song => row(song, song.genre))}
  </ol>
}

export function SongSearch({ add, autoFocus, titled }: { add: AddPreview; autoFocus?: boolean; titled?: boolean }) {
  const [found, setFound] = useState<SearchResult>(null)
  const [waiting, setWaiting] = useState(false)
  const [preview, setPreview] = useState<Preview>(null)
  const [search] = useState(() => songSearch(setFound, setWaiting, setPreview))
  useLayoutEffect(() => search.cancel, [search])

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
    <span className="sr-only" role="status">{waiting ? 'Searching…' : results && `${results.length} ${results.length === 1 ? 'song' : 'songs'} found.`}</span>
    {found === 'failed' ? <small role="alert">Couldn’t search. Try again in a minute.</small>
      : !waiting && found && !found.length && <small role="status">No songs found.</small>}
    <SongList results={results} waiting={waiting} preview={preview} load={song => void search.load(song, add)} />
    <small>Previews provided courtesy of iTunes</small>
  </div>
}
