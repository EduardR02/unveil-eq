import { useEffect, useRef, useState } from 'react'
import { canCaptureTab, type TabCaptureNavigator } from './liveMatch'
import { picks } from './listening'
import { player } from './session'
import { countMusic } from './traffic'
import { Icon } from './ui'

// Set to false to remove song search everywhere.
const enabled = true

// Browsers that can share a tab play whole songs that way.
export function canSearchSongs(nav?: TabCaptureNavigator) {
  return enabled && !canCaptureTab(nav)
}

export type Song = { id: number; title: string; artist: string; url: string; preview?: string }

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
    const key = `${title}\n${artist}`.toLowerCase()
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

const previews = new WeakSet<File>()
export function isPreview(file: File) { return previews.has(file) }

// Kept in memory only, like any other song in the deck.
export async function loadPreview(song: Song, signal: AbortSignal): Promise<File> {
  const preview = song.preview ?? (await ask(`lookup?id=${song.id}`, signal))[0]?.preview
    ?? (await ask(searchPath(`${song.artist} ${song.title}`), signal))[0]?.preview
  if (!preview) throw new Error('No preview')
  const response = await fetch(preview, { signal, credentials: 'omit', cache: 'no-store' })
  if (!response.ok) throw new Error(`Apple answered ${response.status}`)
  // The same song always gets the same name, size and date, so a repeat is recognized.
  const file = new File([await response.arrayBuffer()], `${song.title} · ${song.artist}`, { lastModified: song.id })
  previews.add(file)
  return file
}

export function SongSearch({ add }: { add: (preview: File) => void }) {
  const [text, setText] = useState('')
  const [asked, setAsked] = useState<{ term: string } | null>(null)
  const [found, setFound] = useState<Song[] | null>(null)
  const [searchFailed, setSearchFailed] = useState(false)
  const [loading, setLoading] = useState<number | null>(null)
  const [failed, setFailed] = useState<number | null>(null)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  // Apple allows about 20 searches a minute.
  const term = text.trim()
  useEffect(() => {
    const timer = setTimeout(() => setAsked(last => !term ? null : last?.term === term ? last : { term }), term ? 700 : 0)
    return () => clearTimeout(timer)
  }, [term])
  useEffect(() => {
    setSearchFailed(false)
    if (!asked) { setFound(null); return }
    const search = new AbortController()
    ask(searchPath(asked.term), search.signal).then(songs => { if (!search.signal.aborted) setFound(songs) }, () => {
      if (search.signal.aborted) return
      setFound(null); setSearchFailed(true)
    })
    return () => search.abort()
  }, [asked])

  async function load(song: Song) {
    // Phones only start audio from a tap, and the song arrives after it.
    void player.unlock().catch(() => {})
    request.current?.abort()
    const { signal } = request.current = new AbortController()
    setLoading(song.id); setFailed(null)
    try {
      const file = await loadPreview(song, signal)
      if (signal.aborted) return
      countMusic('add:preview')
      add(file)
    } catch {
      if (!signal.aborted) setFailed(song.id)
    } finally {
      if (!signal.aborted) setLoading(null)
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
  return <div className="song-search">
    <ol className="song-list">{songs.map(song => row(song, song.genre))}</ol>
    <form role="search" onSubmit={event => {
      event.preventDefault()
      if (!term) return
      setAsked({ term })
      // Closes the phone's keyboard, which would cover the songs.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    }}>
      <input type="search" enterKeyHint="search" placeholder="Search songs" aria-label="Search songs" maxLength={100}
        autoComplete="off" spellCheck={false} value={text} onChange={event => setText(event.target.value)} />
    </form>
    {searchFailed ? <small role="alert">Couldn’t search. Try again in a minute.</small>
      : found && (found.length ? <ol className="song-list">{found.map(song => row(song))}</ol> : <small role="status">No songs found.</small>)}
    <small>Previews provided courtesy of iTunes</small>
  </div>
}
