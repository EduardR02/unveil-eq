import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../ui'
import { drift } from '../motion'
import { blendEars, earPaths, type EarShape } from './ear'
import { artificialEar, earColors, heardAt, kept, lineInk, movedTo, paintEars, response, splits, strokeFrom, trace, treblePeak, xOf, type Hearing } from './hearing'
import { storyDue, storySeen } from './firstVisit'
import { art, layOut, reachOf } from './layout'
import { stealth } from './stealth'
import { between, glide, mix, useFrames, useSheet, useStill, type Sheet } from './useSheet'

const lines = ['Measured on an artificial ear.', 'Your ears change the sound.', 'What do your ears hear?']

// ---- When things happen, in seconds ------------------------------------------------------------
const T = { cup: 0.35, line: 0.7, drawn: 2.75, peak: 2.35, second: 3.7, third: 5.2, fan: 6.6, end: 8.4 }
const change = 0.85 // how long an ear takes to become another
// In between, everything stands still for a moment.
const pauses = [[0, T.cup], [T.peak + 0.45, T.second - 0.25], [T.second + change, T.third], [T.third + change, T.fan]]
const pauseAt = (t: number) => pauses.find(([from, to]) => t >= from && t < to)

const rubber: EarShape = { size: 0, wide: 0, lobe: 0, point: 0, tilt: 0, bowl: 0, skin: [65, 74, 76] }
// Each ear with what it does to the treble. The larger one hears the peak lower.
const ears: { at: number; shape: EarShape; hearing: Hearing }[] = [
  { at: -9, shape: rubber, hearing: artificialEar },
  { at: T.second, shape: { size: -0.75, wide: 0.25, lobe: -0.85, point: 0.2, tilt: 0.7, bowl: -0.5, skin: [122, 88, 72] }, hearing: { size: -0.85, depth: 0.1, rise: 0.5 } },
  { at: T.third, shape: { size: 0.72, wide: -0.35, lobe: 0.95, point: 1, tilt: -0.75, bowl: 0.8, skin: [84, 60, 50] }, hearing: { size: 1, depth: -0.1, rise: -0.6 } },
  { at: T.fan, shape: { size: 0.1, wide: 0.45, lobe: 0.35, point: -0.35, tilt: 0.25, bowl: 0.3, skin: [84, 60, 50] }, hearing: { size: -0.2, depth: 0.2, rise: 0.2 } },
]

function measured() {
  const data = response(stealth)
  return { data, peak: treblePeak(data), reach: reachOf(data, Array.from({ length: 60 }, (_, i) => momentAt(i / 59 * T.end).hearing)) }
}
let ready: ReturnType<typeof measured> | undefined // only once somebody sees it

function momentAt(t: number) {
  let shape = ears[0].shape, hearing = ears[0].hearing
  for (let i = 1; i < ears.length; i++) {
    const ear = ears[i]
    const p = between(t, ear.at, ear.at + change)
    if (!p) break
    if (p === 1) { ({ shape, hearing } = ear); continue } // the same object for as long as it doesn't change
    shape = blendEars(shape, ear.shape, p)
    hearing = { size: mix(hearing.size, ear.hearing.size, p), depth: mix(hearing.depth, ear.hearing.depth, p), rise: mix(hearing.rise, ear.hearing.rise, p) }
  }
  return { shape, hearing, line: glide(t, T.line, T.drawn), fan: between(t, T.fan, T.end), peak: between(t, T.peak, T.peak + 0.45), left: between(t, T.second, T.second + 0.5) }
}

/** What the page is about. `play` tells it from the beginning, otherwise it opens at rest. Someone's own `title` takes the
 * headline's place whenever it rests. Without room in the drawing, Replay stands in `row`. */
