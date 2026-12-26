import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { add, type Curve } from './grid'
import { guidedCount, preference } from './inference'
import { combinedGain, sameShape, scopes, withoutSweepGain, type Compiled, type Scope } from './peq'
import { channels, musicProfile, readEQFile, type MusicProfile } from './musicProfile'
import { idCurve, type Session, type Stage } from './session'
import { limitEQ } from './upperEQ'
import { Icon } from './ui'
import './compareEQ.css'

type Imported = { name: string } & MusicProfile
type Profile = { name: string; description: string; curve: Curve | null; right?: Curve }
type Pair = [number, number]
type Selection = { pair: Pair; uploaded: boolean }
// A published EQ picked in the Try EQs view. Each pick has its own key.
// `swept` is its curve with your sweep. `sweep` says whether that's the one playing, if you have a sweep.
export type SharedProfile = Profile & { key: object; swept: Curve; sweep?: boolean }
export type LoadEQ = (profile: Imported) => void
export type Comparison = Selection & {
  profiles: Profile[]; setPair: (pair: Pair) => void
  total: Curve; withoutManual: Curve; onImport: LoadEQ | null
  trying: boolean; shared: { key: object; index: number; sweep?: boolean } | null
}

const original: Selection = { pair: [0, 1], uploaded: false }
const starting: Selection = { pair: [4, 1], uploaded: false }
const emptyProfile: Profile = { name: '', description: '', curve: null }
const diamondName = 'PEQdB Diamond'
// Keep one slot per milestone even when a checkpoint is unavailable or redundant.
const checkpoints = [0, 4, 8].map(rounds => ({
  rounds, name: rounds ? `Balance · ${rounds} rounds` : 'Before Balance',
  description: 'Keeps all other adjustments', curve: null,
}))

export function preferenceLayer(raw: Curve, compensation: Curve, upperHz?: number) {
  return limitEQ(compensation === idCurve ? raw : add(raw, compensation), upperHz)
}

function distinct(curve: Curve | null, stereo: Curve | undefined, ...others: (Curve | null)[]) {
  if (!curve || (!stereo && sameShape(curve, idCurve))) return null
  return others.some(other => other && sameShape(curve, other)) ? null : curve
}

