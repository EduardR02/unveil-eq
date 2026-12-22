import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { SweepSignal } from './audio'
import { clock, defaults, number, player, validRange, type Session, type Settings, type Update } from './session'
import { duration, linearDefault } from './sweep-time'
import { flat, hz } from './grid'
import { maxUpperHz, minUpperHz } from './upperEQ'
import { countAction } from './traffic'
import './upperLimit.css'

const paths = {
  play: 'M6 4L20 12 6 20Z', pause: 'M8 5v14M16 5v14', next: 'M4 12h16m-7-7 7 7-7 7',
  back: 'M20 12H4m7-7-7 7 7 7', close: 'M6 6l12 12M6 18 18 6', plus: 'M5 12h14M12 5v14',
  headphones: 'M3 15v-3a9 9 0 0 1 18 0v3M3 13h3q2 0 2 2v4q0 2-2 2H5q-2 0-2-2ZM21 13h-3q-2 0-2 2v4q0 2 2 2h1q2 0 2-2Z',
  audio: 'M3 9h4l5-4v14l-5-4H3ZM16 8q4 4 0 8m3-11q7 7 0 14', muted:'M3 9h4l5-4v14l-5-4H3ZM16 10l5 5m0-5-5 5',
  rewind:'M3 10a9 9 0 1 1 2 8M3 4v6h6M12 8v5l3 1', undo:'M3 10l6-6m-6 6 6 6m-6-6h11a6 6 0 0 1 6 6v3',
  redo:'M21 10l-6-6m6 6-6 6m6-6H10a6 6 0 0 0-6 6v3',
  guide: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9a3 3 0 1 1 4 3q-1 .4-1 2m0 3v.1',
  settings: 'M3 6h9m4 0h5M3 18h5m4 0h9M3 12h3m4 0h11M12 4v4M8 16v4M6 10v4',
  upload: 'M12 16V3m-6 6 6-6 6 6M4 16v4h16v-4', download: 'M12 3v13m-6-6 6 6 6-6M4 17v4h16v-4',
  clipboard: 'M9 4H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3M9 2h6v5H9zM8 12h8m-8 4h5',
  check:'M4 13l5 5L20 6', chevron:'M6 9l6 6 6-6', loop:'M3 10V8q0-3 3-3h14m-4-3 4 3-4 3M21 14v2q0 3-3 3H4m4-3-4 3 4 3',
  wave:'M2 10v4m4-8v12m4-16v20m4-15v10m4-13v16m4-10v4',
  music:'M9 17V5l12-2v12M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0m12-2a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0',
  flag:'M5 21V4C10 0 15 8 20 4v10C15 18 10 10 5 14', copy:'M9 9h12v12H9zM5 15H3V3h12v2',
  peak:'M2 18c7 0 6-13 10-13s3 13 10 13',dip:'M2 6c7 0 6 13 10 13s3-13 10-13',
  trash:'M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3M10 10v7m4-7v7',
  info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v5m0-9v.25',
  skip:'M5 5l11 7-11 7ZM19 5v14',
  tab:'M2 8V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-6M2 8h20M9 3v5M2 12a8 8 0 0 1 8 8M2 16a4 4 0 0 1 4 4M2 20h.01',
}
export function Icon({name, size=18}: {name: keyof typeof paths; size?: number}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={name === 'pause' ? 4 : 1.8} fill={name === 'play' ? 'currentColor' : 'none'} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={paths[name]} /></svg>
}
export function Modal({title, close, children}: {title:string; close:()=>void; children:ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null)
  const backdrop = useRef(false)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    if (matchMedia('(pointer: fine)').matches) dialog.querySelector<HTMLInputElement>('input[type=search]')?.focus()
    return () => dialog.close()
  }, [])
  return <dialog aria-label={title} ref={ref}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close() }}
    onPointerDown={e => { backdrop.current = e.target === ref.current }}
    onClick={e => {
      const fromBackdrop = backdrop.current
      backdrop.current = false
      if (fromBackdrop && e.target === ref.current) close()
    }}><div className="dialogBody stack">
    <div className="row"><h2>{title}</h2><button className="icon" aria-label="Close" onClick={close}><Icon name="close" /></button></div>{children}
  </div></dialog>
}

const signalKey = 'eq.sweepSignal'
// The guide opens over a paused sweep. Use the same choice even if storage
// is unavailable or another tab has changed its own sweep in the meantime.
let pageSignal: SweepSignal | undefined
function preferredSignal(): SweepSignal {
  if (pageSignal) return pageSignal
  try { pageSignal = localStorage.getItem(signalKey) === 'pink' ? 'pink' : 'sine' } catch { pageSignal = 'sine' }
  return pageSignal
}

