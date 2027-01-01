import { type PointerEvent, type Ref } from 'react'
import { Icon } from './ui'
import { inView } from './motion'

// What the recorded demos share: the film itself, its label and its pointer.

// The browser moves everything by itself, off the main thread: each part gets its whole path at once, as transforms
// and opacity. JavaScript only runs when something is said or pressed, and while something has to be drawn.
export type Track<Moment, Places> = {
  values: (now: Moment, places: Places) => number[]; tolerance: number
  style: (values: number[]) => { transform?: string; opacity?: string }
}
export type Line = { from: number; still: number; text: string }
type Script<Moment> = { length: number; lines: Line[]; moment: (t: number) => Moment }
type Stage<Moment, Places, Part extends string> = {
  parts: Partial<Record<Part, HTMLElement | null>>; stage: HTMLElement; bar: HTMLElement; said: HTMLElement
  measure: () => Places; watch?: (Element | null | undefined)[]
  /** What only changes now and then, and what is drawn on every frame while it moves. */
  change: (now: Moment) => void; draw: (now: Moment) => void
  /** How much of the stage has to be on the screen before it starts. */
  share?: number
  /** Waits until the page and the first picture are drawn, so nothing is missed while a new browser gets ready. */
  settle?: boolean; begin?: () => void; finish: () => void
}

export const shift = ([x, y = 0]: number[]) => ({ transform: `translate(${100 * x}%, ${100 * y}%)` })
export const fade = ([opacity]: number[]) => ({ opacity: String(opacity) })
/** Each sentence stays this long when nothing moves, and the last one a little longer. */
const still = 2.6, linger = 1
const rate = 60

/** The stretches in which a part moves. In between it rests, and an animation at rest would still cost something every frame. */
function stretches<Moment, Places>(samples: Moment[], { values, tolerance, style }: Track<Moment, Places>, places: Places) {
  const all = samples.map(now => values(now, places)), found: { from: number; to: number; keyframes: Keyframe[] }[] = []
  let from = -1, still = 0
  for (let i = 1; i <= all.length; i++) {
    const moves = i < all.length && all[i].some((v, n) => Math.abs(v - all[i - 1][n]) > 1e-9)
    if (moves) {
      if (from < 0) from = i - 1
      still = 0
    } else if (from >= 0 && (++still > rate / 4 || i === all.length)) {
      const to = i - still
      found.push({ from: from / rate, to: to / rate, keyframes: sparse(all, from, to, tolerance).map(n => ({ offset: (n - from) / (to - from), ...style(all[n]) })) })
      from = -1
    }
  }
  return found
}
/** Only the points a path needs: straight lines between them stay within `tolerance` of all others. */
function sparse(all: number[][], first: number, last: number, tolerance: number) {
  const kept = [first]
  let low: number[] = [], high: number[] = []
  for (let i = first + 1, start = first; i <= last; i++) {
    const slopes = all[i].map((v, n) => (v - all[start][n]) / (i - start))
    if (i > start + 1 && slopes.some((slope, n) => slope < low[n] || slope > high[n])) {
      kept.push(start = --i)
      continue
    }
    const from = i === start + 1 ? undefined : { low, high }, room = tolerance / (i - start)
    low = slopes.map((slope, n) => Math.max(slope - room, from?.low[n] ?? -Infinity))
    high = slopes.map((slope, n) => Math.min(slope + room, from?.high[n] ?? Infinity))
  }
  return [...kept, last]
}

