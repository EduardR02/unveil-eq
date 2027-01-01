import { type CSSProperties, type PointerEvent, useEffectEvent, useLayoutEffect, useRef } from 'react'
import { length, lines, loudness, moment, spot, type Control } from './demoScript'
import { Icon } from './ui'
import { inView } from './motion'
import './sweepDemo.css'

const floor = 86 // Where silence would be, in percent of the chart's height.
const height = (level: number) => floor - level * 88
// Only the spot changes height. Keep the two fixed runs of the curve as strings.
const point = (x: number, jump: number) => `${1000 * x},${height(loudness(x, jump)).toFixed(2)}`
const points = Array.from({ length: 201 }, (_, i) => i / 200)
const first = points.findIndex(x => loudness(x, 0) !== loudness(x, 1))
const last = points.findLastIndex(x => loudness(x, 0) !== loudness(x, 1))
const start = points.slice(0, first).map(x => point(x, 0)).join(' ')
const end = points.slice(last + 1).map(x => point(x, 0)).join(' ')
const jump = points.slice(first, last + 1)
const percent = (x: number) => `${100 * x}%`
/** Each sentence stays this long when nothing moves, and the last one a little longer. */
const still = 2.6, linger = 1

// The browser moves everything by itself, off the main thread: each part gets its whole path at once, as transforms
// and opacity. JavaScript only runs when something is said or pressed, and while the jump shrinks.
type Moment = ReturnType<typeof moment>
type Places = Record<Control | 'rest', [x: number, y: number]> // As shares of the stage.
type Track = { values: (now: Moment, places: Places) => number[]; tolerance: number; style: (values: number[]) => { transform?: string; opacity?: string } }
const shift = ([x, y = 0]: number[]) => ({ transform: `translate(${100 * x}%, ${100 * y}%)` })
const louder = (now: Moment) => Math.min(1, Math.max(0, (loudness(now.x, now.jump) - 0.2) / 0.5))
const dotSize = (now: Moment) => (13 + 15 * louder(now)) / 28
const marked = (now: Moment) => Math.max(0, now.marked - spot.lo) / (spot.hi - spot.lo)
const tracks = {
  stage: { values: now => [now.shown], tolerance: .004, style: ([opacity]) => ({ opacity: String(opacity) }) },
  // A window over the line opens to the right while the line itself stays where it is.
  reveal: { values: now => [now.drawn - 1], tolerance: .0002, style: shift },
  trace: { values: now => [1 - now.drawn], tolerance: .0002, style: shift },
  head: { values: now => [now.x, height(loudness(now.x, now.jump)) / 100], tolerance: .0005, style: shift },
  dot: { values: now => [dotSize(now)], tolerance: .004, style: ([size]) => ({ transform: `scale(${size})` }) },
  halo: { values: now => [dotSize(now), .22 * louder(now)], tolerance: .004, style: ([size, opacity]) => ({ transform: `scale(${size})`, opacity: String(opacity) }) },
  tint: { values: now => [marked(now)], tolerance: .002, style: ([share]) => ({ transform: `scaleX(${share})` }) },
  edge: { values: now => [marked(now)], tolerance: .002, style: shift },
  pointer: { values: ({ aim }, places) => {
    if (!aim) return places.rest
    const from = places[aim.to === 'mark' ? 'rest' : aim.to === 'louder' ? 'mark' : 'louder'], to = places[aim.to]
    return [0, 1].map(i => from[i] + (to[i] - from[i]) * aim.go)
  }, tolerance: .0005, style: shift },
} satisfies Record<string, Track>
type Part = keyof typeof tracks
const parts = Object.keys(tracks) as Part[]

const rate = 60
let sampled: Moment[] | undefined
const samples = () => sampled ??= Array.from({ length: length * rate + 1 }, (_, i) => moment(i / rate))

