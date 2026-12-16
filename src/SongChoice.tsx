import { useState, type ReactNode } from 'react'
import { canCaptureTab } from './liveMatch'
import { picks } from './listening'
import { countMusic } from './traffic'
import { Icon } from './ui'
import './song-choice.css'

const playlist = 'PLeL_TpPY9tg8'

const traits = [
  { label: 'Deep bass', detail: 'The rumble under a beat', tone: 'mint' },
  { label: 'Clear vocals', detail: 'The tone of a familiar voice', tone: 'balance' },
  { label: 'Punchy drums', detail: 'The snap of a snare', tone: 'amber' },
  { label: 'Treble detail', detail: 'The shimmer of cymbals', tone: 'pink' },
]

function trackLink(key: string) {
  const count = () => countMusic(`click:${key}`)
  return { onClick: count, onAuxClick: (event: React.MouseEvent) => { if (event.button === 1) count() } }
}

function Recommendations({ tabCapture }: { tabCapture: boolean }) {
  return <aside className="song-aside">
    <p className="eyebrow">YouTube</p>
    <h2>Our top picks</h2>
    <p className="song-hint">{tabCapture
      ? <>Play a track on YouTube, then come back here and choose <strong>Listen from a tab</strong>.</>
      : 'You can preview these tracks on YouTube. For comparisons on this device, use your own audio files.'}</p>
    <ol className="song-list">
      {picks.map(({ id, start, title, artist, genre }, index) => <li key={id}>
        <a {...trackLink(id)} href={`https://www.youtube.com/watch?v=${id}&list=${playlist}${start ? `&t=${start}s` : ''}`} target="_blank" rel="noopener noreferrer">
          <span className="song-num" aria-hidden>{String(index + 1).padStart(2, '0')}</span>
          <span className="song-meta"><strong>{title}</strong><small>{artist}</small></span>
          <span className="song-genre">{genre}</span>
          <Icon name="next" size={16} />
        </a>
      </li>)}
    </ol>
    <a className="song-playlist" {...trackLink('playlist')} href={`https://www.youtube.com/playlist?list=${playlist}`} target="_blank" rel="noopener noreferrer">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M2 5h19M2 11h10M2 17h7" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        <path d="M15 10.5v10l8-5z" fill="currentColor" stroke="currentColor" strokeLinejoin="round" />
      </svg>
      <strong>Full Unveil EQ playlist</strong>
      <Icon name="next" size={16} />
    </a>
  </aside>
}

type AddSongs = (files: File[]) => void
const formats = 'audio/*,.wav,.mp3,.flac,.m4a,.aac,.ogg,.opus'

export function SongPicker({ add, primary = false, label }: { add: AddSongs; primary?: boolean; label?: string }) {
  const text = label ?? (primary ? 'Choose music files' : 'Add song')
  return <label className={`button ${primary ? 'primary' : 'ghost dk-upload'}`} title="Add one or more songs · files stay on this device">
    <Icon name={primary ? 'music' : 'plus'} /><span>{text}</span>
    <input aria-label={text} type="file" accept={formats} multiple onChange={e => {
      const files = Array.from(e.target.files ?? [])
      e.target.value = ''
      if (files.length) add(files)
    }} />
  </label>
}

export function SongArea({ add, children, intro = false, live = false }: {
  add: AddSongs; children: ReactNode; intro?: boolean; live?: boolean
}) {
  const [dragging, setDragging] = useState(false)
  const [invalid, setInvalid] = useState(false)
  return <section className={intro ? 'song-choice' : `panel dk-player${live ? ' is-live' : ''}`}
    aria-label={intro ? 'Choose music' : 'Music player'}
    data-drop={dragging || undefined} onChangeCapture={() => setInvalid(false)} onDragOver={e => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDragging(true)
    }} onDragLeave={e => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
    }} onDrop={e => {
      e.preventDefault(); setDragging(false)
      const audio = Array.from(e.dataTransfer.files).filter(file => file.type.startsWith('audio/') || /\.(wav|mp3|flac|m4a|aac|ogg|opus)$/i.test(file.name))
      setInvalid(!audio.length)
      if (audio.length) add(audio)
    }}>
    {children}
    {invalid && <p role="alert">Drop audio files here, such as MP3, FLAC or WAV.</p>}
  </section>
}

export function SongChoice({ add, skip, back, captureTab, liveError, liveNotice }: {
  add: AddSongs; skip: () => void; back?: () => void; captureTab?: () => void; liveError?: string; liveNotice?: string
}) {
  const tabCapture = !!captureTab && canCaptureTab()
  return <SongArea add={add} intro>
    <div className="song-start">
      {back ? <button className="ghost song-back" autoFocus onClick={back}>
        <Icon name="back" size={16} /> Back to Balance
      </button> : <p className="eyebrow">Step 2 · Balance</p>}
      <h1>Choose music <span>you know well</span></h1>
      <p className="song-lead">You’ll blend between two EQ settings on the same song. {tabCapture
        ? 'Try a favorite from your music library or YouTube, or start with one of our top picks.'
        : 'Pick a favorite from your music library so it’s easier to hear what changes.'}</p>
      <div className="song-guide">
        <p>Try a few songs that bring out different sounds:</p>
        <ul className="song-traits">
          {traits.map(({ label, detail, tone }) => <li key={label} data-tone={tone}>
            <strong>{label}</strong>
            <span>{detail}</span>
          </li>)}
        </ul>
      </div>
      <div className="song-actions">
        <div className="song-methods">
          {tabCapture && <div className="song-method is-tab">
            <button className="primary" onClick={captureTab}>
              <Icon name="tab" /> Listen from a tab
            </button>
            <small>Select the tab playing your music and leave <strong>Share tab audio</strong> on.</small>
          </div>}
          <div className="song-method is-files">
            <SongPicker add={add} primary />
            <small><span>Drop files here to </span><span className="song-touch">You can </span>loop the same passage for a closer comparison.</small>
          </div>
        </div>
        {!tabCapture && <p className="song-note">To listen from a browser tab, open Unveil EQ in Chrome or Edge on a computer.</p>}
        {liveError && <p className="song-alert" role="alert">{liveError}</p>}
        {!liveError && liveNotice && <p className="song-status" role="status">{liveNotice}</p>}
        {!back && <button className="ghost song-skip" onClick={skip}>
          Use built-in tracks (not recommended) <Icon name="next" size={16} />
        </button>}
      </div>
    </div>
    <Recommendations tabCapture={tabCapture} />
  </SongArea>
}
