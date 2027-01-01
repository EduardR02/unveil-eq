import { useEffect, useRef, useState, type ReactNode } from 'react'
import { airPodsMax } from './AirPodsMax'
import { dt770 } from './DT770'
import { hd600 } from './HD600'
import { hd800 } from './HD800'
import { headphoneFamily } from './headphoneFamily'
import { hifiMan } from './HiFiMan'
import { ease, elsewhere, mix, moves, sharp, songs, songStoryTimes as T, steps, theirs, you, type Shape } from './songStoryShapes'
import { wh1000xm } from './WH1000XM'
import './song-story.css'

const seenKey = 'overtone.songStory'
let seenHere = false // where nothing can be saved
/** True once. From then on the picture opens as it ends. */
function firstTime() {
  if (seenHere || typeof window === 'undefined') return false
  try { return !localStorage.getItem(seenKey) } catch { return true }
}
const still = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

// The headline tells the story, always in two rows. Each line comes once the picture has begun to change, and stays while it holds.
const lines: { at: number; text: [string, string] }[] = [
  { at: 0, text: ['Even when music sounds', 'natural, tastes differ'] },
  { at: T.headphones, text: ['Your headphones may not', 'sound the way you like'] },
  { at: T.move, text: ['In Balance, move', 'the slider until they do'] },
  { at: T.one, text: ['But one song can', 'give you the wrong idea'] },
  { at: T.any, text: ['Those cymbals might sound', 'harsh on any headphones'] },
  { at: T.other, text: ['Try other songs.', 'Do you still hear it?'] },
]
/** Which line is told. After the last one, the headline that stays. */
const lineAt = (t: number) => t >= T.choose + 0.35 ? lines.length : lines.findLastIndex(({ at }) => t >= at + 0.35)

/** Each drawing with the size of a record that fits between its cups. */
const drawings: Record<ReturnType<typeof headphoneFamily>, { art: ReactNode; fit: number }> = {
  hd600: { art: hd600, fit: 0.86 }, airPodsMax: { art: airPodsMax, fit: 0.7 }, hifiMan: { art: hifiMan, fit: 0.82 },
  hd800: { art: hd800, fit: 0.68 }, dt770: { art: dt770, fit: 0.68 }, wh1000xm: { art: wh1000xm, fit: 0.72 },
}

function Listener({ tone, long }: { tone: string; long?: boolean }) {
  return <svg viewBox="0 0 100 100" fill="none" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" stroke="var(--ink)" style={{ '--tone': tone } as React.CSSProperties}>
    {long && <path d="M27 68C21 36 30 13 50 13s29 23 23 55q-9 5-15-1H42q-6 6-15 1Z" fill="var(--hair-b)" />}
    <path d="M10 99c0-18 12-24 31-28V58h18v13c19 4 31 10 31 28" fill="var(--skin)" stroke="none" />
    <path d="M10 99c0-18 12-24 31-28q9 9 18 0c19 4 31 10 31 28Z" fill="color-mix(in srgb, var(--tone) 26%, var(--bg))" stroke="var(--tone)" />
    <path d="M33 38c0-12 6-19 17-19s17 7 17 19c0 15-7 26-17 26S33 53 33 38Z" fill="var(--skin)" />
    {long ? <path d="M33 40c0-14 6-22 17-22s17 8 17 22c-9-2-16-6-20-13-3 6-8 11-14 13Z" fill="var(--hair-b)" />
      : <path d="M33 37c-4-13 4-23 17-23s21 10 17 23c-2-6-5-9-9-9-7 1-19-2-25 9Z" fill="var(--hair-a)" />}
    <path d="M41 43q3 2.6 6 0m6 0q3 2.6 6 0M46 53q4 3 8 0" strokeWidth="2" />
    <path d="M29 38C28 2 72 2 71 38" strokeWidth="4" stroke="#8d9a9b" />
    <rect x="24" y="33" width="9" height="19" rx="4.5" fill="#414a4c" stroke="var(--tone)" />
    <rect x="67" y="33" width="9" height="19" rx="4.5" fill="#414a4c" stroke="var(--tone)" />
  </svg>
}