// Keep comparison files and the selected pair in the studio, not in the saved tuning.
export function useComparison(correction: Curve, preferred: Curve, manual: Curve | null, compiled: Compiled | null, baseline: Curve | null,
  go: ((stage: Stage) => void) | null, scope: Scope, reviewed: boolean, compare = true, stereo?: Curve,
  shared?: SharedProfile | null, session?: Pick<Session, 'choices' | 'upperHz'>, compensation = idCurve, diamond: Curve | null = null): Comparison {
  // `shared` is undefined outside Try EQs, null before an EQ is picked.
  const trying = shared !== undefined, key = shared?.key ?? null
  const [imports, setImports] = useState<(Imported & { file: string; description: string })[]>([])
  const [requested, select] = useState<Selection | null>(null)
  const withoutManual = useMemo(() => add(correction, preferred), [correction, preferred])
  const total = useMemo(() => manual ? add(withoutManual, manual) : withoutManual, [withoutManual, manual])
  // Built-in profiles share the locked channel difference. Compare their means
  // first, but don't hide a flat mean if the two ears still differ.
  const tuning = useMemo(() => distinct(total, stereo), [total, stereo])
  const headphones = useMemo(() => distinct(baseline, stereo, total), [baseline, total, stereo])
  const before = useMemo(() => compare ? distinct(correction, stereo, total, headphones) : null,
    [compare, correction, total, headphones, stereo])
  const automatic = useMemo(() => compare && manual ? distinct(withoutManual, stereo, total, before, headphones) : null,
    [compare, manual, withoutManual, total, before, headphones, stereo])
  const withoutSweep = useMemo(() => compare ? distinct(withoutSweepGain(correction, preferred, baseline, manual),
    stereo, total, headphones, before, automatic) : null, [compare, correction, preferred, baseline, manual, total, headphones, before, automatic, stereo])
  const choices = compare && !trying ? session?.choices : undefined, upperHz = session?.upperHz
  const earlier = useMemo<Profile[]>(() => {
    if (!choices?.some(choice => choice.balance)) return checkpoints
    const rounds = guidedCount(choices)
    const shown = [total, headphones, before, automatic, withoutSweep]
    if (!stereo) shown.push(idCurve)
    return checkpoints.map(slot => {
      if (slot.rounds >= rounds) return slot
      // Retain every Fine tune edit in order, even after the cutoff. Don't
      // recompute reviewed Sweep compensation from this shorter history.
      let guided = 0
      const raw = preference(choices.filter(choice => choice.fineTune || ++guided <= slot.rounds))
      const curve = combinedGain(correction, preferenceLayer(raw, compensation, upperHz), manual)!
      // Don't offer a second name for the same mix or a sub-tenth dB change.
      if (shown.some(other => other && sameShape(curve, other, undefined, undefined, 0.1))) return slot
      shown.push(curve)
      return { ...slot, ...channels(curve, stereo) }
    })
  }, [choices, correction, compensation, upperHz, manual, stereo, total, headphones, before, automatic, withoutSweep])
  const fitted = compare ? compiled?.[scope].gain ?? null : null
  const builtIn = useMemo(() => {
    const list: Profile[] = [
      { name: 'Original', description: 'No EQ', curve: idCurve },
      { name: 'Your tuning', description: 'All saved adjustments', curve: tuning },
      { name: 'Without sweep', description: baseline || manual ? 'Keeps all other adjustments' : 'Listening choices only', curve: withoutSweep },
      { name: 'Correction', description: baseline ? `Starting EQ and ${reviewed ? 'reviewed ' : ''}Sweep`
        : reviewed ? 'Reviewed Sweep only' : 'Sweep only', curve: before },
      { name: 'Starting EQ', description: 'Before Sweep and Balance', curve: headphones },
      { name: 'Without manual filters', description: 'Correction and listening choices', curve: automatic },
    ]
    if (compare && stereo) {
      for (let i = 1; i < list.length; i++) {
        const profile = list[i]
        if (profile.curve) Object.assign(profile, channels(profile.curve, stereo))
      }
    }
    return list
  }, [compare, stereo, tuning, baseline, !!manual, withoutSweep, reviewed, before, headphones, automatic])
  // A background fit finishing must not restart a blind test of two saved curves.
  const exported = useMemo(() => ({
    name: `Export · ${scopes[scope]}`, description: 'Exported filters',
    ...(fitted && stereo && (scope === 'both' || scope === 'correction') ? channels(fitted, stereo) : { curve: fitted }),
  }), [scope, fitted, stereo])
  // Reserve a slot even while PEQdB Diamond loads, outside the imported stereo mix.
  const diamondIndex = builtIn.length, sharedIndex = diamondIndex + 2, firstImport = sharedIndex + 1
  const firstCheckpoint = firstImport + imports.length
  const profiles = useMemo(() => {
    const list = builtIn.concat(emptyProfile, exported, shared ?? emptyProfile, imports, earlier)
    if (!compare || trying || !diamond) return list
    // Name an equivalent built-in sound in place, keeping its pair and playback
    // curves stable during blind tests. Files and exports keep their own names.
    const match = list.findIndex(({ curve, right }, i) => (i < diamondIndex || i >= firstCheckpoint)
      && curve && sameShape(diamond, curve, undefined, right))
    if (match < 0) list[diamondIndex] = { name: diamondName, description: 'Headphone correction only', curve: diamond }
    else if (match > 0) {
      const sound = list[match]
      list[match] = { ...sound, name: diamondName, description: sound.name }
      // Keep the original name reserved for when the sounds diverge.
      list[diamondIndex] = { ...emptyProfile, name: sound.name }
    }
    return list
  }, [builtIn, exported, shared, imports, earlier, compare, trying, diamond, diamondIndex, firstCheckpoint])
  const onImport: LoadEQ | null = go && (profile => {
    // Reopen the same EQ without duplicating it, but keep distinct versions of e.g. config.txt.
    const { name: file, curve, right } = profile
    const index = imports.findIndex(p => p.file === file && sameShape(curve, p.curve, right, p.right))
    if (index < 0) {
      let name = file, version = 1
      while (name === diamondName || profiles.some(p => p.name === name)) name = `${file} · ${++version}`
      const description = right ? 'Separate EQ for each ear' : 'Same EQ for both ears'
      setImports([...imports, { ...profile, name, file, description }])
      // A file added in Try EQs goes before the checkpoints. Keep the
      // independent Compare pair pointing at the same rounds on return.
      if (trying && requested) {
        const [a, b] = requested.pair
        if (a >= firstCheckpoint || b >= firstCheckpoint) {
          select({ pair: [a >= firstCheckpoint ? a + 1 : a, b >= firstCheckpoint ? b + 1 : b], uploaded: false })
        }
      }
    }
    const added = index < 0 ? firstCheckpoint : firstImport + index
    if (trying) {
      setMine(added)
      choose({ key, selection: { pair: [added, key ? sharedIndex : tuning ? 1 : 0], uploaded: true } })
    } else {
      select({ pair: [added, tuning ? 1 : 0], uploaded: true })
      go('Compare')
    }
  })
  // Keep the requested pair while a preview refits, but never render a hidden selection.
  // The Try EQs view has its own pair, so opening it doesn't change the one in Compare.
  // Your own published EQ can be the same as your tuning. Then compare it with the original.
  // Publishing rounds curves to thousandths of a dB.
  const own = !!tuning && !(shared && !stereo && sameShape(tuning, shared.swept, undefined, undefined, 0.01))
  const [chosen, choose] = useState<{ key: object | null; selection: Selection } | null>(null)
  const [mine, setMine] = useState<number | null>(null) // what you chose to compare published EQs with
  const against = mine !== null && profiles[mine].curve ? mine : own ? 1 : 0
  const picked = useMemo<Selection | null>(() => key && { pair: [against, sharedIndex], uploaded: false }, [key, against, sharedIndex])
  const selection = (trying ? chosen?.key === key ? chosen.selection : picked : requested) ?? (headphones ? starting : original)
  const fallback = compare && selection.pair.some(i => !profiles[i].curve)
    ? Math.max(0, profiles.findIndex((profile, i) => i > 0 && profile.curve)) : null
  const current = useMemo<Selection>(() => fallback === null ? selection : { pair: [0, fallback], uploaded: false },
    [fallback, selection])
  function setPair(pair: Pair) {
    const next = { pair, uploaded: false }
    if (trying) {
      choose({ key, selection: next })
      if (key && pair[0] !== sharedIndex) setMine(pair[0])
    } else select(next)
  }
  return { profiles, ...current, setPair, total, withoutManual, onImport, trying, shared: shared ? { key: shared.key, index: sharedIndex, sweep: shared.sweep } : null }
}

