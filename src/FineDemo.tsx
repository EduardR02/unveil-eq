import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { base, bell, change, hand, kept, level, marks, names, scripts, type Part as Chapters, type Spot } from './fineDemoScript'
import { demoSeen, fineDue } from './demoOnce'
import { fade, film, Hand, Label, pressEnds, shift, type Track } from './demoFilm'
import { spectrumPen } from './MusicSpectrum'
import { Icon } from './ui'
import './sweepDemo.css'
import './fineDemo.css'

const top = 8 // dB at the upper edge
const share = (db: number) => 0.5 - db / top / 2
const line = (points: number[], gain: (x: number) => number) => points.map(x => `${1000 * x},${(100 * share(gain(x))).toFixed(2)}`).join(' ')
// The marks are all in the right half, so only that is drawn again when they change.
const right = Array.from({ length: 177 }, (_, i) => 0.56 + i / 400), shapes = marks.map(mark => right.map(x => mark.db * bell(x, mark.x)))
const bumps = (shares: number[]) => '0,50 ' + right.map((x, n) =>
  `${1000 * x},${(100 * share(shapes.reduce((sum, shape, i) => sum + shares[i] * shape[n], 0))).toFixed(2)}`).join(' ')
const all = Array.from({ length: 401 }, (_, i) => i / 400)
const full = (x: number) => base(x) + marks.reduce((sum, { x: at, db, own }) => sum + (own ? kept : 1) * db * bell(x, at), 0)
const whole = line(all, full)

type Moment = ReturnType<typeof scripts.all.moment>
type Places = { hand: (t: number) => Spot }
// Drawn from the start, too faint to see, so the browser is ready for it.
const faint = (opacity: number) => Math.max(.004, opacity)
const tracks = {
  stage: { values: now => [faint(now.shown)], tolerance: .004, style: fade },
  music: { values: now => [faint(now.music)], tolerance: .004, style: fade },
  whole: { values: now => [faint((1 - now.review) * (1 - .88 * now.solo))], tolerance: .004, style: fade },
  // Two windows over the curve, one for each end of the range, move while the curve itself stays where it is.
  part: { values: now => [faint(now.solo)], tolerance: .004, style: fade },
  upper: { values: now => [now.hi - 1], tolerance: .0002, style: shift },
  lower: { values: now => [1 - now.hi + now.lo], tolerance: .0002, style: shift },
  trace: { values: now => [-now.lo], tolerance: .0002, style: shift },
  window: { values: now => [faint(now.window)], tolerance: .004, style: fade },
  tint: { values: now => [now.lo, now.hi - now.lo], tolerance: .0002, style: ([x, size]) => ({ transform: `translateX(${100 * x}%) scaleX(${size})` }) },
  start: { values: now => [now.lo], tolerance: .0002, style: shift },
  end: { values: now => [now.hi], tolerance: .0002, style: shift },
  grip: { values: now => [(now.lo + now.hi) / 2], tolerance: .0002, style: shift },
  was: { values: now => [faint(.8 * Math.min(1, 4 * now.adjusted))], tolerance: .004, style: fade },
  review: { values: now => [faint(now.review)], tolerance: .004, style: fade },
  correction: { values: now => [faint(now.correction)], tolerance: .004, style: fade },
  before: { values: now => [faint(.8 * now.before)], tolerance: .004, style: fade },
  names: { values: now => [faint(now.names)], tolerance: .004, style: fade },
  second: { values: now => [faint(now.correction)], tolerance: .004, style: fade },
  pointer: { values: (now, places) => places.hand(now.t), tolerance: .0005, style: shift },
} satisfies Record<string, Track<Moment, Places>>
type Part = keyof typeof tracks

/** What only changes now and then, and what has to be drawn. */
const scene = (now: Moment) => [now.on, now.line, now.held, now.buttons, now.adjust, now.open, now.picked, now.hand].join()
const pose = (now: Moment) => now.music ? now.t : [now.heard, now.ears, now.dots, now.strengths].join()
const films = new Map<Chapters, ReturnType<typeof film<Moment, Places, Part>>>()
function filmOf(chapters: Chapters) {
  let run = films.get(chapters)
  if (!run) films.set(chapters, run = film<Moment, Places, Part>(scripts[chapters], tracks, scene, pose))
  return run
}

