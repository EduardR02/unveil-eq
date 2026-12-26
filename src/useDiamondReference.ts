import { useEffect, useMemo, useState } from 'react'
import { diamond } from './diamond'
import type { Curve } from './grid'
import { useModelName } from './ModelPicker'
import type { Session } from './session'
import { limitEQ } from './upperEQ'

const unnamed = { name: '', base: [] }

export function useDiamondReference(session: Pick<Session, 'name' | 'startingTarget' | 'base'>,
  baseline: Curve | null, enabled: boolean, upperHz?: number): Curve | null {
  const saved = session.startingTarget === 'Diamond'
  const model = useModelName(enabled && !saved ? session : unnamed)
  const [loaded, setLoaded] = useState<{ name: string; curve: Curve }>()

  useEffect(() => {
    if (!model || loaded?.name === model) return
    let live = true
    diamond(model).then(curve => {
      if (live && curve) setLoaded({ name: model, curve })
    }, () => { /* Compare still works without the optional measurement. */ })
    return () => { live = false }
  }, [model, loaded])

  const curve = loaded?.name === model ? loaded.curve : null
  const reference = useMemo(() => curve && limitEQ(curve, upperHz), [curve, upperHz])
  // The saved Diamond baseline already includes the upper limit.
  return enabled && saved ? baseline : reference
}
