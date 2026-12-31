import { useEffect, useRef, useState, type ReactNode } from 'react'
import { airPodsMax } from './AirPodsMax'
import { dt770 } from './DT770'
import { hd600 } from './HD600'
import { hd800 } from './HD800'
import { headphoneFamily } from './headphoneFamily'
import { hifiMan } from './HiFiMan'
import { ease, mix, songs, songStoryTimes as T, you, moreBass, lessBass, sharp, steps, type Shape } from './songStoryShapes'
import { wh1000xm } from './WH1000XM'
import './song-story.css'

const seenKey = 'overtone.songStory'
const seen = () => { try { return !!localStorage.getItem(seenKey) } catch { return false } }
const still = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

// The headline tells the story. Each line comes once the picture has begun to change, and stays while it holds.
const lines: { at: number; who?: string; text: string }[] = [
  { at: 0, text: 'Some people like more bass than others' },
  { at: T.headphones, text: 'These headphones sound too sharp to you' },
  { at: T.move, text: 'Move the slider until the music sounds right' },
  { at: T.first, who: 'First song', text: 'This song has very few high notes' },
  { at: T.second, who: 'Second song', text: 'The cymbals sound harsh on this song' },
  { at: T.all, text: 'Only one of these songs sounds harsh' },
]
/** How many lines have come. One more is the headline that stays. */
const lineAt = (t: number) => t >= T.rest ? lines.length : lines.findLastIndex(({ at }) => t >= at + 0.35)