export function useSweepSignal() {
  const [signal, setSignal] = useState(preferredSignal)
  function change(next: SweepSignal) {
    pageSignal = next
    setSignal(next)
    try { localStorage.setItem(signalKey, next) } catch { /* Remember for this page only. */ }
  }
  return [signal, change] as const
}

const guidePeak = 6
const guideExamples = [
  ['Reference', 0],
  ['Much louder', guidePeak], ['Much quieter', -guidePeak],
  ['Slightly louder', 2], ['Slightly quieter', -2],
] as const

export function Guide() {
  const [signal] = useState(preferredSignal)
  const [playing, setPlaying] = useState<number | null>(null)
  const [error, setError] = useState('')
  const token = useRef(0)
  useLayoutEffect(() => () => { token.current++; player.stop() }, [])

  async function example(gain: number) {
    const id = ++token.current
    player.stop()
    setError('')
    if (playing === gain) { setPlaying(null); return }
    setPlaying(gain)
    try {
      await player.unlock()
      if (id !== token.current || document.hidden) return
      const curve = flat()
      if (gain) {
        for (let i = 0; i < curve.length; i++) {
          const distance = Math.log2(hz(i) / 800) / 0.055
          curve[i] = gain * Math.exp(-0.5 * distance * distance)
        }
      }
      // 800 Hz is halfway through this log sweep. Keep the same headroom for every loop.
      player.sweep(640, 1000, 4.5, curve, true, guidePeak, false, 0, signal)
    } catch {
      if (id !== token.current) return
      countAction('err_audio_context')
      setPlaying(null)
      setError('Can’t play audio. Allow sound for this site and try again.')
    }
  }

  return <>
    <p>Play the unchanged {signal === 'pink' ? 'pink noise ' : ''}reference first. Keep the volume low and comfortable. Listen for a jump or dip halfway through each example.</p>
    <div className="guideExamples">
      {guideExamples.map(([label, gain]) => <button key={label} aria-pressed={playing === gain} onClick={() => example(gain)}>
        <Icon name={playing === gain ? 'pause' : 'play'} size={14} />{label}
      </button>)}
      <small>The first pair exaggerates the change. The second is closer to what you might hear. Tap again to stop the loop.</small>
    </div>
    {error && <p role="alert">{error}</p>}
    <h3>What to mark</h3>
    <p>You’re listening for a sudden change that stands out from <em>both</em> sides. A gradual rise near 2–3 kHz is normal. There’s no need to make every frequency equally loud.</p>
    <p>Hold <strong>Mark spot</strong><span className="sw-shortcut"> or <kbd>Space</kbd></span> through any jump or dip. Drag on the chart to listen at any point.</p>
    <p>Switch between <strong>Without this mark</strong> and <strong>Preview</strong> to hear what changes. If you’re unsure, skip the spot, especially if a dip moves when you reposition your headphones.</p>
    <small className="sw-shortcut">Use the left and right arrows to move a mark. Esc pauses the sweep.</small>
  </>
}

export function RangeFields({ low, high, change }: {
  low: number; high: number; change: (field: 'low' | 'high', value: number) => void
}) {
  const valid = validRange(low, high)
  const errorId = useId()
  return <>
    <div className="row settingsLimits">
      {(['low', 'high'] as const).map(field => <label className="stack" key={field}>{field === 'low' ? 'Low' : 'High'} · Hz
        <input required type="number" inputMode="numeric" min={20} max={20000} value={(field === 'low' ? low : high) || ''}
          aria-invalid={!valid} aria-describedby={valid ? undefined : errorId}
          onChange={event => change(field, event.target.valueAsNumber)} />
      </label>)}
    </div>
    {!valid && <small id={errorId} role="alert">Use 20–20,000 Hz with at least half an octave between limits.</small>}
  </>
}

export function validUpperLimit(value?: number) {
  return value === undefined || (Number.isInteger(value) && value >= minUpperHz && value <= maxUpperHz)
}

