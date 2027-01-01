// A release replaces every file of the one before it, so an older page reloads into the new one when a file it needs is gone.
const key = 'unveil.reloaded'

// The Worker answers with this for a missing main file. It also reaches old pages a phone has saved.
// Just after a release the new file can be missing for some seconds too, so it tries again for half a minute and then stops.
// Without storage it can't tell how long it has tried, so it reloads once.
export const reloadScript = `try {
  const now = Date.now(), age = Math.abs(now - sessionStorage.getItem('${key}'))
  if (age > 300000) {
    sessionStorage.setItem('${key}', now)
    location.reload()
  } else if (age < 30000) setTimeout(() => location.reload(), 3000)
} catch {
  if (performance.getEntriesByType('navigation')[0]?.type !== 'reload') location.reload()
}
`

let saved = async () => true
/** Nothing reloads while this says there is work that couldn't be saved. */
export function reloadOnlyIf(check: () => Promise<boolean>) { saved = check }

/** For a file that didn't load. Anything but a 404 is left to the caller's error, and so is a file still missing after a reload. */
export async function reloadIfGone(url: string) {
  try {
    const { status } = await fetch(url, { method: 'HEAD', cache: 'no-store' })
    if (status !== 404 || !await saved()) return
    const now = Date.now()
    if (Math.abs(now - Number(sessionStorage.getItem(key))) < 300000) return
    sessionStorage.setItem(key, String(now))
  } catch { return } // Offline, or no storage to remember the reload in.
  location.reload()
}
