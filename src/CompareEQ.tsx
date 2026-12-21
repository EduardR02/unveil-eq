import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { add, type Curve } from './grid'
import { sameShape, scopes, withoutSweepGain, type Compiled, type Scope } from './peq'
import { musicProfile, readEQFile, type MusicProfile } from './musicProfile'
import { idCurve, type Stage } from './session'
import { Icon } from './ui'
import './compareEQ.css'

type Imported = { name: string } & MusicProfile
type Profile = { name: string; description: string; curve: Curve | null; right?: Curve }
type Pair = [number, number]
type Selection = { pair: Pair; uploaded: boolean }
export type LoadEQ = (profile: Imported) => void
export type Comparison = Selection & {
  profiles: Profile[]; setPair: (pair: Pair) => void
  total: Curve; withoutManual: Curve; onImport: LoadEQ | null
}

const original: Selection = { pair: [0, 1], uploaded: false }
const starting: Selection = { pair: [4, 1], uploaded: false }

function distinct(curve: Curve | null, ...others: (Curve | null)[]) {
  if (!curve || sameShape(curve, idCurve)) return null
  return others.some(other => other && sameShape(curve, other)) ? null : curve
}

// Keep comparison files and the selected pair in the studio, not in the saved tuning.
export function useComparison(correction: Curve, preference: Curve, manual: Curve | null, compiled: Compiled | null, baseline: Curve | null,
  go: ((stage: Stage) => void) | null, scope: Scope, reviewed: boolean, compare = true): Comparison {
  const [imports, setImports] = useState<(Imported & { file: string; description: string })[]>([])
  const [requested, select] = useState<Selection | null>(null)
  const withoutManual = useMemo(() => add(correction, preference), [correction, preference])
  const total = useMemo(() => manual ? add(withoutManual, manual) : withoutManual, [withoutManual, manual])
  const tuning = useMemo(() => distinct(total), [total])
  const headphones = useMemo(() => distinct(baseline, total), [baseline, total])
  const before = useMemo(() => compare ? distinct(correction, total, headphones) : null, [compare, correction, total, headphones])
  const automatic = useMemo(() => compare && manual ? distinct(withoutManual, total, before, headphones) : null,
    [compare, manual, withoutManual, total, before, headphones])
  const withoutSweep = useMemo(() => compare ? distinct(withoutSweepGain(correction, preference, baseline, manual),
    total, headphones, before, automatic) : null, [compare, correction, preference, baseline, manual, total, headphones, before, automatic])
  const fitted = compare ? compiled?.[scope].gain ?? null : null
  const profiles: Profile[] = [
    { name: 'Original', description: 'No EQ', curve: idCurve },
    { name: 'Your tuning', description: 'All saved adjustments', curve: tuning },
    { name: 'Without sweep', description: baseline || manual ? 'Keeps all other adjustments' : 'Listening choices only', curve: withoutSweep },
    { name: 'Correction', description: baseline ? `Starting EQ and ${reviewed ? 'reviewed ' : ''}Sweep`
      : reviewed ? 'Reviewed Sweep only' : 'Sweep only', curve: before },
    { name: 'Starting EQ', description: 'Before Sweep and Balance', curve: headphones },
    { name: 'Without manual filters', description: 'Correction and listening choices', curve: automatic },
    { name: `Export · ${scopes[scope]}`, description: 'Exported filters', curve: fitted },
  ]
  const firstImport = profiles.length
  profiles.push(...imports)
  const onImport: LoadEQ | null = go && (profile => {
    // Reopen the same EQ without duplicating it, but keep distinct versions of e.g. config.txt.
    const { name: file, curve, right } = profile
    const index = imports.findIndex(p => p.file === file && sameShape(curve, p.curve, right, p.right))
    if (index < 0) {
      let name = file, version = 1
      while (profiles.some(p => p.name === name)) name = `${file} · ${++version}`
      const description = right ? 'Separate EQ for each ear' : 'Same EQ for both ears'
      setImports([...imports, { ...profile, name, file, description }])
    }
    select({ pair: [index < 0 ? profiles.length : firstImport + index, tuning ? 1 : 0], uploaded: true })
    go('Compare')
  })
  // Keep the requested pair while a preview refits, but never render a hidden selection.
  const selection = requested ?? (headphones ? starting : original)
  const fallback = compare && selection.pair.some(i => !profiles[i].curve)
    ? Math.max(0, profiles.findIndex((profile, i) => i > 0 && profile.curve)) : null
  const current = useMemo<Selection>(() => fallback === null ? selection : { pair: [0, fallback], uploaded: false },
    [fallback, selection])
  return { profiles, ...current, setPair: pair => select({ pair, uploaded: false }), total, withoutManual, onImport }
}

export function CompareEQ({ onImport }: { onImport: LoadEQ }) {
  const formats = useId()
  const [showFormats, setShowFormats] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const [notice, setNotice] = useState<{ role: 'status' | 'alert'; text: string } | null>(null)
  function cancel() {
    ++request.current
    setNotice({ role: 'status', text: 'No file selected.' })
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
