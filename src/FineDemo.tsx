import { type CSSProperties, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { base, bell, drag, isPicked, level, marks, scripts, type Part as Half } from './fineDemoScript'
import { demoSeen, fineDue } from './demoOnce'
import { fade, film, Hand, Label, pressEnds, shift, type Track } from './demoFilm'
import { spectrumPen } from './MusicSpectrum'
import { Icon } from './ui'
import './sweepDemo.css'
import './fineDemo.css'

const top = 8 // dB at the upper edge
const share = (db: number) => 0.5 - db / top / 2
const points = Array.from({ length: 401 }, (_, i) => i / 400)
const line = (gain: (x: number) => number) => points.map(x => `${1000 * x},${(100 * share(gain(x))).toFixed(2)}`).join(' ')
const shapes = marks.map(mark => points.map(x => mark.db * bell(x, mark.x)))
const corrected = (strengths: number[]) => points.map((x, n) =>
  `${1000 * x},${(100 * share(shapes.reduce((sum, shape, i) => sum + strengths[i] * shape[n], 0))).toFixed(2)}`).join(' ')
const full = corrected(marks.map(() => 1))
const whole = line(x => base(x) + marks.reduce((sum, mark) => sum + mark.db * bell(x, mark.x), 0))

type Moment = ReturnType<typeof scripts.all.moment>
type Places = Record<'rest' | 'button', [x: number, y: number]> // As shares of the stage.
const opened = ({ edge }: Moment) => (edge - drag.lo) / (drag.hi - drag.lo)
// Drawn from the start, too faint to see, so the browser is ready for it.
const faint = (opacity: number) => Math.max(.004, opacity)
const tracks = {
  stage: { values: now => [faint(now.shown)], tolerance: .004, style: fade },
  music: { values: now => [faint(now.music)], tolerance: .004, style: fade },
  whole: { values: now => [(1 - now.review) * (1 - .88 * now.solo)], tolerance: .004, style: fade },
  range: { values: now => [faint(now.solo)], tolerance: .004, style: fade },
  // A window over the curve opens to the right while the curve itself stays where it is.
  reveal: { values: now => [now.edge - 1], tolerance: .0002, style: shift },
  trace: { values: now => [1 - now.edge], tolerance: .0002, style: shift },
  window: { values: now => [faint(now.window)], tolerance: .004, style: fade },
  tint: { values: now => [opened(now)], tolerance: .0005, style: ([size]) => ({ transform: `scaleX(${size})` }) },
  edge: { values: now => [opened(now)], tolerance: .0005, style: shift },
  grip: { values: now => [opened(now) / 2], tolerance: .0005, style: shift },
  review: { values: now => [faint(now.review)], tolerance: .004, style: fade },
  before: { values: now => [faint(.8 * now.before)], tolerance: .004, style: fade },
  pointer: { values: ({ hand, edge }, places) => {
    const range = [edge - .017, .6], from = hand?.from === 'range' ? range : places.rest, to = hand?.to === 'range' ? range : places.button
    return [0, 1].map(i => from[i] + (to[i] - from[i]) * (hand?.go ?? 1))
  }, tolerance: .0005, style: shift },
} satisfies Record<string, Track<Moment, Places>>
type Part = keyof typeof tracks

/** What only changes now and then, and what has to be drawn. */
const scene = (now: Moment) => [now.on, now.line, now.held, now.button, now.picked, !!now.hand].join()
const pose = (now: Moment) => now.music > 0 ? now.t : [...now.dots, ...now.strengths].join()
const films = new Map<Half, ReturnType<typeof film<Moment, Places, Part>>>()
function filmOf(half: Half) {
  let run = films.get(half)
  if (!run) films.set(half, run = film<Moment, Places, Part>(scripts[half], tracks, scene, pose))
  return run
}

/** A silent recording over the real graph, which it hides once it runs. A press on it only ends it. */
export function FineDemo({ part: half, begin, done }: { part: Half; begin: () => boolean; done: () => void }) {
  const parts = useRef<Partial<Record<Part, HTMLElement | null>>>({})
  const bar = useRef<HTMLElement>(null), said = useRef<HTMLDivElement>(null), button = useRef<HTMLSpanElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null), curve = useRef<SVGPolylineElement>(null), dots = useRef<HTMLDivElement>(null)
  const finish = useEffectEvent(done), start = useEffectEvent(begin)

  useLayoutEffect(() => {
    const stage = parts.current.stage!, { width, height } = canvas.current!
    const ctx = canvas.current!.getContext('2d'), paint = ctx && spectrumPen(ctx)
    const levels = new Float32Array(161)
    let strengths = ''
    return filmOf(half)({
      stage, parts: parts.current, bar: bar.current!, said: said.current!, watch: [button.current], share: .95,
      begin() {
        if (!start()) queueMicrotask(finish)
      },
      finish: () => finish(),
      measure() {
        const { left, top, width, height } = stage.getBoundingClientRect(), target = button.current!.getBoundingClientRect()
        return { rest: [.9, .88], button: [(target.left + target.width * .8 - left) / width, (target.top + target.height * .7 - top) / height] }
      },
      change(now) {
        stage.toggleAttribute('data-on', now.on)
        const pointer = parts.current.pointer!
        pointer.style.opacity = now.hand ? '1' : '0'
        pointer.toggleAttribute('data-held', now.held)
        button.current!.toggleAttribute('data-on', now.button)
        button.current!.toggleAttribute('data-held', now.button && now.held)
        for (const [i, dot] of [...dots.current!.children].entries()) dot.toggleAttribute('data-picked', isPicked(i, now.picked))
      },
      draw(now) {
        for (const [i, dot] of [...dots.current!.children].entries())
          (dot as HTMLElement).style.transform = `translateY(${100 * share(marks[i].db * now.strengths[i])}%) scale(${now.dots[i]})`
        const next = now.strengths.join()
        if (next !== strengths) curve.current!.setAttribute('points', corrected(now.strengths))
        strengths = next
        if (!ctx || !paint || !now.music) return
        for (let i = 0; i < levels.length; i++) levels[i] = level(i / (levels.length - 1), now.t)
        paint(levels)
        if (!now.solo) return
        ctx.save()
        ctx.globalCompositeOperation = 'destination-out'
        ctx.globalAlpha = now.solo
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, width * drag.lo, height)
        ctx.fillRect(width * now.edge, 0, width, height)
        ctx.restore()
      },
    })
  }, [half])

  const part = (name: Part) => (node: HTMLElement | null) => { parts.current[name] = node }
  const sheet = { viewBox: '0 0 1000 100', preserveAspectRatio: 'none' }, stroke = { fill: 'none', stroke: 'currentColor', vectorEffect: 'non-scaling-stroke' } as const
  return <div className="sd fd" ref={part('stage')} aria-hidden title="" {...pressEnds(done)} onPointerMove={event => event.stopPropagation()}
    style={{ '--lo': `${100 * drag.lo}%`, '--hi': `${100 * drag.hi}%` } as CSSProperties}>
    <div className="sd-frame" />
    <Label bar={bar} />
    <div className="fd-music" ref={part('music')}><canvas ref={canvas} width={960} height={240} /></div>
    <div className="fd-window" ref={part('window')}>
      <i className="fd-tint" ref={part('tint')} /><i className="fd-rim" />
      <div ref={part('edge')}><i className="fd-rim" /></div><div ref={part('grip')}><i className="fd-grip" /></div>
    </div>
    <div className="fd-curve" ref={part('whole')}><svg {...sheet}><polyline points={whole} {...stroke} /></svg></div>
    <div className="fd-curve fd-range" ref={part('range')}><div ref={part('reveal')}><div ref={part('trace')}><svg {...sheet}><polyline points={whole} {...stroke} /></svg></div></div></div>
    <div className="fd-curve fd-before" ref={part('before')}><svg {...sheet}><polyline points={full} {...stroke} /></svg></div>
    <div className="fd-curve fd-review" ref={part('review')}>
      <svg {...sheet}><polyline ref={curve} {...stroke} /></svg>
      <div ref={dots}>{marks.map(({ x }) => <i key={x} style={{ left: `${100 * x}%` }}><b /></i>)}</div>
    </div>
    <div className="sd-say"><div className="sd-lines" ref={said}>{scripts[half].lines.map(({ text }) => <p key={text}>{text}</p>)}</div></div>
    <div className="sd-buttons"><span ref={button}><Icon name="wave" size={18} />Review sweep marks<i><Icon name="wave" size={18} />Review sweep marks</i></span></div>
    <Hand at={part('pointer')} />
  </div>
}

