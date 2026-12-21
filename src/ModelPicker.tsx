import { useEffect, useMemo, useState } from 'react'
import { models } from './baseline'
import { matchesAutoEq, type StartingPreset } from './startingEQ'

// null while checking, '' for an unnamed pair or an unverified saved EQ.
export function useModelName({ name, base, startingTarget }: StartingPreset) {
  const untagged = !!name && !!base.length && !startingTarget
  const [checked, setChecked] = useState<{ name: string; base: number[]; matches: boolean }>()
  useEffect(() => {
    if (!untagged) return
    let live = true
    // Offline, keep the exact saved sound without treating its filename as a model.
    matchesAutoEq(name, base).catch(() => false).then(matches => {
      if (live) setChecked({ name, base, matches })
    })
    return () => { live = false }
  }, [name, base, untagged])
  if (!untagged) return name
  if (checked?.base !== base || checked.name !== name) return null
  return checked.matches ? name : ''
}

export type ModelEntry = { name: string; text: string }

export function indexModels(list: readonly string[]): ModelEntry[] {
  return list.map(name => ({ name, text: name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') }))
}

export function matchModels(entries: readonly ModelEntry[], query: string, limit = 60): string[] {
  const terms = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const matches: string[] = []
  if (!terms.length) return matches
  for (const { name, text } of entries) {
    // Match HD600 as well as HD 600, and tolerate punctuation in model numbers.
    if (terms.every(term => text.includes(term))) matches.push(name)
    if (matches.length === limit) break
  }
  return matches
}

export function ModelPicker({ selected, choose, imported }: { selected: string; choose: (name: string) => void; imported: boolean }) {
  const [list, setList] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => { models().then(setList).catch(() => setFailed(true)) }, [])
  const entries = useMemo(() => indexModels(list), [list])
  const hits = useMemo(() => matchModels(entries, query), [entries, query])
  return <div className="preset-search">
    {!failed && <>
      <p id="preset-search-help">{selected ? 'A different model opens a new session without EQ. Your current tuning stays in Sessions.'
        : imported ? 'Choose a model to see its measurement in Compare. Your imported EQ stays on.'
        : 'Choose your headphones to see their measurement in Compare or try PEQdB Diamond. Picking a model alone won’t change the sound.'}</p>
      <input type="search" value={query} onChange={event => setQuery(event.target.value)} autoFocus={!!selected || imported}
        placeholder="Search by brand or model" aria-label="Search headphones" aria-describedby="preset-search-help" />
    </>}
    {failed ? <small role="alert">Couldn’t load the headphone list.</small>
      : !list.length ? <small role="status">Loading headphones…</small>
      : hits.length ? <div className="preset-results" key={query} role="group" aria-label="Matching headphones">
        {hits.map(name => <button key={name} className="ghost" aria-current={name === selected} onClick={() => choose(name)}>
          <span>{name}</span>{name === selected && <small>Selected</small>}
        </button>)}
      </div>
      : query.trim() && <small role="status">No matches. Try a shorter name or model number.</small>}
    {selected && <button onClick={() => choose(selected)}>Keep {selected}</button>}
  </div>
}