/** Each drawing with the size of a record that fits between its cups. */
const drawings: Record<ReturnType<typeof headphoneFamily>, { art: ReactNode; fit: number }> = {
  hifiMan: { art: hifiMan, fit: 0.82 }, hd600: { art: hd600, fit: 0.86 }, hd800: { art: hd800, fit: 0.68 }, dt770: { art: dt770, fit: 0.68 }, airPodsMax: { art: airPodsMax, fit: 0.7 },
  wh1000xm: { art: wh1000xm, fit: 0.72 },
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

// From back to front, with how far each moves up when all of them are in sight.
const discs = [{ up: 116, tone: 'var(--balance-line)' }, { up: 58, tone: 'var(--balance-line)' }, { up: 0, tone: 'var(--pink-line)' }]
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

/** Why one song isn't enough to judge your headphones, told by the page's headline. Plays once by itself. `children` stay below the headline. */
export function SongStory({ headphones: name, children }: { headphones: string; children: ReactNode }) {
  const { art: drawing, fit } = drawings[headphoneFamily(name)]
  const [first] = useState(() => typeof localStorage !== 'undefined' && !still() && !seen())
  const [run, setRun] = useState(first ? 1 : 0) // 0 is the picture it ends with
  const [line, setLine] = useState(first ? -1 : lines.length)
  const canvas = useRef<HTMLCanvasElement>(null), art = useRef<SVGSVGElement>(null), headphones = useRef<SVGGElement>(null)
  const people = useRef<(HTMLDivElement | null)[]>([]), records = useRef<(SVGGElement | null)[]>([])

  useEffect(() => { try { localStorage.setItem(seenKey, 'seen') } catch { /* It plays again next time. */ } }, [])

  useEffect(() => {
    const node = canvas.current!, ctx = node.getContext('2d')
    if (!ctx) return
    let width = 0, height = 0, from = { listener: 0, headphones: 0 }
    let time = run ? 0 : T.rest, last = 0, id = 0, visible = true, tokens: Record<string, string> = {}
    const token = (name: string) => tokens[name] ??= getComputedStyle(node).getPropertyValue(name).trim()
    const fade = (hex: string, alpha: number) => hex + Math.round(255 * Math.min(1, Math.max(0, alpha))).toString(16).padStart(2, '0')

    // The parts that are drawings.
    function pose(t: number) {
      const gone = ease(t, T.headphones - 0.15, T.headphones + 0.4), on = ease(t, T.headphones, T.headphones + 0.7)
      people.current.forEach((el, i) => {
        const from = i * T.listener, p = ease(t, from, from + 0.5)
        el!.style.opacity = String(p * (1 - gone))
        el!.style.transform = `translateY(${8 * (1 - p)}px)`
      })
      headphones.current!.style.opacity = String(on)
      headphones.current!.style.transform = `translateY(${-46 * (1 - on)}px)`
      // They turn mint once they sound the way you like.
      headphones.current!.style.setProperty('--pads', `${100 * ease(t, T.move + 1.5, T.move + 2.4)}%`)
      const starts = [T.first, T.all, T.second], all = ease(t, T.all, T.all + 0.9)
      records.current.forEach((el, i) => {
        const p = ease(t, starts[i], starts[i] + 0.6), out = i ? 0 : ease(t, T.second, T.second + 0.5) * (1 - all)
        el!.style.opacity = String(p * (1 - out))
        el!.style.transform = `translate(200px, ${240 + 70 * (1 - p) - 90 * out - all * discs[i].up}px) scale(${mix(fit, Math.min(fit, 0.78), all)}) rotate(${(t * 38 + i * 50) % 360}deg)`
      })
    }

    // Every line runs out at the right edge.
    function ink(color: string, alpha: number, left: number, start = 1) {
      const paint = ctx!.createLinearGradient(left, 0, width, 0)
      paint.addColorStop(0, fade(color, alpha * start))
      paint.addColorStop(0.12, fade(color, alpha))
      paint.addColorStop(0.9, fade(color, alpha))
      paint.addColorStop(1, fade(color, 0))
      return paint
    }
    function trace(at: (i: number) => number, left: number, y: number, scale: number, upTo = 1) {
      ctx!.beginPath()
      for (let i = 0; i <= upTo * steps; i++) ctx!.lineTo(left + (width - left) * i / steps, y - height * scale * at(i))
      ctx!.stroke()
    }

    function paint(t: number) {
      ctx!.clearRect(0, 0, width, height)
      ctx!.lineCap = ctx!.lineJoin = 'round'
      const wide = width > 450, x0 = from.headphones, base = 0.57 * height, bold = wide ? 3.6 : 3
      const fg = token('--fg'), mint = token('--mint-line'), sky = token('--balance-line'), pink = token('--pink-line')

      // Two people, two lines. The second one is yours and grows into the picture.
      const grow = ease(t, T.headphones, T.headphones + 0.9), out = 1 - ease(t, T.headphones - 0.1, T.headphones + 0.3)
      if (out > 0) {
        ctx!.lineWidth = bold
        ctx!.strokeStyle = ink(sky, out, from.listener)
        trace(i => moreBass[i], from.listener, 0.4 * height, 0.62, ease(t, 0.2, 1.2))
      }
      const match = ease(t, T.move + 0.8, T.move + 2.3), left = mix(from.listener, x0, grow)

      // The difference between two lines is a sheet: what is too sharp here, and what a song adds.
      function sheet(shape: Shape, amount: number, color: string, alpha: number, phase: number, sway = 0.07) {
        if (amount * alpha <= 0.01) return
        const count = wide ? 11 : 8
        ctx!.strokeStyle = ink(color, 1, x0, 0)
        for (let n = 1; n <= count; n++) {
          const u = n / count
          ctx!.lineWidth = n === count ? 2.2 : 1.1
          ctx!.globalAlpha = alpha * (n === count ? 1 : 0.3 + 0.3 * u)
          trace(i => you[i] + amount * u * shape[i] * (1 + sway * Math.sin(i / steps * 7 - t * 1.5 + phase)), x0, base, 1)
        }
        ctx!.globalAlpha = 1
      }
      const drawn = ease(t, T.headphones + 0.4, T.headphones + 1.3)
      if (match < 1) sheet(sharp, 1 - match, pink, ease(t, T.headphones + 1, T.headphones + 1.5), 0, 0)

      const all = ease(t, T.all, T.all + 0.9), dim = 1 - 0.38 * all
      sheet(songs[0], ease(t, T.first + 0.25, T.first + 1) * (1 - ease(t, T.second, T.second + 0.6) * (1 - all)), sky, dim, 0)
      sheet(songs[1], all, sky, dim, 2)
      sheet(songs[2], ease(t, T.second + 0.25, T.second + 1), pink, 1, 4)

      ctx!.lineWidth = bold
      ctx!.strokeStyle = ink(mint, 1, left)
      trace(i => mix(lessBass[i], you[i], grow), left, mix(0.8 * height, base, grow), mix(0.62, 1, grow), ease(t, T.listener + 0.2, T.listener + 1.2))
      if (drawn > 0 && match < 1) {
        ctx!.strokeStyle = ink(fg, 1 - ease(match, 0.6, 1), x0)
        trace(i => you[i] + (1 - match) * sharp[i], x0, base, 1, drawn)
      }

      // The slider you'll move in Balance.
      const slider = ease(t, T.move, T.move + 0.5) * (1 - ease(t, T.first - 0.2, T.first + 0.2))
      if (slider > 0) {
        const a = x0 + 0.1 * (width - x0), b = x0 + 0.52 * (width - x0), y = 0.89 * height, x = mix(a, b, match)
        ctx!.globalAlpha = slider
        ctx!.lineWidth = 4
        for (const [end, color] of [[b, token('--lift')], [x, sky]] as const) {
          ctx!.strokeStyle = color
          ctx!.beginPath(); ctx!.moveTo(a, y); ctx!.lineTo(end, y); ctx!.stroke()
        }
        ctx!.fillStyle = sky
        ctx!.beginPath(); ctx!.arc(x, y, wide ? 9 : 7, 0, 7); ctx!.fill()
        ctx!.globalAlpha = 1
      }
    }
    const draw = () => { if (width) { pose(time); paint(time) } }

    function measure() {
      width = node.clientWidth; height = node.clientHeight
      from = { listener: people.current[0]!.clientWidth + 6, headphones: art.current!.clientWidth * 0.93 }
      const scale = Math.min(3, Math.max(2, devicePixelRatio))
      node.width = Math.round(width * scale); node.height = Math.round(height * scale)
      ctx!.setTransform(scale, 0, 0, scale, 0, 0)
      draw()
    }
    const size = new ResizeObserver(measure)
    size.observe(node)
    const theme = new MutationObserver(() => { tokens = {}; draw() })
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    measure()

    function next(now: number) {
      id = requestAnimationFrame(next)
      // At rest it only sways, so half the frames are enough.
      if (time >= T.rest && last && now - last < 30) return
      time += last ? Math.min(0.1, (now - last) / 1000) : 0
      last = now
      draw()
      setLine(lineAt(time))
    }
    function go() {
      cancelAnimationFrame(id)
      last = 0
      if (visible && !still()) id = requestAnimationFrame(next)
    }
    const sight = new IntersectionObserver(entries => { visible = entries.at(-1)!.isIntersecting; go() })
    sight.observe(node)
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    function settle() {
      if (still()) { time = T.rest; setLine(lines.length); draw() }
      go()
    }
    motion.addEventListener('change', settle)
    go()
    return () => {
      cancelAnimationFrame(id)
      for (const observer of [size, theme, sight]) observer.disconnect()
      motion.removeEventListener('change', settle)
    }
  }, [run, fit])

  const told = line === lines.length
  return <>
    <div className="ss-head">
      <h1 data-on={told || undefined}>Choose a few songs <span>you know well</span></h1>
      {lines.map(({ text }, i) => <p key={text} aria-hidden data-on={line === i || undefined}>{text}</p>)}
      {told && !still() && <button type="button" className="ss-replay" onClick={() => { setLine(-1); setRun(run + 1) }}>Replay</button>}
    </div>
    {children}
    <ul className="sr-only">{lines.map(({ who, text }) => <li key={text}>{who && `${who}: `}{text}</li>)}</ul>
    <div className="ss-stage" aria-hidden>
      <canvas ref={canvas} />
      <svg ref={art} className="ss-headphones" viewBox="0 0 400 352" fill="none" stroke="#a9b5b4" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
        {discs.map(({ tone }, i) => <g key={i} ref={el => { records.current[i] = el }}><Disc tone={tone} /></g>)}
        <g ref={headphones} className="ss-pads">{drawing}</g>
      </svg>
      {['var(--balance-line)', 'var(--mint-line)'].map((tone, i) => <div key={tone} className="ss-listener" ref={el => { people.current[i] = el }}>
        <Listener tone={tone} long={!!i} />
      </div>)}
    </div>
  </>
}
