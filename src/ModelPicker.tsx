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

// null while checking, '' if there's no name or it isn't in the catalog, such as an old filename.
export function useKnownModel(name: string) {
  const [checked, setChecked] = useState<{ name: string; known: boolean }>()
  useEffect(() => {
    if (!name) return
    let live = true
    models().then(names => names.includes(name), () => false).then(known => { if (live) setChecked({ name, known }) })
    return () => { live = false }
  }, [name])
  if (!name) return ''
  return checked?.name !== name ? null : checked.known ? name : ''
}

// New headphones are at the end of the file. The rest is already in this order.
export function alphabetical(list: string[]) {
  return list.sort((a, b) => {
    a = a.toLowerCase()
    b = b.toLowerCase()
    return a < b ? -1 : a > b ? 1 : 0
  })
}

export type ModelEntry = { name: string; text: string; edges: Set<number> }

export function indexModels(list: readonly string[]): ModelEntry[] {
  return list.map(name => {
    let text = ''
    const edges = new Set([0])
    for (const word of name.toLowerCase().split(/[^\p{L}\p{N}]+/u)) edges.add((text += word).length)
    return { name, text, edges }
  })
}

// Sorting and indexing a few thousand names takes long enough to delay a sweep, so everyone shares one.
// Call it only while something on the page still needs it.
let catalog: ModelEntry[] | undefined
export const indexedCatalog = (names: string[]) => catalog ??= indexModels(alphabetical(names))

// 0 for whole words, 1 for the start of a word, 2 for a match inside one.
function looseness({ text, edges }: ModelEntry, term: string) {
  let best = 2
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
    if (edges.has(at)) best = Math.min(best, edges.has(at + term.length) ? 0 : 1)
  }
  return best
}

export function matchModels(entries: readonly ModelEntry[], query: string, limit = 60): string[] {
  const terms = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (!terms.length) return []
  // Match HD600 as well as HD 600, and tolerate punctuation in model numbers.
  // Whole words come first, so HD 600 finds the Sennheiser before the AH-D600.
  // A space inside a word doesn't count against it, so he 600 finds the HE600.
  const ranked: string[][] = Array.from({ length: 2 * terms.length + 1 }, () => []), joined = terms.join('')
  for (const entry of entries) {
    if (terms.every(term => entry.text.includes(term))) {
      const together = looseness(entry, joined), apart = terms.reduce((sum, term) => sum + looseness(entry, term), 0)
      ranked[together < 2 ? Math.min(together, apart) : apart].push(entry.name)
    }
  }
  return ranked.flat().slice(0, limit)
}

export function ModelPicker({ selected, choose, imported, tuning = true, keeps = false, load = models }: {
  selected: string; choose: (name: string) => void; imported: boolean; tuning?: boolean // false where only the model matters
  keeps?: boolean // whether another model leaves a tuning behind in Sessions
  load?: () => Promise<string[]>
}) {
  const [entries, setEntries] = useState<ModelEntry[]>([])
  const [query, setQuery] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    load().then(names => { if (live) setEntries(load === models ? indexedCatalog(names) : indexModels(alphabetical(names))) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [])
  const hits = useMemo(() => matchModels(entries, query), [entries, query])
  const change = !!selected || !tuning, help = change ? keeps : true
  return <div className="preset-search">
    {!failed && <>
      {help && <p id="preset-search-help">{change ? 'A different model opens a new session without EQ. Your current tuning stays in Sessions.'
        : imported ? 'Choose a model to see its measurement in Compare. Your imported EQ stays on.'
        : 'Choose your headphones to see their measurement in Compare or try PEQdB Diamond. Picking a model alone won’t change the sound.'}</p>}
      <input type="search" value={query} onChange={event => setQuery(event.target.value)} autoFocus={!!selected || imported || !tuning}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || !hits.length) return
          event.preventDefault()
          choose(hits[0])
        }}
        placeholder="Search by brand or model" aria-label="Search headphones" aria-describedby={help ? 'preset-search-help' : undefined} />
    </>}
    {failed ? <small role="alert">Couldn’t load the headphone list.</small>
      : !entries.length ? <small role="status">Loading headphones…</small>
      : hits.length ? <div className="preset-results scrolls" key={query} role="group" aria-label="Matching headphones">
        {hits.map(name => <button key={name} className="ghost" aria-current={name === selected} onClick={() => choose(name)}>
          <span>{name}</span>{name === selected && <small>Selected</small>}
        </button>)}
      </div>
      : query.trim() && <small role="status">No matches. Try a shorter name or model number.</small>}
    {selected && <button onClick={() => choose(selected)}>Keep {selected}</button>}
  </div>
}