export function UpperLimit({ value, change, children, manual, imported }: {
  value?: number; change: (value?: number) => void; children?: ReactNode; manual?: boolean; imported?: boolean
}) {
  const hint = useId()
  const enabled = value !== undefined
  const valid = validUpperLimit(value)
  const [lastHz, setLastHz] = useState(value ?? 17000)
  return <div className="upperLimit">
    <div className="row wrap">
      <label className="upperToggle">
        <input type="checkbox" checked={enabled} aria-describedby={hint} onChange={event => {
          if (enabled && valid) setLastHz(value)
          change(event.target.checked ? lastHz : undefined)
        }} />
        Upper EQ limit
      </label>
      <div className="row">
        <label className="upperFrequency">
          <input type="number" inputMode="numeric" min={minUpperHz} max={maxUpperHz} step={1} required disabled={!enabled}
            aria-label="Upper EQ limit in Hz" aria-invalid={!valid} aria-describedby={hint}
            value={Number.isNaN(value) ? '' : value ?? lastHz}
            onFocus={event => event.currentTarget.select()} onChange={event => change(event.target.valueAsNumber)} />
          Hz
        </label>
        {children}
      </div>
    </div>
    <small id={hint}>{valid
      ? imported ? `New adjustments fade out here. Your starting EQ${manual ? ' and manual filters stay' : ' stays'} active.`
        : manual ? 'Correction and Preference taper to +0 dB here. Manual filters still apply above the limit.'
        : 'Your EQ tapers to +0 dB at this frequency and leaves higher frequencies unchanged.'
      : <span role="alert">Enter a whole number from {number(minUpperHz)} to {number(maxUpperHz)} Hz.</span>}</small>
  </div>
}

function SettingsSlider({ label, min, max, step, value, unit, valueText, change, hint }: {
  label: string; min: number; max: number; step: number; value: number; unit: string
  valueText: string; change: (value: number) => void; hint?: string
}) {
  const hintId = useId()
  const fill = (value - min) / (max - min) * 100
  return <label className="settingsSlider">
    <span className="row">{label}<span className="settingsValue" aria-hidden><span>{value}</span> {unit}</span></span>
    <span className="settingsScale">
      <span aria-hidden>{min}</span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={valueText}
        aria-describedby={hint ? hintId : undefined} style={{ '--fill': `${fill}%` } as React.CSSProperties}
        onChange={event => change(event.target.valueAsNumber)} />
      <span aria-hidden>{max}</span>
    </span>
    {hint && <small id={hintId}>{hint}</small>}
  </label>
}

export function SweepMode({ settings, change }: { settings: Settings; change: (next: Settings) => void }) {
  const { linearSeconds, ...octave } = settings
  const linear = linearSeconds !== undefined
  return <div className="seg sw-mode" role="group" aria-label="Sweep spacing">
    <button type="button" aria-pressed={!linear} onClick={() => linear && change(octave)}>Per octave</button>
    <button type="button" aria-pressed={linear} disabled={!linear && !validRange(settings.low, settings.high)}
      onClick={() => !linear && change({ ...settings, linearSeconds: linearDefault(settings) })}>Linear</button>
  </div>
}

export function SettingsForm({ session, update, close }: {
  session: Session; update: Update; close: () => void
}) {
  const [draft, setDraft] = useState(session.settings)
  const [upperHz, setUpperHz] = useState(session.upperHz)
  const { low, high, pace, delay, linearSeconds } = draft
  const valid = validRange(low, high)
  const canApply = valid && validUpperLimit(upperHz)
  function change(field: keyof Settings, value: number) {
    setDraft(current => ({ ...current, [field]: value }))
  }
  return <form className="stack settingsForm" onSubmit={event => {
    event.preventDefault()
    if (!canApply) return
    update({ settings: draft, upperHz })
    close()
  }}>
    <div className="settingsRange">
      <div className="row">
        <h3>Sweep range</h3>
        <span className="settingsValue">Duration <span>{valid ? clock(Math.round(duration(low, high, draft))) : '—'}</span></span>
      </div>
      <RangeFields low={low} high={high} change={change} />
      <small>Set <strong>High</strong> to the highest frequency you can hear. This won’t change your EQ.</small>
    </div>
    <div className="settingsRange">
      <SweepMode settings={draft} change={setDraft} />
      {linearSeconds === undefined
        ? <SettingsSlider label="Sweep speed" min={2} max={20} step={0.5} value={pace} unit="s / octave"
            valueText={`${pace} seconds per octave`} change={value => change('pace', value)} />
        : <SettingsSlider label="Sweep speed" min={2} max={200} step={1} value={linearSeconds} unit="s / pass"
            valueText={`${linearSeconds} seconds per full pass`} change={value => change('linearSeconds', value)}
            hint="Linear covers the same number of Hz each second." />}
    </div>
    <SettingsSlider label="Reaction time" min={0} max={1000} step={10} value={delay} unit="ms"
      valueText={`${delay} milliseconds`} change={value => change('delay', value)}
      hint="Moves new marks earlier to account for your reaction time." />
    <UpperLimit value={upperHz} change={setUpperHz} imported={session.startingTarget === 'Imported'}
      manual={session.manual?.some(f => f.enabled && f.gain !== 0)} />
    <div className="row wrap settingsActions">
      <button type="button" onClick={() => { setDraft(defaults); setUpperHz(undefined) }}>Use defaults</button>
      <button type="submit" className="primary" disabled={!canApply}>Apply settings</button>
    </div>
  </form>
}