export function EarStory({ play, over, title, row }: { play: boolean; over: () => void; title?: string; row: HTMLElement | null }) {
  const { data, peak, reach } = ready ??= measured(), calm = useStill()
  const [run, setRun] = useState({ from: play && !calm ? 0 : T.end })
  const time = useRef(run.from)
  const [line, setLine] = useState(run.from ? 2 : 0), [resting, setResting] = useState(!!run.from)
  const rig = useRef<SVGSVGElement>(null), corner = useRef<HTMLDivElement>(null)
  const outline = useRef<SVGPathElement>(null), folds = useRef<SVGPathElement>(null), plate = useRef<SVGGElement>(null), cup = useRef<SVGGElement>(null)

  // The drawing follows the same clock as the canvas, without React. Only what changed is written.
  const posed = useRef<{ rest?: boolean; shape?: EarShape; fill?: string; stroke?: string; plate?: string; cup?: string }>({})
  function pose(t: number, { shape }: ReturnType<typeof momentAt>) {
    const last = posed.current
    if (last.rest && t >= T.end) return
    const yours = between(t, T.fan, T.fan + change), gone = between(t, T.second - 0.25, T.second + 0.4)
    const fill = `color-mix(in srgb, color-mix(in srgb, var(--mint-fill) 24%, var(--bg)) ${100 * yours}%, color-mix(in srgb, color-mix(in srgb, #ffc9a0 ${100 * gone}%, #fff) var(--pale), rgb(${shape.skin.join(' ')})))`
    const stroke = yours ? `color-mix(in srgb, var(--mint-line) ${100 * yours}%, var(--ink))` : ''
    const opacity = String(1 - gone), slid = `translateX(${-298 * (1 - between(t, T.cup, T.cup + 0.95)) - 34 * gone}px)`
    if (shape !== last.shape) {
      const paths = earPaths(shape)
      outline.current!.setAttribute('d', paths.outline)
      folds.current!.setAttribute('d', paths.folds)
    }
    if (fill !== last.fill) outline.current!.style.fill = fill
    if (stroke !== last.stroke) outline.current!.style.stroke = folds.current!.style.stroke = stroke
    if (opacity !== last.plate) plate.current!.style.opacity = opacity
    if (slid !== last.cup) cup.current!.style.transform = slid
    posed.current = { rest: t >= T.end, shape, fill, stroke, plate: opacity, cup: slid }
  }

  // Moves the drawing with the line, in the same frame.
  const laid = useRef<ReturnType<typeof layOut> & { page: number; stage: number; height: number }>(null)
  function lay(page: number, height: number, stage: number) {
    const last = laid.current
    if (last?.page === page && last.stage === stage && last.height === height) return last
    const next = layOut(page, stage, height, data, reach), { x, y, width: w, height: h } = next.art
    Object.assign(rig.current!.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, transform: next.stacked ? '' : 'scaleX(-1)' })
    corner.current!.closest('.st')!.toggleAttribute('data-below', !next.replay)
    if (next.replay) Object.assign(corner.current!.style, { left: `${next.replay.x}px`, top: `${next.replay.y}px` })
    return laid.current = { ...next, page, stage, height }
  }
  function paint(sheet: Sheet) {
    const t = time.current, { ctx, width, height } = sheet
    // The first time, a browser can take a tenth of a second to get ready for a new way of drawing. So each pause after
    // the line draws what comes next and wipes it off again, in halves because what a full clear covers isn't even drawn.
    const pause = pauseAt(t)
    if (pause && t > T.peak) {
      plot(sheet, pause[1] + 2.2)
      ctx.clearRect(0, 0, width / 2, height)
      ctx.clearRect(width / 2 - 1, 0, width, height)
    }
    pose(t, momentAt(t))
    plot(sheet, t)
  }
  function plot(sheet: Sheet, t: number) {
    const { ctx, width, stage, height, token, fan } = sheet
    const now = momentAt(t)
    const { from, place, stacked, weight, lines } = lay(width, height, stage)
    const fg = token('--fg'), pink = token('--pink-line')
    ctx.lineJoin = ctx.lineCap = 'round'

    // Many ears at the end.
    const fade = Math.min(90, 0.14 * (place.x1 - place.x0)), rest = Math.max(0, t - T.end)
    if (t !== time.current || !fan.paint(sheet, place, data, lines, now.fan, fade)) {
      paintEars(ctx, place, data, now.fan, now.fan, rest, earColors(ctx, place, token, width), lines)
    }

    // What the artificial ear measured stays behind as a faint outline.
    if (now.left && now.fan < 1) {
      ctx.globalAlpha = 0.34 * now.left * (1 - now.fan)
      ctx.strokeStyle = fg
      ctx.lineWidth = 1.5
      ctx.setLineDash([2, 6])
      ctx.beginPath()
      trace(ctx, place, data, artificialEar, splits)
      ctx.stroke()
      ctx.setLineDash([])
    }

    // What this ear hears. At the end nobody knows yet, so it dissolves into the others.
    ctx.globalAlpha = 1
    ctx.strokeStyle = lineInk(ctx, place, fg, now.fan)
    ctx.lineWidth = weight
    strokeFrom(ctx, from, place, data, now.hearing, stacked, now.line)

    // The peak, and where it was.
    function ring(i: number, hearing: Hearing, alpha: number, radius: number) {
      if (alpha <= 0) return
      const x = xOf(place, i), y = place.y - place.perDb * heardAt(data, i, hearing)
      // Fades out in small steps. There is no pause in which the browser could get ready for a gradient here.
      ctx.fillStyle = pink
      for (let top = Math.round(y); top < height; top += 2) {
        ctx.globalAlpha = 0.7 * alpha * (1 - (top - y) / (height - y))
        ctx.fillRect(x - 0.75, top, 1.5, 2)
      }
      ctx.globalAlpha = alpha
      ctx.beginPath()
      ctx.arc(x, y, radius, 0, 7)
      ctx.fillStyle = token('--bg')
      ctx.fill()
      ctx.strokeStyle = pink
      ctx.lineWidth = 0.75 * weight
      ctx.stroke()
    }
    const size = 2 * weight
    ring(peak, artificialEar, 0.4 * now.left * (1 - now.fan), size * 0.8)
    if (now.peak && now.fan < .5) {
      ring(movedTo(peak, now.hearing), now.hearing, now.peak * (1 - 2 * now.fan), size * (1.7 - 0.7 * now.peak))
    }
    ctx.globalAlpha = 1

    // Everything runs out before the edge of the page.
    ctx.globalCompositeOperation = 'destination-out'
    ctx.fillStyle = kept(place, 'end', '', () => {
      const out = ctx.createLinearGradient(place.x1 - fade, 0, place.x1, 0)
      out.addColorStop(0, '#0000')
      out.addColorStop(1, '#000')
      return out
    })
    ctx.fillRect(place.x1 - fade, 0, fade, height)
    ctx.globalCompositeOperation = 'source-over'
  }
  const [canvas, draw, moving] = useSheet(paint)

  function finish() {
    time.current = T.end
    setRun({ from: T.end })
    setLine(2)
    setResting(true)
    draw(null)
  }
  const began = useRef(!!run.from)
  useFrames(canvas, seconds => {
    if (!began.current) {
      began.current = true
      if (!storyDue()) { finish(); return Infinity } // Another tab has told it by now.
    }
    const t = time.current = run.from + seconds, rest = t >= T.end
    if (!resting) storySeen() // it runs only in view
    // The fan's own layer also takes a moment to get ready. It opens in the pause after the line, still empty.
    draw(t < T.peak + 0.45 ? null : t - T.end)
    if (rest && resting) return drift
    setLine(t < T.second ? 0 : t < T.fan ? 1 : 2)
    setResting(rest)
    const pause = pauseAt(t)
    return rest ? drift : pause ? (pause[1] - t) * 1000 : 0
  }, calm ? null : run, moving && resting)
  // Someone who asks for less motion on the way gets the end.
  useLayoutEffect(() => {
    if (!calm) return
    storySeen()
    finish()
  }, [calm])
  useEffect(() => { if (resting) over() }, [resting])

  const paths = useMemo(() => earPaths(rubber), [])
  const replay = () => { setLine(0); setResting(false); setRun({ from: 0 }) }
  return <>
    <h1>Tune your headphones by ear</h1>
    <p className="sr-only">Headphones are measured on an artificial ear. Your own ears move the peaks and dips in the treble, so you hear them in other places.</p>
    {title && <p className="sr-only">{title}</p>}
    <div className="st-lead" aria-hidden>
      {lines.map((text, i) => <p key={text} data-on={i === line && !(title && resting) || undefined}>{text}</p>)}
      {title && <p className="st-title" title={title} style={{ '--letters': title.length } as CSSProperties} data-on={resting || undefined}>{title}</p>}
    </div>
    <div className="st-stage">
      <svg ref={rig} className="sa-rig" viewBox={`${art.left} ${art.top} ${art.width} ${art.height}`} fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <g transform="translate(22 40.7) scale(.78)">
          <g ref={plate}>
            <rect x="-14" y="-10" width="282" height="324" rx="24" fill="var(--plate)" stroke="#66727a" strokeWidth="3.6" />
            <g fill="var(--bg)" stroke="#66727a" strokeWidth="2.8">{[[14, 18], [240, 18], [14, 286], [240, 286]].map(([x, y]) => <circle key={`${x}${y}`} cx={x} cy={y} r="8" />)}</g>
          </g>
          <g stroke="var(--ink)" strokeWidth="5.2">
            <path ref={outline} d={paths.outline} />
            <path ref={folds} d={paths.folds} />
            <ellipse cx="100" cy="185" rx="8.5" ry="12.5" fill="#0b0d11" stroke="none" />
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
      <div ref={corner} className="st-corner">{resting && !calm && <button type="button" className="st-replay" onClick={replay}><Icon name="rewind" size={16} />Replay</button>}</div>
      {row && !calm && createPortal(<button type="button" title="Replay" style={{ visibility: resting ? undefined : 'hidden' }} onClick={replay}><Icon name="rewind" size={16} /><span>Replay</span></button>, row)}
    </div>
  </>
}