/** A silent recording over the real graph, which it hides once it runs. A press on it only ends it. */
export function FineDemo({ part: chapters, begin, done }: { part: Chapters; begin: () => boolean; done: () => void }) {
  const parts = useRef<Partial<Record<Part, HTMLElement | null>>>({})
  const bar = useRef<HTMLElement>(null), said = useRef<HTMLDivElement>(null), buttons = useRef<HTMLDivElement>(null), press = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null), dots = useRef<HTMLDivElement>(null), ears = useRef<HTMLDivElement>(null)
  const heard = useRef<SVGPolylineElement>(null), correction = useRef<SVGPolylineElement>(null), eq = useRef<SVGPolylineElement>(null)
  const finish = useEffectEvent(done), start = useEffectEvent(begin)

  useLayoutEffect(() => {
    const stage = parts.current.stage!, { width, height } = canvas.current!
    const ctx = canvas.current!.getContext('2d'), paint = ctx && spectrumPen(ctx)
    const levels = new Float32Array(161), drawn = new Map<SVGPolylineElement, string>()
    let played = false, adjusted = 0
    const [range, review] = buttons.current!.children as unknown as HTMLElement[], adjust = press.current!.firstElementChild as HTMLElement
    function curve(line: SVGPolylineElement, shares: number[]) {
      const key = shares.join()
      if (drawn.get(line) !== key) line.setAttribute('points', bumps(shares))
      drawn.set(line, key)
    }
    return filmOf(chapters)({
      stage, parts: parts.current, bar: bar.current!, said: said.current!, watch: [range, review, adjust], share: .95, settle: true,
      begin() { if (!start()) queueMicrotask(finish) },
      finish: () => finish(),
      measure() {
        const { left, top, width, height } = stage.getBoundingClientRect()
        const place = (button: HTMLElement): Spot => {
          const at = button.getBoundingClientRect()
          return [(at.left + at.width * .7 - left) / width, (at.top + at.height * .65 - top) / height]
        }
        return { hand: hand({ range: place(range), review: place(review), adjust: place(adjust), handle: -14 / height }, chapters === 'range') }
      },
      change(now) {
        const pointer = parts.current.pointer!
        stage.toggleAttribute('data-on', now.on)
        pointer.style.opacity = now.hand ? '1' : '0'
        pointer.toggleAttribute('data-held', now.held)
        buttons.current!.toggleAttribute('data-on', now.buttons)
        range.toggleAttribute('data-held', now.open === 'range')
        review.toggleAttribute('data-held', now.open === 'review')
        press.current!.toggleAttribute('data-on', now.adjust)
        adjust.toggleAttribute('data-held', now.adjust && now.held)
        for (const [i, dot] of [...dots.current!.children].entries()) dot.toggleAttribute('data-picked', now.picked[i])
      },
      draw(now) {
        for (const [i, { db }] of marks.entries()) {
          const dot = dots.current!.children[i] as HTMLElement, ear = ears.current!.children[i] as HTMLElement, left = now.heard[i] * (1 - now.strengths[i])
          dot.style.transform = `translateY(${100 * share(db * now.strengths[i])}%) scale(${now.dots[i]})`
          ear.style.opacity = String(faint(now.ears[i] * (.3 + .7 * left)))
          ear.style.transform = `translateY(${100 * share(-db)}%) scale(${.6 + .4 * now.ears[i]})`
        }
        curve(heard.current!, now.heard.map((size, i) => -size * (1 - now.strengths[i])))
        curve(correction.current!, now.strengths)
        if (now.adjusted !== adjusted) eq.current!.setAttribute('points', line(all, x => full(x) + now.adjusted * change(x)))
        adjusted = now.adjusted
        // The first picture has it too, unseen, so the browser is ready for it.
        if (!ctx || !paint || !now.music && played) return
        played = true
        for (let i = 0; i < levels.length; i++) levels[i] = level(i / (levels.length - 1), now.t, now.odd * Math.max(0, 1 - now.adjusted))
        paint(levels)
        if (!now.solo) return
        ctx.save()
        ctx.globalCompositeOperation = 'destination-out'
        ctx.globalAlpha = now.solo
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, width * now.lo, height)
        ctx.fillRect(width * now.hi, 0, width, height)
        ctx.restore()
      },
    })
  }, [chapters])

  const part = (name: Part) => (node: HTMLElement | null) => { parts.current[name] = node }
  const svg = (children: React.ReactNode) => <svg viewBox="0 0 1000 100" preserveAspectRatio="none">{children}</svg>
  const stroke = { fill: 'none', stroke: 'currentColor', vectorEffect: 'non-scaling-stroke' } as const
  const button = (icon: 'peak' | 'wave' | 'next', text: string) => {
    const picture = <Icon name={icon} size={18} />, label = icon === 'next' ? <>{text}{picture}</> : <>{picture}{text}</>
    return <span>{label}<i>{label}</i></span>
  }
  const at = (x: number) => ({ left: `${100 * x}%` })
  return <div className="sd fd" ref={part('stage')} aria-hidden title="" {...pressEnds(done)} onPointerMove={event => event.stopPropagation()}>
    <div className="sd-frame" />
    <Label bar={bar} />
    <div className="fd-music" ref={part('music')}><canvas ref={canvas} width={960} height={240} /></div>
    <div className="fd-window" ref={part('window')}>
      <i className="fd-tint" ref={part('tint')} />
      <div ref={part('start')}><i className="fd-rim" /></div><div ref={part('end')}><i className="fd-rim" /></div><div ref={part('grip')}><i className="fd-grip" /></div>
    </div>
    <div className="fd-curve fd-before" ref={part('was')}>{svg(<polyline points={whole} {...stroke} />)}</div>
    <div className="fd-curve" ref={part('whole')}>{svg(<polyline ref={eq} points={whole} {...stroke} />)}</div>
    <div className="fd-curve fd-part" ref={part('part')}><div ref={part('upper')}><div ref={part('lower')}><div ref={part('trace')}>{svg(<polyline points={whole} {...stroke} />)}</div></div></div></div>
    <div className="fd-review" ref={part('review')}>
      <div className="fd-curve fd-before" ref={part('before')}>{svg(<polyline points={bumps(marks.map(() => 1))} {...stroke} />)}</div>
      <div className="fd-curve fd-heard">{svg(<polyline ref={heard} {...stroke} />)}</div>
      <div ref={ears}>{marks.map(({ x, db }) => <i key={x} className="fd-ear" data-dip={db > 0 || undefined} style={at(x)}><Icon name="ear" size={26} /></i>)}</div>
      <div className="fd-correction" ref={part('correction')}>
        <div className="fd-curve">{svg(<polyline ref={correction} {...stroke} />)}</div>
        <div ref={dots}>{marks.map(({ x }) => <i key={x} className="fd-dot" style={at(x)}><b /></i>)}</div>
      </div>
      <div ref={part('names')}><span>{names.heard}</span><span ref={part('second')}>{names.correction}</span></div>
    </div>
    <div className="sd-say"><div className="sd-lines" ref={said}>{scripts[chapters].lines.map(({ text }) => <p key={text}>{text}</p>)}</div></div>
    <div className="sd-buttons" ref={buttons}>{button('peak', 'Adjust a range')}{button('wave', 'Review sweep marks')}</div>
    <div className="sd-buttons" ref={press}>{button('next', 'Adjust 1,800–4,000 Hz')}</div>
    <Hand at={part('pointer')} />
  </div>
}

/**
 * Whether the demo plays, and which chapters. By itself it only comes on the way into Fine tune, each once per browser,
 * and starts when the whole graph is on the screen. `open` is the step being open, `free` nothing else going on in it,
 * and `marks` whether there are any to review.
 */
export function useFineDemo({ open, free, playing, marks }: { open: boolean; free: boolean; playing: boolean; marks: boolean }) {
  const [demo, setDemo] = useState<{ part: Chapters; asked?: true } | null>(null), [running, setRunning] = useState(false)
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
