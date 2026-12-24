// Links to published EQs, such as /eq/less-boxy-clear-vocals-k3f9x2tb. Only the id counts.
// The words before it are for people, so renaming an EQ doesn't break its links.

// No vowels, so an id can't spell a word, and nothing that looks like another character.
export const idLetters = '23456789bcdfghjkmnpqrstvwxyz'
const link = /^\/eq\/(?:[^/]*-)?([2-9b-df-hjkmnp-tv-z]{8})\/?$/

export function newID() {
  let id = ''
  while (id.length < 8) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1))
    // 252 is the last multiple of 28, so every letter is equally likely.
    if (byte < 252) id += idLetters[byte % 28]
  }
  return id
}

// Both addresses serve the same site. Links always use the main one.
export const mainOrigin = (origin: string) =>
  origin === 'https://unveil-eq.lightconelabs.workers.dev' ? 'https://unveileq.com' : origin

export const linkedEQ = (pathname: string) => link.exec(pathname)?.[1]

export function eqPath(id: string, name = '') {
  const words = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  return `/eq/${words && `${words.replaceAll(' ', '-')}-`}${id}`
}
