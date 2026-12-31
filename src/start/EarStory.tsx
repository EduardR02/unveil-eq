import { useEffect, useMemo, useRef, useState } from 'react'
import { index } from '../grid'
import { Icon } from '../ui'
import { blendEars, earPaths, type EarShape } from './ear'
import { artificialEar, earColors, faded, heardAt, lineInk, movedTo, paintEars, response, splits, strokeFrom, trace, treblePeak, xOf, type Hearing, type Place } from './hearing'
import { stealth } from './stealth'
import { between, glide, mix, stacked, still, useFrames, useSheet, type Sheet } from './useSheet'

const lines = ['Measured on an artificial ear.', 'Your ears change the sound.', 'What do your ears hear?']

// ---- When things happen, in seconds ------------------------------------------------------------
const T = { cup: 0.35, line: 0.7, drawn: 2.75, peak: 2.35, second: 3.7, third: 5.2, fan: 6.6, end: 8.4 }
const change = 0.85 // how long an ear takes to become another

const rubber: EarShape = { size: 0, wide: 0, lobe: 0, point: 0, tilt: 0, bowl: 0, skin: [65, 74, 76] }
// Each ear with what it does to the treble. The larger one hears the peak lower.
const ears: { at: number; shape: EarShape; hearing: Hearing }[] = [
  { at: -9, shape: rubber, hearing: artificialEar },
  { at: T.second, shape: { size: -0.75, wide: 0.25, lobe: -0.85, point: 0.2, tilt: 0.7, bowl: -0.5, skin: [122, 88, 72] }, hearing: { size: -0.85, depth: 0.1, rise: 0.5 } },
  { at: T.third, shape: { size: 0.72, wide: -0.35, lobe: 0.95, point: 1, tilt: -0.75, bowl: 0.8, skin: [84, 60, 50] }, hearing: { size: 1, depth: -0.1, rise: -0.6 } },
  { at: T.fan, shape: { size: 0.1, wide: 0.45, lobe: 0.35, point: -0.35, tilt: 0.25, bowl: 0.3, skin: [84, 60, 50] }, hearing: { size: -0.2, depth: 0.2, rise: 0.2 } },
]

const data = response(stealth)
const peak = treblePeak(data)

function momentAt(t: number) {
  let shape = ears[0].shape, hearing = ears[0].hearing
  for (const ear of ears.slice(1)) {
    const p = between(t, ear.at, ear.at + change)
    if (!p) break
    shape = blendEars(shape, ear.shape, p)
    hearing = { size: mix(hearing.size, ear.hearing.size, p), depth: mix(hearing.depth, ear.hearing.depth, p), rise: mix(hearing.rise, ear.hearing.rise, p) }
  }
  return { shape, hearing, line: glide(t, T.line, T.drawn), fan: between(t, T.fan, T.end), peak: between(t, T.peak, T.peak + 0.45), left: between(t, T.second, T.second + 0.5) }
}