/** `scene` names what `change` shows, and `pose` what `draw` draws. Each is only called when that is different. */
export function film<Moment extends { line: number }, Places, Part extends string>({ length, lines, moment }: Script<Moment>,
  tracks: Record<Part, Track<Moment, Places>>, scene: (now: Moment) => string, pose: (now: Moment) => number | string) {
  const names = Object.keys(tracks) as Part[]
  let sampled: { all: Moment[]; scenes: string[]; poses: (number | string)[] } | undefined
  function samples() {
    if (sampled) return sampled
    const all = Array.from({ length: Math.round(length * rate) + 1 }, (_, i) => moment(i / rate))
    return sampled = { all, scenes: all.map(scene), poses: all.map(pose) }
  }

  return function run({ parts, stage, bar, said, measure, watch = [], change, draw, share, settle, begin, finish }: Stage<Moment, Places, Part>) {
    const calm = matchMedia('(prefers-reduced-motion: reduce)')
    let places: Places, film: Animation | undefined
    // One animation for each part at a time. With more, browsers don't move them off the main thread.
    let paths: { node: HTMLElement; found: ReturnType<typeof stretches>; at: number; running?: Animation }[] = []
    let planned: typeof paths | undefined
    const plan = (): typeof paths => names.map(part => ({ node: parts[part]!, found: stretches(samples().all, tracks[part], places), at: -1 }))
    let seconds = 0, shown = '', drawn: number | string = NaN, line = -1, timer = 0, frame = 0, seen = false, begun = false

    function set(now: Moment) {
      const next = scene(now), picture = pose(now)
      if (next !== shown) {
        shown = next
        change(now)
        if (now.line !== line) {
          line = now.line
          for (const [i, sentence] of [...said.children].entries()) sentence.toggleAttribute('data-on', i === line)
        }
      }
      if (picture === drawn) return
      drawn = picture
      draw(now)
    }
    function halt() {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      seconds = Math.min(length, Number(film?.currentTime ?? seconds * 1000) / 1000)
      for (const { running } of paths) running?.cancel()
      paths = []
      film?.cancel()
      film = undefined
      planned = undefined
    }
    /** Starts once frames have come without a gap for a moment. */
    function ready() {
      const began = performance.now()
      let calmSince = began, last = began
      settle = false
      set(moment(seconds))
      rest(moment(seconds))
      // A bar that ends between two pixels inside the label's round shape is drawn in a way of its own.
      bar.style.transform = 'scaleX(.0137)'
      // Each part gets its layer now, not when it first moves.
      for (const part of names) parts[part]!.style.willChange = Object.keys(tracks[part].style(tracks[part].values(moment(0), places))).join()
      planned = plan()
      frame = requestAnimationFrame(function wait(now) {
        if (now - last > 25) calmSince = now
        last = now
        if (now - calmSince < 100 && now - began < 1500) frame = requestAnimationFrame(wait)
        else play()
      })
    }
    function play() {
      rest(moment(seconds))
      paths = planned ?? plan()
      planned = undefined
      film = bar.animate([{ transform: 'scaleX(0)' }, { transform: 'none' }], { duration: length * 1000, fill: 'both' })
      film.currentTime = seconds * 1000
      film.onfinish = () => finish()
      follow()
    }
    // Sleeps until the next thing happens. Only what has to be drawn keeps it awake, on every frame of the screen.
    function follow() {
      const t = Number(film!.currentTime) / 1000, { all, scenes, poses } = samples(), now = Math.min(all.length - 1, Math.floor(t * rate + .01))
      const drawing = poses[now] !== poses[Math.min(all.length - 1, now + 2)]
      let due = length
      set(drawing ? moment(t) : all[now])
      for (const path of paths) {
        const at = path.found.findLastIndex(({ from }) => from <= t + .001), { from, to, keyframes } = path.found[at] ?? {}
        if (at !== path.at && keyframes) {
          const next = path.node.animate(keyframes, { duration: (to - from) * 1000, fill: 'both' })
          next.currentTime = Math.max(0, t - from) * 1000
          path.running?.cancel()
          path.running = next
          path.at = at
        }
        due = Math.min(due, path.found[at + 1]?.from ?? length)
      }
      if (drawing) {
        frame = requestAnimationFrame(follow)
        return
      }
      const next = scenes.findIndex((later, i) => i > now && (poses[i] !== poses[now] || later !== shown))
      timer = window.setTimeout(follow, Math.max(1, (Math.min(due, next < 0 ? length : next / rate) - t) * 1000))
    }
    function rest(now: Moment) {
      for (const part of names) {
        const { style, values } = tracks[part]
        Object.assign(parts[part]!.style, style(values(now, places)))
      }
    }
    // Without movement each sentence has one picture, and nothing happens in between.
    function show(line: number) {
      if (line >= lines.length) return finish()
      const now = moment(lines[line].still)
      seconds = lines[line].from
      set(now)
      rest(now)
      bar.style.transform = `scaleX(${line / lines.length})`
      timer = window.setTimeout(show, (still + (line === lines.length - 1 ? linger : 0)) * 1000, line + 1)
    }
    // It waits while it can't be seen, and goes on from the same sentence if the setting changes.
    function go() {
      halt()
      if (seen && !begun) {
        begun = true
        begin?.()
      }
      if (calm.matches) {
        if (seen) show(moment(seconds).line)
      } else if (seen) settle ? ready() : play()
      else rest(moment(seconds))
    }
    places = measure()
    go()
    let first = true
    const size = new ResizeObserver(() => {
      if (first) { first = false; return }
      places = measure()
      go()
    })
    for (const node of [stage, ...watch]) if (node) size.observe(node)
    const leave = inView(stage, visible => { seen = visible; go() }, share)
    calm.addEventListener('change', go)
    return () => {
      leave()
      halt()
      size.disconnect()
      calm.removeEventListener('change', go)
    }
  }
}

/** A press only ends the demo. A finger may only want to scroll the page, so a touch counts once it lifts without having done that. */
export const pressEnds = (done: () => void) => ({
  onPointerDown(event: PointerEvent) {
    event.stopPropagation()
    if (event.pointerType !== 'mouse' || event.button) return
    event.preventDefault()
    done()
  },
  onPointerUp: done, onClick: done,
})
export const demoLabel = 'Recorded demo · No sound'
export const Label = ({ bar }: { bar: Ref<HTMLElement> }) =>
  <div className="sd-label"><i ref={bar} /><span><Icon name="muted" size={16} />{demoLabel}</span></div>
export const Hand = ({ at }: { at: Ref<HTMLDivElement> }) => <div className="sd-pointer" ref={at}>
  <i><svg width="26" height="26" viewBox="0 0 24 24"><path d="M5 2.5v17l4.6-4.2 2.9 6.4 2.9-1.3-2.9-6.3 6.3-.5Z" /></svg></i>
</div>
/** Screen readers get the sentences as text. */
export const Spoken = ({ lines }: { lines: Line[] }) =>
  <div className="sr-only" role="note" aria-label={demoLabel}><ol>{lines.map(({ text }) => <li key={text}>{text}</li>)}</ol></div>
