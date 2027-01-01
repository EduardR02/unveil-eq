import { type CSSProperties, useEffectEvent, useLayoutEffect, useRef } from 'react'
import { length, lines, loudness, moment, spot, type Control } from './demoScript'
import { Icon } from './ui'
import { fade, film, Hand, Label, pressEnds, shift, type Track } from './demoFilm'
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

type Moment = ReturnType<typeof moment>
type Places = Record<Control | 'rest', [x: number, y: number]> // As shares of the stage.
const louder = (now: Moment) => Math.min(1, Math.max(0, (loudness(now.x, now.jump) - 0.2) / 0.5))
const dotSize = (now: Moment) => (13 + 15 * louder(now)) / 28
const marked = (now: Moment) => Math.max(0, now.marked - spot.lo) / (spot.hi - spot.lo)
const tracks = {
  stage: { values: now => [now.shown], tolerance: .004, style: fade },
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
} satisfies Record<string, Track<Moment, Places>>
type Part = keyof typeof tracks

/** What only changes now and then. */
const scene = (now: Moment) => [now.line, now.held, now.looping, now.even, now.answered, !!now.marked].join()
const run = film<Moment, Places, Part>({ length, lines, moment }, tracks, scene, now => now.jump)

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
    const stage = moving.current.stage!
    return run({
      stage, parts: moving.current, bar: bar.current!, said: said.current!, watch: Object.values(buttons.current), finish: () => finish(),
      measure() {
        const { left, top, width, height } = stage.getBoundingClientRect()
        const place = (name: Control): [number, number] => {
          const target = buttons.current[name]!.getBoundingClientRect()
          return [(target.left + target.width * .82 - left) / width, (target.top + target.height * .7 - top) / height]
        }
        return { rest: [.85, .55], mark: place('mark'), louder: place('louder'), stronger: place('stronger') }
      },
      change(now) {
        stage.dataset.controls = now.controls
        stage.toggleAttribute('data-looping', now.looping)
        stage.toggleAttribute('data-even', now.even)
        band.current!.style.opacity = now.marked ? '1' : '0'
        moving.current.pointer!.style.opacity = now.aim ? '1' : '0'
        moving.current.pointer!.toggleAttribute('data-held', !!now.held)
        for (const [name, button] of Object.entries(buttons.current)) button?.toggleAttribute('data-held', name === now.held || name === 'louder' && now.answered)
      },
      draw(now) {
        const curve = `${start} ${jump.map(x => point(x, now.jump)).join(' ')} ${end}`
        stroke.current!.setAttribute('points', curve)
        fill.current!.setAttribute('points', `0,100 ${curve} 1000,100`)
      },
    })
  }, [])

  const part = (name: Part) => (node: HTMLElement | null) => { moving.current[name] = node }
  const button = (name: Control | '', text: string, icon?: Parameters<typeof Icon>[0]['name']) => {
    const label = <>{icon && <Icon name={icon} size={16} />}{text}</>
    return <span ref={node => { if (name) buttons.current[name] = node }}>{label}{name && <i>{label}</i>}</span>
  }
  return <div className="sd" ref={part('stage')} aria-hidden title="" {...pressEnds(done)} style={{ '--lo': percent(spot.lo), '--hi': percent(spot.hi) } as CSSProperties}>
    <div className="sd-frame" />
    <Label bar={bar} />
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
    <Hand at={part('pointer')} />
  </div>
}