/** What the page is about. `play` tells it from the beginning, otherwise it opens at rest. */
export function EarStory({ play, over }: { play: boolean; over: () => void }) {
  const [run, setRun] = useState({ from: play && !still() ? 0 : T.end })
  const time = useRef(run.from), painted = useRef(0)
  const [line, setLine] = useState(run.from ? 2 : 0), [resting, setResting] = useState(!!run.from)
  const rig = useRef<SVGSVGElement>(null), hole = useRef<SVGCircleElement>(null)
  const outline = useRef<SVGPathElement>(null), folds = useRef<SVGPathElement>(null), plate = useRef<SVGGElement>(null), cup = useRef<SVGGElement>(null)

  // The drawing follows the same clock as the canvas, without React.
  const posed = useRef(-1)
  function pose(t: number) {
    t = Math.min(t, T.end)
    if (t === posed.current) return
    posed.current = t
    const { shape } = momentAt(t), paths = earPaths(shape), yours = between(t, T.fan, T.fan + change), gone = between(t, T.second - 0.25, T.second + 0.4)
    outline.current!.setAttribute('d', paths.outline)
    outline.current!.style.fill = `color-mix(in srgb, color-mix(in srgb, var(--mint-fill) 24%, var(--bg)) ${100 * yours}%, color-mix(in srgb, color-mix(in srgb, #ffc9a0 ${100 * gone}%, #fff) var(--pale), rgb(${shape.skin.join(' ')})))`
    folds.current!.setAttribute('d', paths.folds)
    for (const node of [outline.current!, folds.current!]) node.style.stroke = yours ? `color-mix(in srgb, var(--mint-line) ${100 * yours}%, var(--ink))` : ''
    plate.current!.style.opacity = String(1 - gone)
    cup.current!.style.transform = `translateX(${-298 * (1 - between(t, T.cup, T.cup + 0.95))}px)`
  }

  // Where the ear canal is. It stays there, so measure it once per size.
  const spot = useRef({ width: 0, height: 0, x: 0, y: 0, below: 0 })
  function paint({ ctx, width, height, token, node }: Sheet) {
    const t = time.current, now = momentAt(t)
    if (spot.current.width !== width || spot.current.height !== height) {
      const box = node.getBoundingClientRect(), at = hole.current!.getBoundingClientRect(), art = rig.current!.getBoundingClientRect()
      spot.current = { width, height, x: at.x + at.width / 2 - box.x, y: at.y + at.height / 2 - box.y, below: art.bottom - box.y }
    }
    const from = spot.current
    // The line runs straight out of the ear. Where the page is narrow and high enough, it turns down into its own row.
    const beside = !stacked(width, height), wide = width > 700, { below } = from
    const place: Place = beside
      ? { x0: from.x, x1: wide ? (width + node.parentElement!.clientWidth) / 2 : width + 8, low: wide ? 300 : 700, y: from.y, perDb: Math.min(from.y / 14, (height - from.y) / 10) }
      : { x0: 30, x1: width + 8, low: 420, y: below + (height - below) * 0.55, perDb: (height - below) / 22 }
    // The line leaves the ear at the height it starts with.
    if (beside) place.y += place.perDb * heardAt(data, index(place.low), artificialEar)
    const fg = token('--fg'), pink = token('--pink-line')
    ctx.lineJoin = ctx.lineCap = 'round'

    // Many ears at the end.
    paintEars(ctx, place, data, 0.85 * now.fan, now.fan * (wide ? 0.9 : 0.85), Math.max(0, t - T.end), earColors(ctx, place, token, width), wide ? 30 : 18)

    // What the artificial ear measured stays behind as a faint outline.
    if (now.left) {
      ctx.globalAlpha = 0.34 * now.left * (1 - now.fan)
      ctx.strokeStyle = fg
      ctx.lineWidth = 1.5
      ctx.setLineDash([2, 6])
      ctx.beginPath()
      trace(ctx, place, i => heardAt(data, i, artificialEar), splits)
      ctx.stroke()
      ctx.setLineDash([])
    }

    // What this ear hears. At the end nobody knows yet, so it dissolves into the others.
    ctx.globalAlpha = 1
    ctx.strokeStyle = lineInk(ctx, place, fg, now.fan)
    ctx.lineWidth = wide ? 4 : 3.2
    strokeFrom(ctx, from, place, data, now.hearing, !beside, now.line)

    // The peak, and where it was.
    function ring(i: number, hearing: Hearing, alpha: number, radius: number) {
      if (alpha <= 0) return
      const x = xOf(place, i), y = place.y - place.perDb * heardAt(data, i, hearing)
      const down = ctx.createLinearGradient(0, y, 0, height)
      down.addColorStop(0, pink)
      down.addColorStop(1, faded(pink, 0))
      ctx.globalAlpha = 0.7 * alpha
      ctx.fillStyle = down
      ctx.fillRect(x - 0.75, y, 1.5, height - y)
      ctx.globalAlpha = alpha
      ctx.beginPath()
      ctx.arc(x, y, radius, 0, 7)
      ctx.fillStyle = token('--bg')
      ctx.fill()
      ctx.strokeStyle = pink
      ctx.lineWidth = wide ? 3 : 2.5
      ctx.stroke()
    }
    const size = wide ? 8 : 6
    ring(peak, artificialEar, 0.4 * now.left * (1 - now.fan), size * 0.8)
    const i = movedTo(peak, now.hearing)
    ring(i, now.hearing, now.peak * (1 - Math.min(1, 2 * now.fan)), size * (1.7 - 0.7 * now.peak))
    ctx.globalAlpha = 1
  }
  const [canvas, draw] = useSheet(sheet => { pose(time.current); paint(sheet) })

  useFrames(rig, seconds => {
    if (still()) return false
    const t = time.current = run.from + seconds, rest = t >= T.end
    // At rest it moves slowly enough for half the frames.
    if (rest && t >= painted.current && t - painted.current < 0.024) return true
    painted.current = t
    draw()
    setLine(t < T.second ? 0 : t < T.fan ? 1 : 2)
    setResting(rest)
    return true
  }, run)
  useEffect(() => { if (resting) over() }, [resting])

  const paths = useMemo(() => earPaths(rubber), [])
  return <>
    <h1>Tune your headphones by ear</h1>
    <p className="sr-only">Headphones are measured on an artificial ear. Your own ears move the peaks and dips in the treble, so you hear them in other places.</p>
    <div className="st-lead" aria-hidden>{lines.map((text, i) => <p key={text} data-on={i === line || undefined}>{text}</p>)}</div>
    <div className="st-stage">
      <svg ref={rig} className="sa-rig" viewBox="0 -72 520 400" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <g transform="translate(22 40.7) scale(.78)">
          <g ref={plate}>
            <rect x="-14" y="-10" width="282" height="324" rx="24" fill="var(--plate)" stroke="#66727a" strokeWidth="3.6" />
            <g fill="var(--bg)" stroke="#66727a" strokeWidth="2.8">{[[14, 18], [240, 18], [14, 286], [240, 286]].map(([x, y]) => <circle key={`${x}${y}`} cx={x} cy={y} r="8" />)}</g>
          </g>
          <g stroke="var(--ink)" strokeWidth="5.2">
            <path ref={outline} d={paths.outline} />
            <path ref={folds} d={paths.folds} />
            <ellipse cx="100" cy="185" rx="8.5" ry="12.5" fill="#0b0d11" stroke="none" />
            <circle ref={hole} cx="100" cy="185" r="1" stroke="none" />
          </g>
        </g>
        {/* The HIFIMAN HE1000 Stealth. Its cup goes around the whole ear. */}
        <g ref={cup}><g transform="translate(526 -322) scale(-1.9 1.9)" stroke="#a9b5b4" strokeWidth="1.8" color="#e3e8ec"><g transform="rotate(-15 80 255)">
          <path d="M76 183h28c27 0 36 13 37 38 2 35-2 69-9 91-5 15-14 22-31 22H68Z" stroke="currentColor" fill="#33393d" />
          <path d="M114 191c14 4 18 14 19 31 2 36-2 68-8 87q-4 14-15 17" stroke="currentColor" strokeWidth="1.5" />
          <path d="M64 178h18c21 0 30 23 30 58 0 45-17 101-40 101H54Z" fill="#704f3c" stroke="#c29b79" />
          <path d="M103 265c-4 27-13 49-22 59" stroke="#ac8060" strokeWidth="1.5" />
          <path d="M64 178c-24 0-40 33-40 76 0 43 11 83 30 83 23 0 40-57 40-101 0-36-12-58-30-58Z" fill="#414a4c" />
          <clipPath id="sa-grille"><path id="sa-window" d="M64 186C44 186 31 214 31 254c0 39 9 75 23 75 16 0 33-51 33-93 0-31-9-50-23-50Z" /></clipPath>
          <use href="#sa-window" fill="#1b2024" />
          <path clipPath="url(#sa-grille)" strokeWidth="2.5" stroke="#849291" d="M22 193l74 9M22 204l74 9M22 215l74 9M22 226l74 9M22 237l74 9M22 248l74 9M22 259l74 9M22 270l74 9M22 281l74 9M22 292l74 9M22 303l74 9M22 314l74 9" />
          <path d="M69 162q0 5-7 6c-30 4-47 38-47 82q0 4 4 4h5v-7h-2c1-43 19-72 47-72h9c20 0 26 24 26 59l-1 14h7l1-14c0-34-5-53-15-62q-3-3-3-10Z" fill="#596566" />
          <circle cx="106.5" cy="248" r="6.5" fill="#303638" /><circle cx="106.5" cy="248" r="2" stroke="currentColor" />
          <rect x="69" y="139" width="24" height="26" rx="3" fill="#303638" />
        </g></g></g>
      </svg>
      <canvas ref={canvas} aria-hidden />
      {resting && !still() && <button type="button" className="st-replay" onClick={() => { setLine(0); setResting(false); setRun({ from: 0 }) }}><Icon name="rewind" size={16} />Replay</button>}
    </div>
  </>
}
