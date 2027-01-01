import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { add, clamp, type Curve } from './grid'
import { BlendRibbon } from './BlendRibbon'
import { focusDirection, focusOf, guidedCount, preference, propose, rangeDirection, roundFocus, roundLimit, widen, type ChoiceRange, type Focus } from './inference'
import { balanceFlow, finishRefining, revertRefinement, saveRefinement, startRefining, undoRefinement } from './balanceFlow'
import { RefinementOffer, RefinementResult, useRefinementPreview } from './BalanceRefinement'
import { BalanceSound } from './BalanceSound'
import { reviewableMarks, reviewedLayers, reviewStrengths } from './sweepReview'
import { restoreMarks, reviewCurve, reviewPair, strengthAt, turnOffMarks, withReview } from './reviewRound'
import { limitEQ, previewEQ } from './upperEQ'
import { FineTune } from './FineTune'
import { useFineDemo } from './FineDemo'
import { SweepStrength, SweepStrengthDialog } from './SweepStrength'
import { playlistLink } from './SongChoice'
import { RefineGraph, RefinePad } from './RefinePad'
import { graphCeiling, padReview, refinement, splitMarks, suggestAxes, type Axes, type Point } from './refinement'
import type { Scope } from './peq'
import type { ManualFilter } from './manual'
import { normalizeRange } from './fine-range'
import { musicContrast } from './musicContrast'
import { channels, type MusicProfile } from './musicProfile'
import { usesMusicMatch, type Comparison as MatchComparison, type MatchMode } from './loudness'
import { bassOnly } from './directions'
import { center, choiceLimit, idCurve, number as formatNumber, player, type Session, type Stage, type Update } from './session'
import { CompareEQ, type Comparison } from './CompareEQ'
import { CompareResponse } from './CompareResponse'
import { Icon, reveal } from './ui'
import { useDeck } from './MusicDeck'
import { MusicSpectrum } from './MusicSpectrum'
import { fileNumbers, type TrackKey } from './listening'
import { useResearchEnabled } from './Research'
import { countAction } from './traffic'
import './music.css'

type MusicProps = {
  session: Session; update: Update; correction: Curve; rawPreference: Curve; compensation: Curve; preferred: Curve; comparison: Comparison
  filters: ManualFilter[]; onFilters: (next: ManualFilter[], preview?: boolean) => void; manual: Curve | null
  active: boolean; shown: boolean; muted: boolean; compare: boolean; go: (stage: Stage) => void
  setSweep?: (on: boolean) => void // for the published EQ
  onHeard?: () => void // The published EQ has played for a few seconds.
  published?: ReactNode // The list of published EQs, while trying them.
  tryEQs?: () => void
}
type Probe = { direction: number[]; fineTune: boolean; range?: ChoiceRange }
type FineStep = {
  edit: { choice: Session['choices'][number] } | { review: NonNullable<Session['reviews']>[number] }
  balanceEnd: Session['balanceEnd']
  sweepUndo: Session['sweepUndo']
  next?: FineStep
}
type FineHistory = Pick<Session, 'choices' | 'reviews' | 'balanceEnd'>
type Side = 0 | 1
type Channel = Side | 2
type Trial = {
  pairKey: symbol; mode: 'Blind pick' | 'Match X'; flip: boolean; x: Side; vote: Side | 'tie' | null
  wins: [number, number]; ties: number; hits: number; rounds: number
}
const letters = ['A', 'B', 'X'] as const
const sides = [0, 1] as const
const heardMs = 3000
const matchKey = 'eq.musicMatchMode'
const matchNames: Record<MatchMode, string> = { adaptive: 'Adaptive', full: 'Full', off: 'Off', manual: 'Manual' }
const matchModes = Object.keys(matchNames) as MatchMode[]

function preferredMatchMode(): MatchMode {
  try {
    const mode = localStorage.getItem(matchKey)
    return matchModes.find(option => option === mode) ?? 'adaptive'
  } catch { return 'adaptive' }
}

export function useMatchMode(rounds: number, question?: number[], upperHz?: number) {
  const [preferred, setPreferred] = useState(preferredMatchMode)
  // Matching a bass boost can turn the vocals down. With Adaptive as the
  // default, leave bass questions Off unless explicitly asked to match one.
  const bass = useMemo(() => question && bassOnly(question, upperHz) ? question : undefined, [question, upperHz])
  const [adaptive, setAdaptive] = useState<{ rounds: number; direction: number[] }>()
  const matchMode = useMemo(() => {
    if (!bass || preferred !== 'adaptive') return preferred
    const own = adaptive?.rounds === rounds && adaptive.direction.every((db, i) => db === bass[i])
    return own ? 'adaptive' : 'off'
  }, [preferred, adaptive, bass, rounds])

  function chooseMatch(next: MatchMode) {
    // When returning from another default, Adaptive must apply here too.
    if (bass && (next === 'adaptive' || next === 'off')) {
      setAdaptive(next === 'adaptive' ? { rounds, direction: bass } : undefined)
      if (preferred === 'adaptive') return
    }
    setPreferred(next)
    try { localStorage.setItem(matchKey, next) } catch { /* Still applies to this session. */ }
  }
  return { matchMode, chooseMatch }
}

const cues = {
  low: ['Listen to the weight of the bass.', 'Listen for the punch of the kick drum.', 'Listen to the deepest bass notes.'],
  mid: ['Listen for fullness in voices or guitars.', 'How clearly can you hear the words?', 'How close does the singer sound?'],
  high: ['Listen for sparkle in the cymbals.', 'Listen as a cymbal hit fades away.', 'Listen for sharp “s” sounds in the vocals.'],
}
// These comparisons vary slightly on each pass. Describe the typical
// shelf corner or bell center, not a hard boundary like a graph selection.
const broad = {
  low: [
    ['Bass shelf', 'Below ~140 Hz', 'Weight of the bass'],
    ['Kick drum', 'Around 105 Hz', 'Punch of the beat'],
    ['Sub-bass', 'Below ~75 Hz', 'Deep rumble'],
  ],
  mid: [
    ['Body', 'Around 340 Hz', 'Fullness of voices and guitars'],
    ['Midrange', 'Around 900 Hz', 'Clarity of the words'],
    ['Presence', 'Around 2.5 kHz', 'How close the singer sounds'],
  ],
  high: [
    ['Treble shelf', 'Above ~4 kHz', 'Brightness of the music'],
    ['Shimmer', 'Above ~7 kHz', 'Sparkle of cymbals'],
    ['Bite', 'Around 5 kHz', 'Sharpness of “s” sounds'],
  ],
} as const

function adjustmentName({ range, direction }: { range?: ChoiceRange; direction: number[] }) {
  if (range) return `${formatNumber(range.lowHz)}–${formatNumber(range.highHz)} Hz`
  const { kind, variant } = focusOf(direction)
  return broad[kind][variant][0]
}

function BroadPresets({ panels, onChoose }: { panels: HTMLDivElement | null; onChoose: (kind: Focus, variant: number) => void }) {
  const [open, setOpen] = useState(false)
  return <section className="mu-presets">
    <div className="mu-preset-bar">
      <button className="mu-preset-toggle" aria-expanded={open} aria-controls="mu-presets" title="Try a change to the bass, vocals or treble" onClick={() => {
        setOpen(!open)
        if (!open) reveal('mu-presets')
      }}>
        Preset ranges <Icon name="chevron" size={16} />
      </button>
    </div>
    {panels && createPortal(<div id="mu-presets" hidden={!open}>
      <div className="mu-areas">
        {(['low', 'mid', 'high'] as const).map(kind => <div key={kind}>
          {broad[kind].map(([label, hz, example], variant) => <button key={label} className="ghost" onClick={() => onChoose(kind, variant)}>
            <span>{label} <small>{hz}</small><small>{example}</small></span><Icon name="next" size={17} />
          </button>)}
        </div>)}
      </div>
    </div>, panels)}
  </section>
}

function shuffle(mode: Trial['mode'], pairKey: symbol, score?: Trial): Trial {
  return {
    mode, pairKey, flip: Math.random() < 0.5, x: Math.random() < 0.5 ? 0 : 1, vote: null,
    wins: score?.wins ?? [0, 0], ties: score?.ties ?? 0, hits: score?.hits ?? 0, rounds: score?.rounds ?? 0,
  }
}

function CenterRail({ position }: { position: number }) {
  const offset = position * 50
  return <span aria-hidden="true"><i style={{ left: `${50 + Math.min(offset, 0)}%`, width: `${Math.abs(offset)}%` }} /></span>
}