/** The stretches in which a part moves. In between it rests, and an animation at rest would still cost something every frame. */
function stretches({ values, tolerance, style }: Track, places: Places) {
  const all = samples().map(now => values(now, places)), found: { from: number; to: number; keyframes: Keyframe[] }[] = []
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

/** What only changes now and then. */
const scene = (now: Moment) => [now.line, now.held, now.looping, now.even, now.answered, !!now.marked].join()

/**
 * A silent recording of marking one spot, drawn over the real wave. A press on it only ends it: nothing under it may
 * hear that press. Screen readers get the sentences as text from Sweep.
 */
export function SweepDemo({ done }: { done: () => void }) {
  const moving = useRef<Partial<Record<Part, HTMLElement | null>>>({})
  const said = useRef<HTMLDivElement>(null), band = useRef<HTMLDivElement>(null), bar = useRef<HTMLElement>(null)
  const stroke = useRef<SVGPolylineElement>(null), fill = useRef<SVGPolygonElement>(null)
  const buttons = useRef<Partial<Record<Control, HTMLElement | null>>>({})
  const finish = useEffectEvent(done)

  useLayoutEffect(() => {
    const stage = moving.current.stage!, calm = matchMedia('(prefers-reduced-motion: reduce)')
    let places: Places, film: Animation | undefined
    // One animation for each part at a time. With more, browsers don't move them off the main thread.
    let paths: { node: HTMLElement; found: ReturnType<typeof stretches>; at: number; running?: Animation }[] = []
    let seconds = 0, shown = '', drawn = -1, line = -1, timer = 0, frame = 0, seen = false

    function measure() {
      const { left, top, width, height } = stage.getBoundingClientRect()
      const place = (name: Control): [number, number] => {
        const target = buttons.current[name]!.getBoundingClientRect()
        return [(target.left + target.width * .82 - left) / width, (target.top + target.height * .7 - top) / height]
      }
      places = { rest: [.85, .55], mark: place('mark'), louder: place('louder'), stronger: place('stronger') }
    }
    function set(now: Moment) {
      const next = scene(now)
      if (next !== shown) {
        shown = next
        stage.dataset.controls = now.controls
        stage.toggleAttribute('data-looping', now.looping)
        stage.toggleAttribute('data-even', now.even)
        band.current!.style.opacity = now.marked ? '1' : '0'
        moving.current.pointer!.style.opacity = now.aim ? '1' : '0'
        moving.current.pointer!.toggleAttribute('data-held', !!now.held)
        for (const [name, button] of Object.entries(buttons.current)) button?.toggleAttribute('data-held', name === now.held || name === 'louder' && now.answered)
        if (now.line !== line) {
          line = now.line
          for (const [i, sentence] of [...said.current!.children].entries()) sentence.toggleAttribute('data-on', i === line)
        }
      }
      if (now.jump === drawn) return
      drawn = now.jump
      const curve = `${start} ${jump.map(x => point(x, drawn)).join(' ')} ${end}`
      stroke.current!.setAttribute('points', curve)
      fill.current!.setAttribute('points', `0,100 ${curve} 1000,100`)
    }
    function halt() {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      seconds = Math.min(length, Number(film?.currentTime ?? seconds * 1000) / 1000)
      for (const { running } of paths) running?.cancel()
      paths = []
      film?.cancel()
      film = undefined
    }
    function play() {
      rest(moment(seconds))
      paths = parts.map(part => ({ node: moving.current[part]!, found: stretches(tracks[part], places), at: -1 }))
      film = bar.current!.animate([{ transform: 'scaleX(0)' }, { transform: 'none' }], { duration: length * 1000, fill: 'both' })
      film.currentTime = seconds * 1000
      film.onfinish = () => finish()
      follow()
    }
    // Sleeps until the next thing happens. Only a shrinking jump keeps it awake, and is drawn on every frame of the screen.
    function follow() {
      const t = Number(film!.currentTime) / 1000, all = samples(), now = Math.min(all.length - 1, Math.floor(t * rate + .01))
      const shrinking = all[now].jump !== all[Math.min(all.length - 1, now + 2)].jump
      let due = length
      set(shrinking ? moment(t) : all[now])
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
      if (shrinking) {
        frame = requestAnimationFrame(follow)
        return
      }
      const next = all.findIndex((later, i) => i > now && (later.jump !== all[now].jump || scene(later) !== shown))
      timer = window.setTimeout(follow, Math.max(1, (Math.min(due, next < 0 ? length : next / rate) - t) * 1000))
    }
    function rest(now: Moment) {
      for (const part of parts) {
        const { style, values } = tracks[part] as Track
        Object.assign(moving.current[part]!.style, style(values(now, places)))
      }
    }
    // Without movement each sentence has one picture, and nothing happens in between.
    function show(line: number) {
      if (line >= lines.length) return finish()
      const now = moment(lines[line].still)
      seconds = lines[line].from
      set(now)
      rest(now)
      bar.current!.style.transform = `scaleX(${line / lines.length})`
      timer = window.setTimeout(show, (still + (line === lines.length - 1 ? linger : 0)) * 1000, line + 1)
    }
    // It waits while it can't be seen, and goes on from the same sentence if the setting changes.
    function go() {
      halt()
      if (calm.matches) {
        if (seen) show(moment(seconds).line)
      } else if (seen) play()
      else rest(moment(seconds))
    }
    measure()
    go()
    let first = true
    const size = new ResizeObserver(() => {
      if (first) { first = false; return }
      measure()
      go()
    })
    for (const node of [stage, ...Object.values(buttons.current)]) if (node) size.observe(node)
    const leave = inView(stage, visible => { seen = visible; go() })
    calm.addEventListener('change', go)
    return () => {
      leave()
      halt()
      size.disconnect()
      calm.removeEventListener('change', go)
    }
  }, [])
  // A finger may only want to scroll the page, so a touch counts once it lifts without having done that.
  function press(event: PointerEvent) {
    event.stopPropagation()
    if (event.pointerType !== 'mouse' || event.button) return
    event.preventDefault()
    done()
  }

  const part = (name: Part) => (node: HTMLElement | null) => { moving.current[name] = node }
  const button = (name: Control | '', text: string, icon?: Parameters<typeof Icon>[0]['name']) => {
    const label = <>{icon && <Icon name={icon} size={16} />}{text}</>
    return <span ref={node => { if (name) buttons.current[name] = node }}>{label}{name && <i>{label}</i>}</span>
  }
  return <div className="sd" ref={part('stage')} aria-hidden title="" onPointerDown={press} onPointerUp={done} onClick={done} style={{ '--lo': percent(spot.lo), '--hi': percent(spot.hi) } as CSSProperties}>
    <div className="sd-frame" />
    <div className="sd-label"><i ref={bar} /><span><Icon name="muted" size={16} />Recorded demo · No sound</span></div>
    <div className="sd-band" ref={band}><i className="sd-tint" ref={part('tint')} /><i className="sd-rim" /><div ref={part('edge')}><i className="sd-rim" /></div></div>
    <div className="sd-trace"><div ref={part('reveal')}><div ref={part('trace')}><svg viewBox="0 0 1000 100" preserveAspectRatio="none">
      <defs><linearGradient id="sd-tone" gradientUnits="userSpaceOnUse" x1="0" x2="1000" y1="0" y2="0">
        {[[0, 'side'], [spot.lo - 0.012, 'side'], [spot.lo + 0.012, 'spot'], [spot.hi - 0.012, 'spot'], [spot.hi + 0.012, 'side'], [1, 'side']]
          .map(([at, kind]) => <stop key={at} offset={at} className={`sd-${kind}`} />)}
      </linearGradient></defs>
      <polygon ref={fill} fill="url(#sd-tone)" />
      <polyline ref={stroke} fill="none" stroke="url(#sd-tone)" vectorEffect="non-scaling-stroke" />
    </svg></div></div></div>
    <div className="sd-volume">Volume</div>
    <div className="sd-heads"><div ref={part('head')}><i /><b className="sd-halo" ref={part('halo')} /><b ref={part('dot')} /></div></div>
    <div className="sd-say">
      <div className="sd-lines" ref={said}>{lines.map(({ text }) => <p key={text}>{text}</p>)}</div>
      <div className="sd-buttons">
        <div data-for="mark">{button('mark', 'Mark spot', 'flag')}</div>
        <div data-for="answer"><h3>You heard</h3>{button('louder', 'Louder', 'peak')}{button('', 'Quieter', 'dip')}</div>
        <div data-for="strength">{button('', 'Weaker')}{button('stronger', 'Stronger')}</div>
      </div>
    </div>
    <div className="sd-pointer" ref={part('pointer')}><i><svg width="26" height="26" viewBox="0 0 24 24"><path d="M5 2.5v17l4.6-4.2 2.9 6.4 2.9-1.3-2.9-6.3 6.3-.5Z" /></svg></i></div>
  </div>
}