/** The songs in the order they come, from back to front. */
const playlist = [
  { at: T.one, shape: songs.harsh, tone: 'pink', phase: 4 }, { at: T.other, shape: songs.warm, tone: 'balance', phase: 2 }, { at: T.more, shape: songs.dull, tone: 'balance', phase: 0 },
]
/** How clear each song is, and how many came after it. Each one stays when the next plays, but quieter. At the end all are alike. */
function songsAt(t: number) {
  const all = ease(t, T.choose, T.choose + 0.9)
  return playlist.map((_, i) => {
    const after = playlist.slice(i + 1).reduce((sum, { at }) => sum + ease(t, at, at + 0.8), 0)
    return { after, level: mix(mix(1, 0.3, Math.min(1, after)), 0.8, all) }
  })
}
function Disc({ tone }: { tone: string }) {
  return <>
    <circle r="66" fill="var(--disc)" stroke="var(--groove)" strokeWidth="2.5" />
    <g stroke="var(--groove)" strokeWidth="2">
      <circle r="54" strokeOpacity=".5" /><circle r="43" strokeOpacity=".5" />
      <path d="M-20-55A58 58 0 0 1 20-55M20 55A58 58 0 0 1-20 55" stroke="#c9d1da" strokeWidth="3" />
    </g>
    <circle r="27" fill={tone} stroke="none" />
    <path d="M0-17A17 17 0 0 1 17 0" stroke="#0b0d11" strokeOpacity=".45" strokeWidth="3" />
    <circle r="4.5" fill="#0b0d11" stroke="none" />
  </>
}

/** How much of the picture belongs to each of the two other headphones the harsh song is tried on. */
function awayAt(t: number) {
  const first = ease(t, T.any, T.any + 0.6), second = ease(t, T.any + 1.8, T.any + 2.4), home = ease(t, T.other - 0.9, T.other - 0.3)
  return [first * (1 - second), second * (1 - home)]
}

/** Why one song isn't enough to judge your headphones, told by the page's headline. Plays once by itself.
 * `top` shares its row with Replay, and `children` stay below the headline. */