export function CompareEQ({ onImport }: { onImport: LoadEQ }) {
  const formats = useId()
  const [showFormats, setShowFormats] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const [notice, setNotice] = useState<{ role: 'status' | 'alert'; text: string } | null>(null)
  function cancel() {
    ++request.current
    setNotice(null)
  }
  useLayoutEffect(() => {
    const field = input.current!
    field.addEventListener('cancel', cancel)
    return () => {
      ++request.current
      field.removeEventListener('cancel', cancel)
    }
  }, [])

  async function open(file: File) {
    // Switching stage, changing the pair or choosing a newer file supersedes this read.
    const id = ++request.current
    setNotice({ role: 'status', text: 'Opening EQ…' })
    let profile: MusicProfile
    try {
      const text = await readEQFile(file)
      if (id !== request.current) return
      profile = musicProfile(text)
    } catch (e) {
      if (id === request.current) setNotice({ role: 'alert', text: e instanceof Error ? e.message : 'Couldn’t open this EQ file.' })
      return
    }
    setNotice(null)
    onImport({ name: file.name, ...profile })
  }

  return <section className="eq-invite" aria-label="Compare an EQ file">
    <label className="button">
      <Icon name="upload" size={17} />Add EQ
      <input ref={input} type="file" aria-label="Add EQ for comparison" aria-describedby={formats} accept=".txt,.cfg,.csv" onChange={e => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) void open(file)
        else cancel()
      }} />
    </label>
    <button className="ghost" aria-expanded={showFormats} aria-controls={formats} onClick={() => setShowFormats(!showFormats)}>
      File formats <Icon name="chevron" size={15} />
    </button>
    <small id={formats} hidden={!showFormats}>Use an Equalizer APO .txt or .cfg file (including GraphicEQ or separate channels), or a correction .csv. Files stay on this device and don’t change your tuning.</small>
    {notice && <small role={notice.role}>{notice.text}</small>}
  </section>
}