/**
 * Whether the demo plays, and which half. By itself it only comes on the way into Fine tune, each half once per browser,
 * and starts when the whole graph is on the screen. `open` is the step being open, `free` nothing else going on in it,
 * and `marks` whether there are any to review.
 */
export function useFineDemo({ open, free, playing, marks }: { open: boolean; free: boolean; playing: boolean; marks: boolean }) {
  const [demo, setDemo] = useState<{ part: Half; asked?: true } | null>(null), [running, setRunning] = useState(false)
  const arrive = useEffectEvent(() => {
    const part = fineDue(marks)
    setDemo(free && part ? { part } : null)
  })
  useLayoutEffect(() => {
    if (!open) return
    arrive()
    return () => setDemo(null)
  }, [open])
  const end = useCallback(() => setDemo(null), [])
  useLayoutEffect(() => { if (!demo) setRunning(false) }, [demo])
  // Music from the step before may go on, but pressing play is a start of something else.
  useEffect(() => { if (playing) end() }, [playing, end])
  return {
    part: demo?.part, running, end,
    replay: () => setDemo({ part: marks ? 'all' : 'range', asked: true }),
    /** It counts as seen once it starts. Another tab may have shown it by now. */
    begin() {
      if (!demo || !demo.asked && fineDue(marks) !== demo.part) return false
      if (demo.part !== 'marks') demoSeen('range')
      if (demo.part !== 'range') demoSeen('marks')
      setRunning(true)
      return true
    },
  }
}