export function SongStory({ headphones: name, top, children }: { headphones: string; top: ReactNode; children: ReactNode }) {
  const family = headphoneFamily(name)
  const sets = [drawings[family], ...Object.entries(drawings).filter(([other]) => other !== family).slice(0, 2).map(([, other]) => other)]
  const [first] = useState(() => !still() && firstTime())
  const [run, setRun] = useState(first ? 1 : 0) // 0 is the picture it ends with
  const [line, setLine] = useState(first ? -1 : lines.length)
  const behind = useRef<HTMLCanvasElement>(null), front = useRef<HTMLCanvasElement>(null), art = useRef<HTMLDivElement>(null)
  const people = useRef<(HTMLDivElement | null)[]>([]), records = useRef<(HTMLDivElement | null)[]>([]), headphones = useRef<(SVGSVGElement | null)[]>([])

  useEffect(() => {
    seenHere = true
    try { localStorage.setItem(seenKey, 'seen') } catch { /* It stays seen until the page closes. */ }
  }, [])

  useEffect(() => {
    // The songs' sheets sway all the time, the lines in front of them only move between scenes. So each has a canvas.
    const node = front.current!, lines2d = node.getContext('2d'), sheets2d = behind.current!.getContext('2d')
    if (!lines2d || !sheets2d) return
    let ctx = lines2d
    let width = 0, height = 0, unit = 1, from = { listener: 0, headphones: 0 }
    let time = run ? 0 : T.rest, last = 0, id = 0, timer = 0, visible = true, tokens: Record<string, string> = {}, inks: Record<string, CanvasGradient> = {}
    const token = (name: string) => tokens[name] ??= getComputedStyle(node).getPropertyValue(name).trim()
    const fade = (hex: string, alpha: number) => hex + Math.round(255 * Math.min(1, Math.max(0, alpha))).toString(16).padStart(2, '0')
    const fits = sets.map(({ fit }) => fit)

    // The drawings only move and fade, and only what changed is written.
    const written = new Map<Element, Record<string, string>>()
    function put(el: HTMLElement | SVGElement, name: string, value: string) {
      let was = written.get(el)
      if (!was) written.set(el, was = {})
      if (was[name] === value) return
      was[name] = value
      el.style.setProperty(name, value)
    }
    function show(el: HTMLElement | SVGElement, opacity: number) {
      put(el, 'opacity', opacity.toFixed(3))
      put(el, 'visibility', opacity > 0.001 ? 'visible' : 'hidden')
    }
    const places: string[] = [] // where each record is now
    function pose(t: number, [a, b]: number[]) {
      const gone = ease(t, T.headphones - 0.15, T.headphones + 0.4), on = ease(t, T.headphones, T.headphones + 0.7)
      people.current.forEach((el, i) => {
        const from = i * T.listener, p = ease(t, from, from + 0.5)
        show(el!, p * (1 - gone))
        put(el!, 'transform', `translateY(${(8 * (1 - p)).toFixed(2)}px)`)
      })
      const mine = 1 - a - b
      ;[on * mine, a, b].forEach((opacity, i) => show(headphones.current[i]!, opacity))
      put(headphones.current[0]!, 'transform', on < 1 ? `translateY(${(-46 * unit * (1 - on)).toFixed(2)}px)` : 'none')
      // They turn mint once they sound the way you like.
      put(headphones.current[0]!, '--pads', `${Math.round(100 * ease(t, T.move + 1.5, T.move + 2.4))}%`)
      const room = fits[0] * mine + fits[1] * a + fits[2] * b
      // The song that plays is in front. Those before it move up.
      const stacked = ease(t, T.other, T.other + 0.8), now = songsAt(t)
      records.current.forEach((el, i) => {
        const p = ease(t, playlist[i].at, playlist[i].at + 0.6)
        show(el!, p * Math.min(1, 0.35 + 0.8125 * now[i].level))
        places[i] = `translateY(${(unit * (70 * (1 - p) - 58 * now[i].after)).toFixed(2)}px) scale(${mix(room, Math.min(fits[0], 0.78), stacked).toFixed(4)})`
      })
    }

    // Every line runs out at the right edge.
    function ink(color: string, alpha: number, left: number, start = 1) {
      const key = `${color} ${alpha.toFixed(3)} ${left.toFixed(1)} ${start}`
      if (inks[key]) return inks[key]
      const paint = ctx.createLinearGradient(left, 0, width, 0)
      paint.addColorStop(0, fade(color, alpha * start))
      paint.addColorStop(0.12, fade(color, alpha))
      paint.addColorStop(0.9, fade(color, alpha))
      paint.addColorStop(1, fade(color, 0))
      // Only those that come back are worth keeping.
      return alpha === 1 ? inks[key] = paint : paint
    }
    /** `line`, plus `amount` of `more`, from the step `first` on. With a `tail`, it skips from `upTo` to there. */
    function trace(line: Shape, left: number, y: number, scale: number, upTo = 1, more?: Shape, amount = 0, first = 0, tail = steps + 1) {
      const wide = (width - left) / steps, tall = height * scale, end = upTo * steps
      ctx.beginPath()
      const at = (i: number) => y - tall * (more ? line[i] + amount * more[i] : line[i])
      for (let i = first; i <= end; i++) ctx.lineTo(left + wide * i, at(i))
      if (tail <= steps) ctx.moveTo(left + wide * tail, at(tail))
      for (let i = tail + 1; i <= steps; i++) ctx.lineTo(left + wide * i, at(i))
      ctx.stroke()
    }

    const other: Shape = new Float32Array(steps + 1), swayed: Shape = new Float32Array(steps + 1)
    let dirty = 0 // where the sheets begin
    let settled = false // whether the lines are already drawn as they stay until the next scene
    function paint(t: number, [a, b]: number[], moving: boolean) {
      const wide = width > 450, x0 = from.headphones, base = 0.57 * height, bold = wide ? 3.6 : 3
      const fg = token('--fg'), mint = token('--mint-line'), sky = token('--balance-line'), pink = token('--pink-line')

      const grow = ease(t, T.headphones, T.headphones + 0.9)
      const match = ease(t, T.move + 0.8, T.move + 2.3), left = mix(from.listener, x0, grow)

      // Other headphones have a line of their own. What the song adds stays.
      const elsewhereNow = a + b
      let heard = you
      if (elsewhereNow) {
        heard = other
        for (let i = 0; i <= steps; i++) other[i] = you[i] + a * elsewhere[0][i] + b * elsewhere[1][i]
      }

      // The difference between two lines is a sheet: what is too sharp here, and what a song adds.
      function sheet(shape: Shape, amount: number, color: string, alpha: number, phase: number, sway = 0.07) {
        if (amount * alpha <= 0.01) return
        const count = wide ? 11 : 8
        // Where the sheet is thinner than a third of a pixel, the line in front covers it, except at its faded end.
        let first = steps, end = 0
        for (let i = 0; i <= steps; i++) {
          swayed[i] = amount * shape[i] * (1 + sway * Math.sin(i / steps * 7 - t * 1.5 + phase))
          if (Math.abs(swayed[i]) * height > 0.33) { first = Math.min(first, i); end = i }
        }
        if (first > end) return
        first = Math.max(0, first - 1)
        end = Math.min(steps, end + 1)
        const faded = Math.round(0.88 * steps)
        if (end >= faded) end = steps
        dirty = Math.min(dirty, x0 + (width - x0) * first / steps - 3)
        ctx.strokeStyle = ink(color, 1, x0, 0)
        for (let n = 1; n <= count; n++) {
          const u = n / count
          ctx.lineWidth = n === count ? 2.2 : 1.1
          ctx.globalAlpha = alpha * (n === count ? 1 : 0.3 + 0.3 * u)
          trace(heard, x0, base, 1, end / steps, swayed, u, first, end < steps ? faded : undefined)
        }
        ctx.globalAlpha = 1
      }
      ctx = sheets2d!
      if (dirty < width) ctx.clearRect(dirty, 0, width - dirty, height)
      dirty = width
      const drawn = ease(t, T.headphones + 0.4, T.headphones + 1.3)
      if (match < 1) sheet(sharp, 1 - match, pink, ease(t, T.headphones + 1, T.headphones + 1.5), 0, 0)

      const now = songsAt(t)
      playlist.forEach(({ at, shape, tone, phase }, i) => sheet(shape, ease(t, at + 0.4, at + 1.2), tone === 'pink' ? pink : sky, now[i].level, phase))

      if (settled && !moving) return
      settled = !moving
      ctx = lines2d!
      ctx.clearRect(0, 0, width, height)
      ctx.lineWidth = bold
      // Two people, two lines. The second one is yours and grows into the picture.
      const out = 1 - ease(t, T.headphones - 0.1, T.headphones + 0.3)
      if (out > 0) {
        ctx.strokeStyle = ink(sky, out, from.listener)
        trace(theirs, from.listener, 0.38 * height, 0.8, ease(t, 0.2, 1.2))
      }
      ctx.strokeStyle = ink(mint, 1 - elsewhereNow, left)
      trace(heard, left, mix(0.84 * height, base, grow), mix(0.8, 1, grow), ease(t, T.listener + 0.2, T.listener + 1.2))
      if (elsewhereNow) {
        ctx.strokeStyle = ink(fg, elsewhereNow, x0)
        trace(heard, x0, base, 1)
      }
      if (drawn > 0 && match < 1) {
        ctx.strokeStyle = ink(fg, 1 - ease(match, 0.6, 1), x0)
        trace(you, x0, base, 1, drawn, sharp, 1 - match)
      }

      // The slider you'll move in Balance.
      const slider = ease(t, T.move, T.move + 0.5) * (1 - ease(t, T.one - 0.2, T.one + 0.2))
      if (slider > 0) {
        const start = x0 + 0.1 * (width - x0), end = x0 + 0.52 * (width - x0), y = 0.89 * height, x = mix(start, end, match)
        ctx.globalAlpha = slider
        ctx.lineWidth = 4
        for (const [to, color] of [[end, token('--lift')], [x, sky]] as const) {
          ctx.strokeStyle = color
          ctx.beginPath(); ctx.moveTo(start, y); ctx.lineTo(to, y); ctx.stroke()
        }
        ctx.fillStyle = sky
        ctx.beginPath(); ctx.arc(x, y, wide ? 9 : 7, 0, 7); ctx.fill()
        ctx.globalAlpha = 1
      }
    }
    function turn(t: number) {
      records.current.forEach((el, i) => { if (t >= playlist[i].at) put(el!, 'transform', `${places[i]} rotate(${((t * 38 + i * 50) % 360).toFixed(2)}deg)`) })
    }
    function draw() {
      if (!width) return
      const away = awayAt(time), moving = moves.some(([from, to]) => time >= from && time < to)
      if (moving || !settled) pose(time, away)
      turn(time)
      paint(time, away, moving)
    }

    function measure() {
      width = node.clientWidth; height = node.clientHeight
      const drawing = art.current!.clientWidth
      unit = drawing / 400
      from = { listener: people.current[0]!.clientWidth + 6, headphones: drawing * 0.93 }
      const scale = Math.min(3, Math.max(2, devicePixelRatio))
      for (const { canvas, context } of [{ canvas: node, context: lines2d! }, { canvas: behind.current!, context: sheets2d! }]) {
        canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale)
        context.setTransform(scale, 0, 0, scale, 0, 0)
        context.lineCap = context.lineJoin = 'round'
      }
      inks = {}
      settled = false
      draw()
    }
    const size = new ResizeObserver(measure)
    size.observe(node)
    const theme = new MutationObserver(() => { tokens = {}; inks = {}; settled = false; draw() })
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    measure()

    let told = NaN, pause = 0, fast = false
    function next(now: number) {
      if (last && !pause && now - last < 12) fast = true
      time += last ? Math.min(pause + 100, now - last) / 1000 : 0
      last = now
      draw()
      const line = lineAt(time)
      if (line !== told) setLine(told = line)
      // Between scenes the sheets only sway, for which half the frames are enough. Without a sheet, nothing happens until the next scene.
      const scene = moves.find(([, to]) => time < to), until = scene ? (scene[0] - time) * 1000 : Infinity
      pause = until <= 0 ? fast ? 16 : 0 : Math.min(until, time < T.one ? Infinity : 33)
      if (pause) timer = window.setTimeout(() => { id = requestAnimationFrame(next) }, pause - (fast ? 4 : 8))
      else id = requestAnimationFrame(next)
    }
    function stop() {
      cancelAnimationFrame(id)
      clearTimeout(timer)
    }
    function go() {
      stop()
      last = 0
      if (!visible || still()) return
      id = requestAnimationFrame(next)
    }
    const sight = new IntersectionObserver(entries => { visible = entries.at(-1)!.isIntersecting; go() })
    sight.observe(node)
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    function settle() {
      if (still()) { time = T.rest; setLine(lines.length); settled = false; draw() }
      go()
    }
    motion.addEventListener('change', settle)
    go()
    return () => {
      stop()
      for (const observer of [size, theme, sight]) observer.disconnect()
      motion.removeEventListener('change', settle)
    }
  }, [run, family])

  const told = line === lines.length
  return <>
    <div className="ss-top">
      {top}
      {told && !still() && <button type="button" className="ss-replay" onClick={() => { setLine(-1); setRun(run + 1) }}>Replay</button>}
    </div>
    <div className="ss-head">
      <h1 data-on={told || undefined}>Choose a few songs <span>you know well</span></h1>
      {lines.map(({ at, text }, i) => <p key={at} aria-hidden data-on={line === i || undefined}>{text[0]} <span>{text[1]}</span></p>)}
    </div>
    {children}
    <p className="sr-only">{lines.map(({ text }) => text.join(' ').replace(/[^?]$/, '$&.')).join(' ')}</p>
    <div className="ss-stage" aria-hidden>
      <canvas ref={behind} />
      <canvas ref={front} />
      <div ref={art} className="ss-art">
        {playlist.map(({ tone }, i) => <div key={i} ref={el => { records.current[i] = el }} className="ss-disc"><svg viewBox="-70 -70 140 140" fill="none" strokeLinecap="round"><Disc tone={`var(--${tone}-line)`} /></svg></div>)}
        {sets.map(({ art }, i) => <svg key={i} ref={el => { headphones.current[i] = el }} className="ss-headphones" viewBox="0 0 400 352" fill="none" stroke="#a9b5b4" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">{art}</svg>)}
      </div>
      {['var(--balance-line)', 'var(--mint-line)'].map((tone, i) => <div key={tone} className="ss-listener" ref={el => { people.current[i] = el }}>
        <Listener tone={tone} long={!!i} />
      </div>)}
    </div>
  </>
}