function useSliderWheel(change: (value: number) => void, steps = 1) {
  const slider = useRef<HTMLInputElement>(null)
  const wheel = useEffectEvent((event: WheelEvent) => {
    const input = slider.current!
    if (input.disabled || !event.deltaY || event.ctrlKey || event.metaKey || input.matches(':active')) return
    event.preventDefault()
    input.stepUp(-Math.sign(event.deltaY) * (event.shiftKey ? 1 : steps))
    change(input.valueAsNumber)
  })
  useEffect(() => {
    const input = slider.current!
    input.addEventListener('wheel', wheel, { passive: false })
    return () => input.removeEventListener('wheel', wheel)
  }, [])
  return slider
}

function BalanceSlider({ value, move, ready, play = move, strength }: {
  value: number; move: (t: number) => void; ready: boolean; play?: (t: number) => void
  strength?: string
}) {
  const slider = useSliderWheel(move, 4)
  // Blends are whole percents, but a drag can stop between them, so the handle glides instead of stepping.
  const [drag, setDrag] = useState(value)
  const shown = Math.round(drag * 100) / 100 === value ? drag : value
  function release() {
    const input = slider.current
    if (!input || input.step === '0.01') return
    input.step = '0.01'
    setDrag(value)
  }
  return <div className="row mu-slide" data-strength={!!strength || undefined}
    data-toward={strength ? value > -1 ? 'B' : 'A' : value < 0 ? 'A' : value > 0 ? 'B' : undefined}>
    <button data-side="A" disabled={!ready} aria-pressed={value === -1} aria-label={strength ? 'Play A: Off' : 'Play A'}
      onClick={() => play(-1)}>A{strength && <span>Off</span>}</button>
    <div className="mu-track">
      <div className="mu-beam"><BlendRibbon position={shown} amount={!!strength} /></div>
      <input ref={slider} type="range" min={-1} max={1} step={0.01} value={shown} disabled={!ready}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          e.currentTarget.step = '0.001'
        }} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onBlur={release}
        aria-label={strength ? 'Correction strength' : 'Blend between A and B'}
        aria-valuetext={strength ?? (value ? `${Math.round(Math.abs(value) * 100)}% toward ${value < 0 ? 'A' : 'B'}` : 'Center')}
        onChange={e => { setDrag(e.target.valueAsNumber); move(e.target.valueAsNumber) }} />
      <svg className="mu-knob" viewBox="0 0 32 32" aria-hidden style={{ '--at': (1 + shown) / 2 } as React.CSSProperties}><path d="M12 10l-6 6 6 6M20 10l6 6-6 6" /></svg>
    </div>
    <button data-side="B" disabled={!ready} aria-pressed={value === 1} aria-label={strength ? 'Play B: Full' : 'Play B'}
      onClick={() => play(1)}>B{strength && <span>Full</span>}</button>
  </div>
}

function ManualLevel({ value, change }: { value: number; change: (db: number) => void }) {
  const slider = useSliderWheel(change)
  const limit = 12
  const reduced = value < 0 ? 'B' : 'A'
  const db = Math.abs(value).toFixed(1)
  return <div className="mu-trim" data-toward={value < 0 ? 'A' : value > 0 ? 'B' : undefined}>
    <div className="row mu-trim-readout">
      <label htmlFor="mu-trim-level">Match by ear</label>
      <output htmlFor="mu-trim-level" aria-live="off">{value ? `${reduced} −${db} dB` : '0.0 dB'}</output>
      <button className="ghost" disabled={!value} onClick={() => change(0)}>Reset</button>
    </div>
    <div className="row mu-trim-control">
      <span data-side="A" aria-hidden="true">A louder</span>
      <div className="mu-track">
        <CenterRail position={value / limit} />
        <input ref={slider} id="mu-trim-level" type="range" min={-limit} max={limit} step={0.1} value={value}
          title="Scroll to adjust by 0.1 dB"
          aria-label="Relative A/B level" aria-valuetext={value ? `${reduced} lowered by ${db} dB` : 'No adjustment'}
          aria-describedby="mu-match-help" onChange={e => change(e.target.valueAsNumber)} />
      </div>
      <span data-side="B" aria-hidden="true">B louder</span>
    </div>
    <small id="mu-match-help">Adjust until A and B sound equally loud. If you’re not sure, use Adaptive.</small>
  </div>
}

// Windows where the full Balance page would leave Save choice below the edge. Below
// 1240 px the header has two rows, and on a phone the text needs more lines.
const shortWindow = '(max-height: 760px), (max-width: 1240px) and (max-height: 790px), (max-width: 760px) and (max-height: 870px)'
function watchShort(changed: () => void) {
  const query = matchMedia(shortWindow)
  query.addEventListener('change', changed)
  return () => query.removeEventListener('change', changed)
}

