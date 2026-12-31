import type { ReactNode } from 'react'
import { startingLabel } from '../startingEQ'
import { tryEQs } from '../sharedSession'
import { cloud } from '../traffic'
import type { Session } from '../session'

export type StartProps = {
  session: Session; begin: () => void; choose: () => void; pick: (name: string) => void; privacy?: () => void; openEQs?: () => void
}

/** What a first visit doesn't need to decide, one quiet line. */
export function More({ session, choose, privacy, openEQs, model = true, children }: StartProps & { model?: boolean; children?: ReactNode }) {
  const selected = !!session.name || !!session.base.length
  return <div className="st-more">
    {children}
    {model && <button type="button" aria-haspopup="dialog" onClick={choose}>{selected ? session.name || startingLabel(session) : 'Choose headphones'}</button>}
    {openEQs && <button type="button" onClick={openEQs}>{tryEQs}</button>}
    {cloud && privacy && <button type="button" aria-haspopup="dialog" onClick={privacy}>Privacy</button>}
  </div>
}