export function Music({ session, update, correction, rawPreference, compensation, preferred, comparison, filters, onFilters, manual, active, shown, muted, compare, go, setSweep, onHeard, published, tryEQs }: MusicProps) {
  const { choices, seed, balanceEnd, resume, upperHz, marks, reviews } = session
  const { profiles, pair, setPair, total, withoutManual, onImport, uploaded, trying, shared } = comparison
  const pairRow = useRef<HTMLDivElement>(null)
  const pointerButton = useRef<HTMLButtonElement | null>(null)
  const onBalance = resume === 'Balance', fine = resume === 'Fine tune'
  const short = useSyncExternalStore(watchShort, () => matchMedia(shortWindow).matches, () => false) && onBalance
  const strengthDialog = useState(false), [strengthOpen, setStrengthOpen] = strengthDialog
  const last = choices.at(-1)
  const lastReview = reviews?.at(-1)?.after === choices.length ? reviews.at(-1) : undefined
  // Only keep the undone entries, not a copy of every intermediate history.
  const [future, setFuture] = useState<{ at: FineHistory; step: FineStep }>()
  const redoStep = future && future.at.choices === choices && future.at.reviews === reviews &&
    future.at.balanceEnd === balanceEnd ? future.step : undefined
  if (future && !redoStep) setFuture(undefined)
  useLayoutEffect(() => { setFuture(undefined) }, [session.base, marks, session.sweepMode])
  const rounds = onBalance ? guidedCount(choices) : 0
  const atCapacity = choices.length >= choiceLimit
  const reviewedSpot = lastReview && (lastReview.indices.length === 1
    ? `${formatNumber(center(marks[lastReview.indices[0]]))} Hz` : `${lastReview.indices.length} marks`)
  const { sweepMode } = session
  const strengths = useMemo(() => reviewStrengths({ marks, reviews, sweepMode }), [marks, reviews, sweepMode])
  const [checking, setChecking] = useState<number[] | null>(null)
  const [picked, setPicked] = useState(() => new Set<number>())
  const [editing, setEditing] = useState<{ axes: Axes; strengths: number[]; upperHz?: number } | null>(null)
  // Undo on another stage can leave members of a group at different strengths.
  // Never preview a stale group, even on the first frame back in Fine tune.
  const axes = editing?.strengths === strengths && editing.upperHz === upperHz ? editing.axes : null
  const [point, setPoint] = useState<Point | null>(null)
  const [hearSaved, setHearSaved] = useState(false)
  const review = fine ? checking : null
  const checkedPair = useMemo(() => review && reviewPair(session, review, rawPreference, manual),
    [session, review, rawPreference, manual])
  // Completion depends on answers alone, never on the currently loaded song.
  const proposal = useMemo(() => onBalance ? propose(choices, seed, upperHz) : null, [onBalance, choices, seed, upperHz])
  const flow = useMemo(() => onBalance ? balanceFlow(session, proposal?.done) : null,
    [onBalance, choices, seed, upperHz, session.refining, session.finishedEarly, proposal?.done])
  const refining = flow?.phase === 'refining'
  const refined = flow?.phase === 'refined'
  const offer = flow?.phase === 'offer' ? flow.plan : undefined
  // Only a newly submitted answer can finish Balance, not opening a saved session.
  const submitted = useRef<typeof choices | null>(null)
  useEffect(() => {
    if (submitted.current === choices && proposal?.done) countAction('balance_finish')
    submitted.current = null
  }, [choices, proposal])
  const [selection, setSelection] = useState<ChoiceRange>(() => last?.range ? normalizeRange(last.range) : { lowHz: 100, highHz: 300 })
  const [pending, setProbe] = useState<Probe | null>(null)
  const question = useRef<HTMLHeadingElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const wasAdjusting = useRef(false)
  const wasChoosing = useRef(false)
  const [stronger, setStronger] = useState(false)
  const [value, setValue] = useState(0)
  const [recall, setRecall] = useState<number | null>(null)
  // Never audition a pending choice on a different stage, even before effect cleanup.
  const outside = upperHz !== undefined && !!pending?.range && pending.range.lowHz >= upperHz
  const probe = !outside && (onBalance || fine) && pending?.fineTune === fine ? pending : null
  // Keep the square's draft in this session while visiting other stages.
  // Only Fine tune auditions it; Compare and Export use the saved curve.
  const pad = useMemo(() => fine && axes && !probe && !review ? refinement(session, axes, strengths, total) : null,
    [fine, axes, probe, review, session, strengths, total])
  const draft = useMemo(() => pad && point && pad.draft(point), [pad, point])
  const padCurve = draft?.curve ?? total
  const guided = refining ? flow.plan?.direction : onBalance && balanceEnd === undefined && rounds < roundLimit
    ? probe?.direction ?? (proposal?.done ? undefined : proposal?.direction) : undefined
  const initial = review ? undefined : fine ? probe?.direction : guided
  const range = probe?.range
  const region = useMemo(() => initial && !range && !refining ? (fine ? focusOf : roundFocus)(initial) : undefined,
    [fine, initial, range, refining])
  const wider = useMemo(() => initial && !refining ? widen(initial) : initial, [initial, refining])
  const direction = stronger ? wider : initial
  const complete = onBalance && !direction
  const unrefinedChoices = complete ? flow?.before : undefined
  const { pair: refinedPair, preview: beforeRefinement, select: selectRefinement } = useRefinementPreview(
    unrefinedChoices, total, correction, compensation, manual, upperHz)
  const preferences = useMemo(() => unrefinedChoices ? [rawPreference, preference(unrefinedChoices)] : [rawPreference], [rawPreference, unrefinedChoices])
  const firstRound = onBalance && rounds === 0
  const exploring = fine && !probe && !review && !pad
  // A dialog or hidden tab pauses the editor but keeps it in place. Leaving Fine tune resets it.
  const editorOpen = shown && exploring
  const [graphLayer, setGraphLayer] = useState<Scope>('both')
  const [manualOpen, setManualOpen] = useState(false)
  const [panels, setPanels] = useState<HTMLDivElement | null>(null)
  const hasCorrection = useMemo(() => editorOpen &&
    (marks.some(m => !m.excluded && m.db !== 0) || correction.some(gain => Math.abs(gain) >= 1e-6)),
    [editorOpen, marks, correction])
  const layer = (!hasCorrection && !filters.length) || (graphLayer === 'manual' && !filters.length) ||
    (graphLayer === 'correction' && !hasCorrection) ? 'both' : graphLayer
  const graphCurve = layer === 'preference' ? preferred : layer === 'correction' ? correction :
    layer === 'manual' ? manual ?? idCurve : total
  // The open editor compares against the mix without manual filters. If
  // they're all bypassed, fall back to the last listening change as usual.
  const overlay = layer === 'both' ? manual : null
  const showHistory = editorOpen && layer !== 'manual' && !(manualOpen && overlay)
  const history = useMemo(() => {
    if (!showHistory) return
    let beforeCorrection = correction, beforePreference: Curve
    if (lastReview) {
      if (lastReview.strength === null) return
      const previous = reviewedLayers({ ...session, reviews: reviews!.slice(0, -1) }, undefined, upperHz)
      if (layer === 'correction') return previous.correction
      if (layer === 'both') beforeCorrection = previous.correction
      beforePreference = limitEQ(add(rawPreference, previous.compensation), upperHz)
    } else {
      if (!last?.fineTune || !last.value || layer === 'correction') return
      beforePreference = limitEQ(add(preference(choices.slice(0, -1)), compensation), upperHz)
    }
    return layer === 'preference' ? beforePreference : add(beforeCorrection, beforePreference)
  }, [showHistory, layer, session.base, session.startingTarget, marks, sweepMode, reviews, lastReview, last, choices, rawPreference, compensation, correction, upperHz])
  const beforeFineTune = useMemo(() => {
    if (!history) return
    const before = overlay ? add(history, overlay) : history
    return before.some((gain, i) => Math.abs(gain - graphCurve[i]) >= 1e-6) ? before : undefined
  }, [history, overlay, graphCurve])
  const manualReference = !!overlay && !beforeFineTune
  const adjustment = fine && (probe ?? (last?.fineTune && last))
  const repeatBlocked = upperHz !== undefined && !!last?.range && last.range.lowHz >= upperHz
  const adjustmentLabel = useMemo(() => adjustment && adjustmentName(adjustment), [adjustment])
  const { matchMode, chooseMatch } = useMatchMode(rounds, onBalance ? initial : undefined, upperHz)

  const [test, setTrial] = useState<Trial | null>(null)
  const [requestedChannel, setChannel] = useState<Channel>(0), [heard, setHeard] = useState(0)
  const [trim, setTrim] = useState<{ pairKey: symbol; db: number } | null>(null)
  const countedManualTrim = useRef<symbol | null>(null)
  const sharing = useResearchEnabled()
  const [fileNumber] = useState(() => fileNumbers(choices))
  const [roundMusic] = useState(() => new Set<TrackKey>())
  const [localTracks] = useState(() => new Set<TrackKey>())
  const bestSupport = useRef<number | undefined>(undefined)
  const left = profiles[pair[0]], right = profiles[pair[1]]
  const diff = useMemo(() => {
    if (!compare || !left.curve || !right.curve) return null
    const a = { curve: left.curve, right: left.right }, b = { curve: right.curve, right: right.right }
    return { a, b, ...musicContrast(a.curve, b.curve, a.right, b.right) }
  }, [compare, left.curve, right.curve, left.right, right.right])
  // The gain reference belongs to the pair, never to the blind order or the playing side.
  // With identical endpoints Adaptive and Full only use the playing curve. Ignore
  // manual drag previews here, but key the reference on the committed filters and
  // rate so the player eases out any passage or live gain offset on commit.
  const referenceTotal = exploring && usesMusicMatch(matchMode) ? withoutManual : total
  const sliderManual = direction ? manual : null
  const endpoints = useMemo(() => {
    if (pad) return pad.endpoints
    if (checkedPair) return checkedPair
    if (refinedPair) return refinedPair
    if (diff) return { center: diff.a, a: diff.a, b: diff.b }
    const center = { curve: referenceTotal }
    if (!direction) return { center, a: center, b: center }
    const a = { curve: previewEQ(correction, rawPreference, direction, -1, upperHz, sliderManual, compensation) }
    const b = { curve: previewEQ(correction, rawPreference, direction, 1, upperHz, sliderManual, compensation) }
    return { center, a, b }
  }, [pad, checkedPair, refinedPair, diff, referenceTotal, correction, rawPreference, direction, upperHz, sliderManual, compensation, session.manual, session.fit.rate])
  // Reopening a round or selecting a new pair starts fresh even if the curves are identical.
  const pairSelection = compare ? pair : choices
  const pairKey = useMemo(() => Symbol(), [resume, endpoints, pairSelection])
  const trial = test?.pairKey === pairKey ? test : null
  const channel = requestedChannel === 2 && !trial ? 0 : requestedChannel
  const manualDb = matchMode === 'manual' && trim?.pairKey === pairKey ? trim.db : 0
  const blend = matchMode === 'manual' && !compare && (direction || review) ? value : undefined
  const stereo = compare ? undefined : session.stereo
  const listeningPair = useMemo(() => {
    if (!stereo) return endpoints
    const center = channels(endpoints.center.curve, stereo)
    return {
      center,
      a: endpoints.a === endpoints.center ? center : channels(endpoints.a.curve, stereo),
      b: endpoints.b === endpoints.center ? center : channels(endpoints.b.curve, stereo),
      corners: pad?.endpoints.corners.map(corner => channels(corner.curve, stereo)),
    }
  }, [endpoints, stereo, pad])
  const adjustmentKey = useMemo(() => Symbol(), [withoutManual, session.manual, session.fit.rate, stereo])
  const match = useMemo<MatchComparison>(() => {
    const reference: MatchComparison = { mode: pad && matchMode === 'manual' ? 'off' : matchMode, ...listeningPair }
    if (exploring && !usesMusicMatch(reference.mode)) reference.adjustment = adjustmentKey
    if (reference.mode === 'manual') {
      reference.manualDb = manualDb
      if (blend !== undefined) reference.position = blend
    }
    return reference
  }, [matchMode, listeningPair, manualDb, blend, pad, exploring, adjustmentKey])
  const balance = useMemo(() => {
    if (!direction && !review) return total
    if (!value) return endpoints.center.curve
    if (value === -1) return endpoints.a.curve
    if (value === 1) return endpoints.b.curve
    return review ? reviewCurve(endpoints, value)
      : previewEQ(correction, rawPreference, direction!, value, upperHz, manual, compensation)
  }, [correction, rawPreference, compensation, direction, review, value, upperHz, manual, total, endpoints])
  const same = diff?.same
  const ordered = trial?.flip ? [right, left] : [left, right]
  const side = compare ? (channel === 2 ? trial!.x : channel) : null
  const selected = side === null ? null : ordered[side]
  const curve = selected ? selected.curve : pad && !hearSaved ? padCurve : beforeRefinement ?? balance
  const empty = compare && pair[0] === pair[1]
  // In Try EQs, music can be added before an EQ is picked.
  const idle = empty && !trying
  const alternate = diff && !empty ? (selected === left ? diff.b : diff.a)
    : refinedPair && (beforeRefinement ? listeningPair.b : listeningPair.a)
  // A new draw or label matters even if it resolves to the same EQ (including X).
  const blindCue = useMemo(() => trial && trial.vote === null ? Symbol() : undefined, [trial, channel])
  // Keep the same excerpt when moving from solo to a full-mix adjustment,
  // or from one published EQ to the next.
  const focus = pad?.horizontal ?? checkedPair?.focus ?? (compare ? trying ? undefined : diff?.focus : onBalance ? direction : undefined)
  const playing = useMemo<MusicProfile>(() => {
    if (!stereo || !curve) return { curve: curve ?? idCurve, right: selected?.right }
    if (curve === endpoints.center.curve) return listeningPair.center
    if (curve === endpoints.a.curve) return listeningPair.a
    if (curve === endpoints.b.curve) return listeningPair.b
    return channels(curve, stereo)
  }, [curve, selected?.right, stereo, endpoints, listeningPair])
  // Subscribe before the deck can request the first filter for this pair.
  // A continuous drag can pass through several audible settings before it stops.
  const drafts = useMemo(() => new WeakMap<Curve, number>(), [pairKey, stereo])
  useLayoutEffect(() => {
    if (compare || !direction) return
    player.onDraft = curve => {
      const side = drafts.get(curve)
      if (side) audition(side)
    }
    return () => { player.onDraft = undefined }
  }, [compare, direction, drafts])
  const deck = useDeck(active && !!curve && !idle, muted, resume, playing.curve, focus ?? idCurve, match, playing.right,
    exploring ? selection : null, alternate, firstRound && !complete && !last && !manual, !!review || !!pad, pad?.vertical, blindCue, session.name)
  // Record evidence with the audible side, before even a queued save can
  // use it. Changing research consent must not erase the local evidence.
  useLayoutEffect(() => {
    localTracks.clear()
    bestSupport.current = undefined
  }, [pairKey, stereo, localTracks])
  useLayoutEffect(() => {
    roundMusic.clear()
  }, [pairKey, stereo, roundMusic, sharing])
  const audition = useEffectEvent((side: number) => {
    const track = deck.heardTrack
    if (track === null) return
    setHeard(mask => mask | side)
    if (!onBalance && !sharing) return
    const key = track instanceof File ? fileNumber(track) : track
    if (sharing) roundMusic.add(key)
    if (!onBalance) return
    if (localTracks.size < 32) localTracks.add(key)
    const support = deck.balanceSupport?.()
    if (support !== undefined) bestSupport.current = Math.max(bestSupport.current ?? 0, support)
  })
  // The slider leads the audio while filters are being built. An abandoned
  // setting must not count towards either the vote or the song evidence.
  const [applied, setApplied] = useState<{ tuning: symbol; profile: MusicProfile; match: MatchComparison }>()
  const assessing = compare || !!direction && value !== 0
  useLayoutEffect(() => {
    if (!assessing || !deck.audible) return
    const tuning = deck.tuning, side = value < 0 ? 1 : 2
    if (!compare) drafts.set(playing.curve, side)
    return player.whenTuned(() => {
      if (!compare) audition(side)
      setApplied({ tuning, profile: playing, match })
    })
  }, [assessing, deck.audible, deck.tuning, playing, match, compare, drafts, value])
  const hearing = deck.audible && applied?.tuning === deck.tuning
  const soloActive = useRef(false)
  soloActive.current = deck.solo
  const previewSolo = useCallback((range: ChoiceRange) => {
    if (soloActive.current) player.setSolo(range)
  }, [])
  const fixed = !!deck.reviewSource
  const reviewReady = deck.ready && !!deck.reviewLoop && !checkedPair?.same
  const reviewCeiling = useMemo(() => checkedPair
    ? graphCeiling([checkedPair.a, checkedPair.b, { curve: total }]) : 0, [checkedPair, total])
  const padWeak = useMemo(() => pad && fixed && !deck.reviewCoverage(pad.horizontal, pad.midpoint, pad.vertical),
    [pad, fixed, deck.reviewCoverage])
  const needsMarks = onBalance || fine
  const audibleMarks = useMemo(() => needsMarks ? reviewableMarks(marks, upperHz) : [], [needsMarks, marks, upperHz])
  const offerPair = exploring && layer === 'correction' && marks.length > 1
  const canReview = audibleMarks.some(Boolean)
  const demo = useFineDemo({ open: fine && shown, free: exploring && !manualOpen && !(layer === 'correction' && canReview), playing: deck.playing, marks: canReview })
  const coverage = fixed ? deck.reviewCoverage : undefined
  const pairSuggestion = useMemo(() => offerPair ? suggestAxes(session, strengths, total, coverage) : undefined,
    [offerPair, session, strengths, total, coverage])
  const weakPassage = useMemo(() => checkedPair && fixed && reviewReady && !deck.reviewCoverage(checkedPair.focus, checkedPair.center.curve),
    [checkedPair, fixed, reviewReady, deck.reviewCoverage])
  const abx = trial?.mode === 'Match X', answered = trial && trial.vote !== null
  const unchanged = !profiles[1].curve
  const currentSide = compare ? letters[channel] : value < 0 ? 'A' : value > 0 ? 'B' : undefined

  useEffect(() => {
    // A fresh pair is committed for each upload, even when reopening the same file.
    if (!uploaded || !pairRow.current) return
    pairRow.current.focus({ preventScroll: true })
    pairRow.current.scrollIntoView({ block: 'center' })
  }, [pair, uploaded])

  const sharedKey = shared?.key
  useLayoutEffect(() => {
    if (!sharedKey) return
    setTrial(null); setHeard(0); setChannel(1)
    void deck.start()
  }, [sharedKey])
  // Count time on the published EQ across A/B switches. In a blind test, wait for the answer.
  const playingShared = !!shared && hearing && !blindCue && side !== null && pair[trial?.flip ? 1 - side : side] === shared.index
  const sharedTime = useRef<{ key?: object; ms: number }>({ ms: 0 })
  useEffect(() => {
    if (!playingShared || !onHeard) return
    if (sharedTime.current.key !== sharedKey) sharedTime.current = { key: sharedKey, ms: 0 }
    const time = sharedTime.current, since = performance.now()
    const timer = window.setTimeout(onHeard, Math.max(0, heardMs - time.ms))
    return () => {
      clearTimeout(timer)
      time.ms += performance.now() - since
    }
  }, [playingShared, sharedKey, onHeard])

  useLayoutEffect(() => {
    // Never carry an unfinished comparison into a different stage.
    preview(null)
  }, [fine, onBalance])
  useLayoutEffect(() => {
    // A changed mix or frequency limit needs a fresh question. Changing the
    // song, the loop or the slider does not.
    if (onBalance) preview(null)
  }, [onBalance, upperHz, reviews, session.manual, session.fit.rate, session.stereo])
  useLayoutEffect(() => {
    if (onBalance && wasChoosing.current && !deck.choosing) {
      heading.current?.focus({ preventScroll: true })
      window.scrollTo(0, 0)
    }
    wasChoosing.current = deck.choosing
  }, [onBalance, deck.choosing])
  useLayoutEffect(() => {
    setPicked(previous => previous.size ? new Set() : previous)
    closePad()
    preview(null)
  }, [session.base, marks, sweepMode])
  useLayoutEffect(() => {
    if (editing && !axes) closePad()
  }, [editing, axes])
  useLayoutEffect(() => {
    if (checking && !review) preview(null)
  }, [checking, review])
  useLayoutEffect(() => { if (outside) preview(null) }, [outside])
  // The offer, the slider and the result replace the control that opened them.
  const previousFlow = useRef(flow)
  useLayoutEffect(() => {
    const prior = previousFlow.current
    previousFlow.current = flow
    if (!prior || !flow || prior.phase === flow.phase && (!refining || prior.completed === flow.completed)) return
    question.current?.focus({ preventScroll: true })
    question.current?.scrollIntoView({ block: 'nearest' })
  }, [flow, refining])
  useLayoutEffect(() => {
    // When the editor replaces the explorer (or vice versa), the old control
    // unmounts. Keep keyboard focus and the current task below the sticky bar.
    const target = fine && (!exploring ? question.current : wasAdjusting.current &&
      (heading.current?.closest('.mu')?.querySelector<HTMLElement>('.mu-views [aria-pressed=true], .ft-adjust') ?? heading.current))
    if (target) {
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'nearest' })
    }
    wasAdjusting.current = fine && !exploring
  }, [fine, exploring])
  useEffect(() => {
    setTrial(null); setChannel(0); setHeard(0)
  }, [compare, choices, reviews, session.base, marks, sweepMode, direction, upperHz])
  // A new passage needs a fresh listen, not a new draw or a reveal.
  const blindPassage = trial && !answered ? deck.reviewLoop : null
  useLayoutEffect(() => {
    if (trial && !answered) setHeard(0)
  }, [blindPassage, trial, answered])
  // Don't carry an audible side across pairs or in from a Balance round.
  const heardPair = useRef<{ key: symbol; sides: number } | null>(null)
  useEffect(() => {
    if (!hearing) return
    if (compare) {
      // Analytics never resets or supplies the blind test's eligibility mask.
      if (channel !== 2) {
        if (heardPair.current?.key !== pairKey) heardPair.current = { key: pairKey, sides: 0 }
        const played = heardPair.current
        if (played.sides !== 3) {
          played.sides |= 1 << channel
          if (played.sides === 3) countAction('compare_heard')
        }
      }
      // Count the new A even if the previous round ended on A, but not a
      // label skipped over before the blind transition has settled.
      if (!blindCue) return
      const timer = window.setTimeout(() => setHeard(mask => mask | (1 << channel)), 180)
      return () => clearTimeout(timer)
    }
  }, [hearing, compare, channel, blindCue, blindPassage, pairKey, choices, session.base, marks, direction, upperHz, matchMode, manualDb])

  function changeMatchMode(next: MatchMode) {
    if (matchMode === next) return
    chooseMatch(next)
    // Keep the blind assignment, but hear all sides under the same conditions before voting.
    if (trial && !answered) setHeard(0)
  }
  function preview(next: Probe | null) {
    setProbe(next); setChecking(null); setStronger(false); setValue(0); setRecall(null)
    setHeard(0)
  }
  function closePad() {
    setEditing(null); setPoint(null); setHearSaved(false)
  }
  function openPad(next: Axes) {
    setManualOpen(false)
    setGraphLayer('correction')
    setPicked(new Set([...next[0], ...next[1]]))
    setEditing({ axes: next, strengths, upperHz })
    setPoint(null)
    setHearSaved(false)
    countAction('review_start')
  }
  function movePad(next: Point) {
    setHearSaved(false)
    setPoint(next)
    if (!deck.playing) void deck.start()
  }
  function savePad() {
    if (!axes || !draft?.change || hearSaved) return
    const review = padReview(axes, draft.change, choices.length)
    update({ reviews: [...(reviews ?? []), review], balanceEnd: balanceEnd ?? choices.length })
    closePad()
    countAction('review_save')
  }
  function checkMarks(indices: number[]) {
    preview(null)
    const groups = splitMarks(marks, strengths, indices)
    if (groups) return openPad(groups)
    setGraphLayer('correction')
    setManualOpen(false)
    setPicked(new Set(indices))
    setChecking(indices)
    setValue(strengths[indices[0]] * 2 - 1)
    countAction('review_start')
  }
  const manualStrength = review && strengthAt(value)
  const strengthSlider = manualStrength === null ? undefined : `${Math.round(manualStrength * 100)}% of the sweep amount`
  const changedStrength = review && manualStrength !== null && Math.abs(manualStrength - strengths[review[0]]) > 1e-8
  function saveReview() {
    if (!review || manualStrength === null || !reviewReady || !changedStrength) return
    const next = withReview(session, review, manualStrength)
    update({ reviews: next.reviews, balanceEnd: next.balanceEnd })
    preview(null)
    countAction('review_save')
  }
  function setStrength(indices: number[], strength: 0 | 1 | 'restore') {
    const review = strength === 'restore' ? restoreMarks(session, indices)
      : strength === 0 ? turnOffMarks(indices, strengths, choices.length)
      : { indices, guided: false as const, after: choices.length, local: 'set' as const, strength, direct: true as const }
    update({ reviews: [...(reviews ?? []), review], balanceEnd: balanceEnd ?? choices.length })
  }
  function undoFine() {
    let at: FineHistory, edit: FineStep['edit']
    if (lastReview) {
      at = { choices, reviews: reviews!.length === 1 ? undefined : reviews!.slice(0, -1), balanceEnd }
      edit = { review: lastReview }
    } else if (last?.fineTune) {
      const previous = choices.slice(0, -1)
      at = { choices: previous, reviews, balanceEnd: balanceEnd === undefined ? undefined : Math.min(balanceEnd, previous.length) }
      edit = { choice: last }
    } else return
    setFuture({ at, step: { edit, balanceEnd, sweepUndo: session.sweepUndo, next: redoStep } })
    setValue(0)
    update(at)
  }
  function redoFine() {
    if (!redoStep) return
    const { edit, next, balanceEnd, sweepUndo } = redoStep
    const at = { choices, reviews, balanceEnd }
    if ('choice' in edit) at.choices = [...choices, edit.choice]
    else at.reviews = [...(reviews ?? []), edit.review]
    setFuture(next && { at, step: next })
    setValue(0)
    update({ ...at, sweepUndo })
  }
  function tryPair(kind: Focus, variant: number) {
    const nextSeed = 3 * Math.floor(Math.random() * 1e8) + variant % 3
    preview({ direction: focusDirection(kind, nextSeed), fineTune: fine })
  }
  function tryRange(band: ChoiceRange, alternate = false) {
    // Seed zero centers the first pair exactly on the chosen band.
    const direction = rangeDirection(band.lowHz, band.highHz, alternate ? 1 + Math.floor(Math.random() * 1e8) : 0)
    preview({ direction, range: band, fineTune: true })
  }
  function compareSaved() {
    if (!pair.includes(1) && !unchanged) setPair([profiles[4].curve ? 4 : 0, 1])
    go('Compare')
  }
  function move(t: number, endpoint = false) {
    // Switching A → B → slider must return to the last deliberate setting,
    // not to the first endpoint.
    if (guided) setRecall(endpoint ? recall ?? value : null)
    setValue(Math.round(clamp(t, -1, 1) * 100) / 100)
    if (!deck.playing) void deck.start()
  }
  function playSide(t: number) {
    if (!review) return move(t, true)
    if (!reviewReady) return
    if (deck.live) return move(t)
    setValue(t)
    deck.replay()
  }
  const settled = !value || (deck.audible ? hearing : applied?.profile === playing && applied.match === match)
  // A round compares two sounds, so any answer takes a listen to both. Fine tune changes a sound you already know.
  const canChoose = deck.ready && !atCapacity && (fine ? !!value : heard === 3) && (settled || deck.audible)
  // The sound follows the slider by a moment. Keep a click made in between and save
  // once that setting is heard, instead of graying out the button on every move.
  const [queued, setQueued] = useState<symbol>()
  useLayoutEffect(() => {
    if (!queued) return
    const same = canChoose && deck.audible && queued === deck.tuning
    if (same && !settled) return
    setQueued(undefined)
    if (same) save()
  })
  function save() {
    if (!direction || !canChoose) return
    if (!settled) return setQueued(deck.tuning)
    const music = sharing && roundMusic.size ? [...roundMusic] : undefined
    const choice: Session['choices'][number] = fine ? { direction, value, range, fineTune: true, music } : {
      direction, value, music,
      balance: { version: 3, upperHz, support: bestSupport.current, tracks: [...localTracks] },
    }
    if (refining) {
      preview(null)
      update(saveRefinement(session, choice))
      countAction('balance_choice')
      return
    }
    const next = [...choices, choice]
    if (fine) {
      // Show the change even if the user was inspecting Correction.
      setManualOpen(false)
      if (graphLayer === 'correction' || graphLayer === 'manual') setGraphLayer('preference')
      preview(null)
    } else {
      submitted.current = next
      // Rank once, on submission. The new probe is independent of every
      // subsequent deck update, including selection of its own best loop.
      const ranked = deck.balanceSupport && propose(next, seed, upperHz, deck.balanceSupport)
      preview(ranked && !ranked.done ? { direction: ranked.direction, fineTune: false } : null)
    }
    update({ choices: next, balanceEnd: fine ? balanceEnd ?? choices.length : undefined })
    countAction(fine ? 'fine_adjust' : 'balance_choice')
  }
  function finishEarly() {
    preview(null)
    if (refining) return update(finishRefining(session))
    update({ balanceEnd: choices.length, finishedEarly: rounds ? true : undefined })
    if (rounds) countAction('balance_finish')
  }
  function undoBalance() {
    if (last?.balance?.refine) {
      preview(null)
      update(undoRefinement(session))
    } else if (last) {
      update({ choices: choices.slice(0, -1), balanceEnd: undefined })
      // Reopen the exact question, unless its contrast predates a cutoff change.
      preview(last.balance?.upperHz === upperHz ? { direction: last.direction, fineTune: false } : null)
    }
  }
  function repeat() {
    if (!last?.fineTune) return
    if (last.range) setSelection(normalizeRange(last.range))
    preview({ direction: last.direction, fineTune: true, range: last.range })
  }
  function listen(ch: Channel) {
    if (!deck.ready || !diff || (ch === 2 && !abx)) return
    setChannel(ch); void deck.start()
  }
  function listenRefinement(side: Side) {
    selectRefinement(side)
    void deck.start()
  }
  function changeTest(next: Trial | null) {
    // Only reassign labels. The deck keeps its current transport and clock.
    setHeard(0); setChannel(0); setTrial(next)
  }
  function vote(pick: Side | 'tie') {
    if (!trial) return
    const wins: [number, number] = [...trial.wins]
    if (!abx && pick !== 'tie') wins[trial.flip ? 1 - pick : pick]++
    setTrial({ ...trial, wins, vote: pick, hits: trial.hits + Number(abx && pick === trial.x),
      ties: trial.ties + Number(pick === 'tie'), rounds: trial.rounds + 1 })
  }

  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return
    const target = e.target as HTMLElement
    const key = e.key.toLowerCase()
    if (document.querySelector('dialog[open], .mu-wave[data-dragging], input[type=range]:active')) return
    if (deck.choosing) {
      if (key === 'escape' && !e.repeat) deck.back?.()
      return
    }
    const clearPointerFocus = () => {
      if (pointerButton.current && pointerButton.current === document.activeElement) {
        pointerButton.current.blur()
        pointerButton.current = null
      }
    }
    // Escape closes an open list. It shouldn’t stop the music as well.
    if (target.closest('select')) return
    if (key === 'escape') { clearPointerFocus(); demo.end(); deck.stop(); return }
    if (target.closest('select,textarea,input:not([type=range]),[contenteditable]')) return
    if (key === ' ' && deck.hasSource && (!target.closest('button,label,summary') || target === pointerButton.current)) {
      e.preventDefault(); clearPointerFocus(); if (!e.repeat) deck.toggle()
    } else if (key === 'a' || key === 'b' || (compare && abx && key === 'x')) {
      if (e.repeat || !deck.ready) return
      clearPointerFocus()
      if (compare) listen(key === 'a' ? 0 : key === 'b' ? 1 : 2)
      else if (refinedPair) listenRefinement(key === 'a' ? 0 : 1)
      else if (pad) { setHearSaved(key === 'a'); void deck.start() }
      else if (direction || review) playSide(key === 'a' ? -1 : 1)
    } else if (guided && deck.ready && key === 's' && recall !== null) {
      if (!e.repeat) { clearPointerFocus(); move(recall) }
    } else if (deck.ready && !target.closest('input[type=range],[role=slider]')) {
      if ((direction || review && reviewReady) && key === '0') { clearPointerFocus(); move(0) }
      else if (!deck.solo && !e.shiftKey && (key === 'arrowleft' || key === 'arrowright')) {
        e.preventDefault(); clearPointerFocus(); deck.skip(key === 'arrowleft' ? -5 : 5)
      }
    }
  })
  useEffect(() => {
    if (!active || idle) return
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [active, idle])

  if (deck.choosing) return deck.panel

  const spectrum = fine && deck.audible && <MusicSpectrum />
  const addEQ = compare && onImport && !trial && <CompareEQ key={`${pair[0]}:${pair[1]}`}
    onImport={profile => { changeTest(null); onImport(profile) }} />
  // Only the digits may change while a slider moves, never the place of the words around them.
  const playback = <span className="mu-playing" data-side={currentSide}>
    {compare ? <>{deck.playing ? 'Playing' : 'Selected'} · {letters[channel]}</>
      : value ? <><span className="mu-percent">{Math.round(Math.abs(value) * 100)}%</span> toward {value < 0 ? 'A' : 'B'}</> : 'Center'}
  </span>
  const modes = compare && diff && !same && <div className="seg" role="group" aria-label="Listening mode">
    {(['Listen', 'Blind pick', 'Match X'] as const).map(mode => <button key={mode} aria-pressed={mode === (trial?.mode ?? 'Listen')}
      onClick={() => {
        if (mode !== (trial?.mode ?? 'Listen')) {
          changeTest(mode === 'Listen' ? null : shuffle(mode, pairKey))
          if (mode === 'Blind pick') countAction('compare_blind')
          else if (mode === 'Match X') countAction('compare_match')
        }
      }}>{mode}</button>)}
  </div>

  const strengthSetting = onBalance && audibleMarks.some(Boolean) && <SweepStrength session={session} update={update} inHeader={short} dialog={strengthDialog} />
  if (strengthOpen && !strengthSetting) setStrengthOpen(false)
  const canResume = !refined && !proposal?.done && rounds < roundLimit
  // Only undo the latest decision on the stage that recorded it.
  const canUndoBalance = refining ? flow.completed > 0 : !lastReview && last && !last.fineTune
  const canUndoFine = !!lastReview || !!last?.fineTune
  const fineControls = (canUndoFine || redoStep) && <>
    <button className="ghost" disabled={!canUndoFine} onClick={undoFine}><Icon name="undo" size={15}/> Undo</button>
    {redoStep && <button className="ghost" onClick={redoFine}><Icon name="redo" size={15}/> Redo</button>}
  </>
  // Undo doesn't cover manual filters, so don't offer it while they're being edited.
  // Keep its place, so opening the filters doesn't move the page.
  const result = exploring && fineControls && <div className="row wrap mu-result" style={manualOpen ? { visibility: 'hidden' } : undefined}>
    {fineControls}
    {canUndoFine && (lastReview ? <>
      <span role="status"><Icon name="check" size={16}/> {lastReview.second
        ? `${lastReview.indices.length + lastReview.second.indices.length} marks saved`
        : <>{reviewedSpot} · {lastReview.strength === null ? 'No change'
          : lastReview.strength === 0 ? 'Off' : lastReview.local === 'scale'
          ? lastReview.strength === 1 ? 'Restored' : `Reduced by ${Math.round(100 * (1 - lastReview.strength))}%`
          : `${Math.round(100 * lastReview.strength)}% kept`}</>}</span>
      <button className="ghost" disabled={!deck.ready} onClick={() => lastReview.second
        ? openPad([lastReview.indices, lastReview.second.indices]) : checkMarks(lastReview.indices)}><Icon name="loop" size={15}/> Edit</button>
    </> : <>
      <span role="status"><Icon name="check" size={16} />{last?.value ? 'Saved' : 'No change'} · {adjustmentLabel}</span>
      <button className="ghost" onClick={repeat} disabled={atCapacity || repeatBlocked}
        title={repeatBlocked ? 'This range is above the upper EQ limit in Settings.' : 'Compare the same range again, starting from your current EQ.'}>
        <Icon name="loop" size={15} /> Adjust again
      </button>
    </>)}
  </div>
  const keys = deck.hasSource && <span className="mu-keys"><kbd>Space</kbd> {deck.live ? 'Mute' : 'Play'} <kbd data-side="A">A</kbd><kbd data-side="B">B</kbd>{abx && <kbd>X</kbd>} Switch{guided && <> <kbd>S</kbd> Back to slider</>}</span>
  const heardAll = heard === (abx ? 7 : 3)
  const playlist = <a className="button ghost mu-exit" {...playlistLink}><Icon name="music" size={17} /> Playlist</a>
  // Space controls playback after a pointer click, but activates a button reached by Tab.
  return <div className="mu" data-fine={fine || undefined} data-short={short || undefined} onBlurCapture={() => { pointerButton.current = null }}
    onClickCapture={e => {
      pointerButton.current = e.detail ? (e.target as Element).closest('button') : null
      // Using anything here ends the demo, so it never plays beside something real. Its own button does that by itself.
      if ((e.target as Element).closest('button:not([data-demo]), a, input, select, label')) demo.end()
    }}>
    <div className="mu-screen" data-trying={trying || undefined}>
    <header className="stage-head" data-refining={refining || undefined}>
      <div className="row wrap mu-title">
        <h1 ref={heading} tabIndex={-1}>{compare ? 'Compare' : fine ? 'Fine tune' : 'Balance'}</h1>
        {onBalance && <div className="mu-round">
          <span className="mu-progress" role="status">
            {refining ? <>Extra comparison {flow.completed + 1} <small>· {flow.limit} max</small></>
              : complete ? <><Icon name="check" size={17} />{rounds ? `${rounds} ${rounds === 1 ? 'round' : 'rounds'} saved` : 'Guided rounds paused'}</>
              : <>Round {rounds + 1} <small>· {roundLimit} max</small></>}
          </span>
          {canUndoBalance && <button className="ghost" onClick={undoBalance}
            aria-label={last?.balance?.refine ? 'Undo last refinement comparison' : undefined}>
            <Icon name="undo" size={15}/> {last?.balance?.refine ? 'Undo' : 'Undo round'}
          </button>}
        </div>}
      </div>
      {onBalance && <div className="mu-exits">
        {short && strengthSetting}
        <button className="ghost mu-exit mu-music" onClick={deck.openGuide}>
          <Icon name="music" size={17} /> <span>Music &amp; playlist</span>
        </button>
        {direction && <button className="ghost mu-exit"
          title={refining ? 'Keep any saved comparisons and skip this one.' : 'Keep saved choices and skip this round. You can resume later.'}
          onClick={finishEarly}>Finish early <Icon name="next" size={16} /></button>}
      </div>}
      {exploring && hasCorrection && audibleMarks.some(Boolean) && <div className="seg mu-views" role="group" aria-label="Fine tune mode">
        <button aria-pressed={layer !== 'correction'} onClick={() => { if (layer === 'correction') setGraphLayer('both') }}>
          <Icon name="peak" size={20} />Adjust a range
        </button>
        <button aria-pressed={layer === 'correction'} onClick={() => { setManualOpen(false); setGraphLayer('correction') }}>
          <Icon name="wave" size={20} />Review sweep marks
        </button>
      </div>}
      {exploring && <div className="mu-exits">
        {playlist}
        <button className="ghost mu-exit" onClick={compareSaved}>
          {manual || reviews?.length || choices.some(choice => choice.fineTune && choice.value) ? 'Finish fine tuning' : 'Skip fine tuning'} <Icon name="next" size={16} />
        </button>
      </div>}
      {fine && !exploring && <span className="mu-progress">{review || pad ? 'Sweep check' : adjustmentLabel} <small>Full mix</small></span>}
      {compare && tryEQs && <div className="seg mu-views" role="group" aria-label="EQs to compare">
        <button aria-pressed={!trying} onClick={() => go('Compare')}><Icon name="peak" size={20} />Your EQ</button>
        <button aria-pressed={trying} onClick={tryEQs}><Icon name="people" size={19} />Try EQs</button>
      </div>}
      {compare && <div className="mu-exits is-key">
        {playlist}
        {!unchanged && <button onClick={() => go('Export')}>Export tuning <Icon name="next" /></button>}
      </div>}
    </header>
    {strengthOpen && strengthSetting && <SweepStrengthDialog session={session} update={update} inHeader={short} close={() => setStrengthOpen(false)} />}
    {atCapacity && !compare && !review && !pad && <p role="status">This session has reached the limit of {choiceLimit} listening choices. Undo a choice or use Sessions → Retry Balance to start a copy with your sweep marks.</p>}
    {idle ? <p>Your tuning matches the original.</p> : deck.panel}
    {trying && published}
    {!short && strengthSetting}
    {pad ? <section className="mu-listen">
      <div className="row wrap mu-question">
        <div>
          <h2 tabIndex={-1} ref={question}>How much of each correction sounds best?</h2>
          <p>{pad.start.x === null || pad.start.y === null
            ? 'Mixed keeps each mark’s saved strength. Move that axis or enter a percentage to set the whole group.'
            : 'Drag the dot or enter percentages. At 100% you hear the amount you set in Sweep.'}</p>
        </div>
      </div>
      <RefinePad {...(point ?? pad.start)} labels={pad.labels} members={pad.members} original={total} current={padCurve}
        ceiling={pad.ceiling} backdrop={spectrum} onChange={movePad} listen={<div className="seg" role="group" aria-label="Listen to sweep adjustments">
          <button aria-pressed={hearSaved} disabled={!deck.ready} onClick={() => { setHearSaved(true); void deck.start() }}>A · Saved</button>
          <button aria-pressed={!hearSaved} disabled={!deck.ready} onClick={() => { setHearSaved(false); void deck.start() }}>B · Preview</button>
        </div>}>
        <div className="row mu-decide">
          <small role="status">{pad.inaudible ? 'These marks have no effect within your EQ limits.'
            : hearSaved ? 'Switch to Preview to hear and save your changes.'
            : pad.limited ? 'Changes outside your EQ limits won’t be saved.'
            : padWeak ? 'Try another passage if you can’t hear both changes.' : null}</small>
          <div className="row mu-actions">
            <button className="ghost" disabled={!draft} onClick={() => { setPoint(null); setHearSaved(false) }}>Reset</button>
            <button onClick={closePad}>Cancel</button>
            <button className="primary" disabled={!deck.ready || !draft?.change || hearSaved} onClick={savePad}>Save changes <Icon name="check" size={16} /></button>
          </div>
        </div>
      </RefinePad>
    </section> : exploring ? shown && <>
      <FineTune curve={graphCurve} before={manualReference ? withoutManual : beforeFineTune} manualReference={manualReference}
        backdrop={spectrum} range={selection} upperHz={upperHz} onRangeChange={setSelection} onSoloPreview={previewSolo}
        layer={layer} setLayer={hasCorrection || filters.length ? setGraphLayer : undefined} hasBase={!!session.base.length}
        {...{ filters, onFilters, manualOpen, setManualOpen, hasCorrection, result, demo }}
        enabled={active} solo={deck.solo} onSoloChange={deck.setSolo} ready={deck.loaded} onTry={() => tryRange(selection)}
        review={{ marks, strengths, audibleMarks, fixed, picked, setPicked, pairSuggestion, onTry: checkMarks,
          options: <SweepStrength session={session} update={update} compact
            onReset={reviews?.some(r => r.strength !== null) && strengths.some((s, i) => audibleMarks[i] && s !== 1)
              ? () => setStrength(strengths.flatMap((s, i) => audibleMarks[i] && s !== 1 ? [i] : []), 1) : undefined} />,
          onSet: setStrength }}
        panels={panels} presets={<BroadPresets panels={panels} onChoose={tryPair} />} />
    </> : complete ? <section className="mu-complete">
      <h2 ref={question} tabIndex={-1}>{unchanged ? 'Your tuning matches the original' : !rounds ? 'Your current tuning' : canResume ? 'Balance paused' : 'Balance complete'}</h2>
      {!unchanged && shown && <BalanceSound session={session} correction={correction} total={beforeRefinement ?? total} preferences={preferences} manual={manual} />}
      <div className="row mu-decide">
        <div>
          {!unchanged && <p>If something still sounds off{audibleMarks.some(Boolean) && ', or a sweep correction sounds unnatural'}, you can fix it in Fine tune.</p>}
        </div>
        <div className="row mu-actions">
          <button onClick={compareSaved}>Compare</button>
          <button className="primary" onClick={() => go('Fine tune')}>Fine tune <Icon name="next" /></button>
        </div>
      </div>
      <div className="row wrap mu-history">
        {canResume ? <button className="ghost" onClick={() => update({ balanceEnd: undefined })}>Resume guided rounds</button>
          : !lastReview && proposal?.reason === 'ties' && <small>Balance stopped after two ties.</small>}
      </div>
      {(offer || refined) && <div className="mu-options" role="group" aria-label="Optional listening checks">
        {offer && <RefinementOffer plan={offer} start={() => { preview(null); update(startRefining(session)) }} />}
        {refined && <RefinementResult completed={flow.completed} before={!!beforeRefinement} ready={deck.ready}
          listen={listenRefinement} revert={() => { preview(null); update(revertRefinement(session)) }} />}
      </div>}
    </section> : review ? <section className="mu-balance">
      <div className="row mu-question">
        <div>
          <h2 ref={question} tabIndex={-1}>{`Adjust ${formatNumber(center(marks[review[0]]))} Hz`}</h2>
          <p>Choose how much of the original correction to keep.</p>
        </div>
      </div>
      <BalanceSlider value={value} move={move} play={playSide} ready={reviewReady} strength={strengthSlider} />
      <div className="row mu-decide">
        <div><span className="mu-playing"><span className="mu-percent">{Math.round(manualStrength! * 100)}%</span> of the sweep amount</span>
          <small role="status">{checkedPair?.same ? 'These marks have no effect within your EQ limits.'
            : weakPassage ? 'The difference may be hard to hear here. Try another passage or song.' : null}</small>
        </div>
        <div className="row mu-actions">
          <button onClick={() => preview(null)}>Cancel</button>
          <button className="primary" onClick={saveReview} disabled={!changedStrength || !reviewReady}>
            Save changes <Icon name="check" size={16} />
          </button>
        </div>
      </div>
      {keys}
      <div className="mu-review-graph">
        <RefineGraph original={total} current={balance} ceiling={reviewCeiling} backdrop={spectrum} />
      </div>
    </section> : !compare ? <section className="mu-balance">
      <div className="mu-question">
        <div>
          <h2 ref={question} tabIndex={-1}>Where does it sound best?</h2>
          <p aria-live="polite">{refining ? 'Listen to how the bass, voices and treble fit together.'
            : range ? 'Listen to how this range fits with the rest of the music.' : region && cues[region.kind][region.variant]}</p>
        </div>
      </div>
      <BalanceSlider value={value} move={move} play={playSide} ready={deck.ready} />
      <div className="row mu-decide">
        <div>{playback}
          <small>{firstRound ? <>Try A and B, then slide to the sound you <strong className="mu-preference">prefer, even if it’s less familiar.</strong></>
            : fine ? 'The center is your saved sound.'
            : 'Keep center if it sounds best or you can’t decide.'}</small>
        </div>
        <div className="row mu-actions">
          {fine ? <button className="ghost" onClick={() => preview(null)}>Cancel</button>
            : <button disabled={!deck.ready || recall === null || recall === value} aria-keyshortcuts="S"
              onClick={() => recall !== null && move(recall)}>Back to slider</button>}
          <button className="primary" onClick={save} disabled={!canChoose}>
            {fine ? 'Save change' : value ? 'Save choice' : 'Keep center'} <Icon name="check" size={17} />
          </button>
        </div>
      </div>
      {keys}
    </section> : empty ? trying ? <div className="mu-hint">
      <p>Pick an EQ to hear it.</p>
      {addEQ}
    </div> : <div className="row wrap mu-empty">
      {addEQ}
      <button onClick={() => go('Balance')}>Go to Balance <Icon name="next" /></button>
    </div> : <section className="mu-listen">
      <div className="row wrap mu-mode">
        {modes}
        {!trial && <span role="status">{playback}</span>}
      </div>
      {!trial ? <>
        {(!diff || same || uploaded) && <p role="status">{!diff ? 'Your export isn’t ready yet. Choose another EQ to keep listening.'
          : same ? 'These EQs have the same frequency balance. Choose a different EQ.'
          : 'EQ added to A.'}</p>}
        <div className="mu-pair" ref={pairRow} role="group" tabIndex={-1}
          aria-label={uploaded ? `A: ${left.name}. B: ${right.name}.` : 'Sounds A and B'}>{sides.map(side => {
          const profile = profiles[pair[side]]
          return <div key={side} data-side={letters[side]}>
            <button data-side={letters[side]} aria-pressed={channel === side} aria-label={`Play ${letters[side]}: ${profile.name}`} disabled={!deck.ready || !diff}
              data-silent={!deck.ready && !!diff || undefined} onClick={() => listen(side)}>{letters[side]}</button>
            <select aria-label={`Sound ${letters[side]}`} aria-describedby={`mu-source-${side}`} title={profile.name} value={pair[side]} onChange={e => {
              const index = Number(e.target.value)
              setPair(side ? [pair[0], index] : [index, pair[1]]); setChannel(side)
            }}>{profiles.map(({ name, curve }, i) => !curve ? null : <option key={i} value={i} disabled={pair[1 - side] === i}>{name}</option>)}</select>
            <small id={`mu-source-${side}`}>{profile.description}</small>
            {pair[side] === shared?.index && shared.sweep !== undefined && <button className="mu-sweep" role="switch" aria-checked={shared.sweep}
              title="Add your sweep corrections to this EQ" onClick={() => { setSweep?.(!shared.sweep); setChannel(side) }}>
              <Icon name="wave" size={17} />Your sweep<span><Icon name="check" size={12} /></span>
            </button>}
          </div>
        })}</div>
        <div className="row wrap mu-imports">{addEQ}{keys}</div>
      </> : <>
        <div className="mu-question">
          <h2 aria-live="polite">{!answered ? abx ? 'Which sound matches X?' : 'Which sound do you prefer?'
            : abx ? `${trial.vote === trial.x ? 'Correct' : 'Not quite'}, X was ${letters[trial.x]}`
            : trial.vote === 'tie' ? 'No preference' : `You chose ${letters[trial.vote!]}`}</h2>
          <p role="status">{answered && abx ? <><strong>{trial.hits}/{trial.rounds} correct</strong><span className="sr-only">{playback}</span></>
            : <>Trial {trial.rounds + Number(!answered)} · {playback}</>}</p>
        </div>
        {/* The columns and the space below the circles stay the same after an answer, so nothing moves or gives it away. */}
        <div className="mu-blind" data-abx={abx || undefined} aria-live="polite">
          {letters.map((letter, i) => {
            if (i === 2 && !abx) return null
            // Scores follow the EQ, because the letters are shuffled in every trial.
            const eq = i < 2 ? ordered[i] : null, wins = trial.wins[trial.flip ? 1 - i : i]
            return <div key={letter} data-side={answered && !eq ? letters[trial.x] : letter}>
              <button data-side={answered && !eq ? letters[trial.x] : letter} aria-label={`Play ${letter}${answered && eq ? `: ${eq.name}` : ''}`}
                aria-pressed={channel === i} disabled={!deck.ready} onClick={() => listen(i as Channel)}>{letter}
                {!abx && trial.vote === i && <span><Icon name="check" size={18} /></span>}
              </button>
              {answered && eq && <>
                <strong title={eq.name}>{eq.name}</strong>
                {!abx && <span>{wins} {wins === 1 ? 'win' : 'wins'}</span>}
              </>}
            </div>
          })}
          {!answered && <small>Doesn’t affect your saved EQ.</small>}
        </div>
        <div className="mu-vote">
          <div className="row mu-actions">
            {answered ? <button className="primary" onClick={() => changeTest(shuffle(trial.mode, pairKey, trial))}>Next trial <Icon name="next" /></button> : <>
              {sides.map(side => <button key={side} disabled={!heardAll} onClick={() => vote(side)}>{abx ? 'X is' : 'Prefer'} {letters[side]}</button>)}
              {!abx && <button className="ghost" disabled={!heardAll} onClick={() => vote('tie')}>Tie</button>}
            </>}
          </div>
          <small>{answered && (abx ? 'Random guessing averages 50%.' : !!trial.ties && `${trial.ties} ${trial.ties === 1 ? 'tie' : 'ties'}`)}</small>
        </div>
        {keys}
      </>}
    </section>}
    {compare && !empty && !trial && diff && <CompareResponse session={session} a={diff.a.curve} b={diff.b.curve}
      rightA={diff.a.right} rightB={diff.b.right} />}
    </div>
    {/* Only the closed controls share the viewport with the graph. Their panels extend the page. */}
    {editorOpen && <div className="ft-panels" ref={setPanels} />}
    {!empty && <div className="mu-extras">
      <details className="mu-more" key={resume}>
        <summary>
          <span>Listening options <Icon name="chevron" size={15} /></span>
          <small>Loudness: {matchNames[match.mode]}</small>
        </summary>
        <div className="mu-panel">
        <div className="mu-match">
          <div>
            <strong id="mu-match-label">Loudness matching</strong>
            <div className="seg" role="group" aria-labelledby="mu-match-label" aria-describedby={trial ? 'mu-match-help mu-match-lock' : 'mu-match-help'}>
              {matchModes.map(mode => pad && mode === 'manual' ? null : <button key={mode} aria-pressed={match.mode === mode}
                disabled={!!trial && (mode === 'manual' || matchMode === 'manual')}
                onClick={() => changeMatchMode(mode)}>{matchNames[mode]}</button>)}
            </div>
          </div>
          {matchMode === 'manual' && !trial && (compare ? diff && !same : direction || review || refinedPair)
            ? <ManualLevel value={manualDb} change={db => {
              setTrim({ pairKey, db })
              if (db !== 0 && countedManualTrim.current !== pairKey) {
                countedManualTrim.current = pairKey
                countAction('manual_loudness')
              }
            }} />
            : <small id="mu-match-help">
              Matching overall loudness after a bass boost can make vocals quieter.
              {' '}<strong>Adaptive</strong> leaves small differences alone and reduces larger ones.
              {' '}<strong>Full</strong> compensates for the whole estimated difference.
              {' '}<strong>Off</strong> keeps unchanged frequencies at the same level.
              {pad && matchMode === 'manual' && <> Manual matching is off here because the two axes have no single A/B level difference.</>}
              {!pad && <> <strong>Manual</strong> lets you match A and B by ear.</>}
            </small>}
        </div>
        {trial && <small className="mu-match-lock" id="mu-match-lock">Manual levels are locked during blind tests. Return to Listen to adjust them.</small>}
        {direction && !refining && <div className="mu-settings">
          <div>
            {wider === initial ? <strong>Maximum contrast</strong> : <button disabled={!deck.ready} aria-pressed={stronger}
              onClick={() => { setStronger(!stronger); move(value || (stronger ? 0 : -1), true) }}>
              {stronger && <Icon name="check" size={16} />} Stronger contrast
            </button>}
            <small>Make the difference between A and B easier to hear.</small>
          </div>
          <div>
            <button onClick={() => range ? tryRange(range, true) : region && tryPair(region.kind, region.variant + 1)}>Another pair</button>
            <small>Skip this pair without saving a choice.</small>
          </div>
        </div>}
        </div>
      </details>
      {direction && fine && fineControls && <div className="row mu-undo">{fineControls}</div>}
    </div>}
  </div>
}
