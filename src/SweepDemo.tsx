import { type CSSProperties, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
import { length, lines, loudness, moment, spot, type Control } from './demoScript'
import { Icon } from './ui'
import './sweepDemo.css'

const points = Array.from({ length: 401 }, (_, i) => i / 400)
const floor = 86 // Where silence would be, in percent of the chart's height.
const height = (level: number) => floor - level * 88
const percent = (x: number) => `${100 * x}%`
/** Each sentence stays this long when nothing moves. */
const still = 2.6

/**
 * A silent recording of marking one spot, drawn over the real wave. It takes no presses, so whatever is under it stays
 * real. Screen readers get the sentences as text from Sweep.
 */
export function SweepDemo({ done }: { done: () => void }) {
  const box = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null), dot = useRef<HTMLElement>(null)
  const said = useRef<HTMLDivElement>(null), band = useRef<HTMLDivElement>(null)
  const trace = useRef<SVGSVGElement>(null), stroke = useRef<SVGPolylineElement>(null), fill = useRef<SVGPolygonElement>(null)
  const pointer = useRef<HTMLDivElement>(null), bar = useRef<HTMLElement>(null)
  const buttons = useRef<Partial<Record<Control, HTMLElement | null>>>({})
  const drawn = useRef({ jump: -1, line: -1, from: [0, 0] as [number, number], at: [0, 0] as [number, number], to: '' })

  const paint = useEffectEvent((t: number, progress: number) => {
    const now = moment(t), { jump, x } = now, last = drawn.current, node = box.current!
    node.style.opacity = String(now.shown)
    node.dataset.controls = now.controls
    node.toggleAttribute('data-looping', now.looping)
    node.toggleAttribute('data-even', now.even > 0.5)
    if (jump !== last.jump) {
      last.jump = jump
      const curve = points.map(x => `${1000 * x},${height(loudness(x, jump)).toFixed(2)}`).join(' ')
      stroke.current!.setAttribute('points', curve)
      fill.current!.setAttribute('points', `0,100 ${curve} 1000,100`)
    }
    const level = loudness(x, jump), louder = (level - 0.2) / 0.5
    trace.current!.style.clipPath = `inset(-10% ${percent(1 - (now.looping ? spot.hi + 0.02 : x))} 0 0)`
    head.current!.style.left = percent(x)
    dot.current!.style.setProperty('--louder', String(Math.max(0, louder)))
    // The line only reaches down from its dot, so it never crosses the words above.
    head.current!.style.top = percent(height(level) / 100)
    band.current!.style.opacity = now.marked ? '1' : '0'
    band.current!.style.right = percent(1 - Math.max(now.marked, spot.lo))
    for (const [name, button] of Object.entries(buttons.current)) button?.toggleAttribute('data-held', name === now.held || name === 'louder' && now.answered)
    // The pointer sets off from wherever it was.
    const { left, top } = node.getBoundingClientRect(), target = buttons.current[now.aim.to]!.getBoundingClientRect()
    const to = [target.left + target.width * 0.82 - left, target.top + target.height * 0.7 - top]
    if (last.to !== now.aim.to) {
      last.from = last.to ? last.at : [node.clientWidth * 0.85, node.clientHeight * 0.55]
      last.to = now.aim.to
    }
    last.at = [0, 1].map(i => last.from[i] + (to[i] - last.from[i]) * now.aim.go) as [number, number]
    pointer.current!.style.transform = `translate(${last.at[0]}px, ${last.at[1]}px)`
    pointer.current!.toggleAttribute('data-held', !!now.held)
    pointer.current!.style.opacity = now.line < 2 ? '0' : '1'
    bar.current!.style.transform = `scaleX(${progress})`
    if (now.line !== last.line) {
      last.line = now.line
      for (const [i, line] of [...said.current!.children].entries()) line.toggleAttribute('data-on', i === now.line)
    }
  })
  const finish = useEffectEvent(done)

  useLayoutEffect(() => { drawn.current = { jump: -1, line: -1, from: [0, 0], at: [0, 0], to: '' }; paint(0, 0) }, [])
  useEffect(() => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    let frame = 0, last = 0, seconds = 0
    function tick(now: number) {
      // A hidden page gets no frames, so the demo waits there.
      if (last) seconds += Math.min(now - last, 100) / 1000
      last = now
      const total = calm ? still * lines.length : length
      if (seconds >= total) return finish()
      paint(calm ? lines[Math.floor(seconds / still)].still : seconds, seconds / total)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [])

  const button = (name: Control | '', text: string, icon?: Parameters<typeof Icon>[0]['name']) =>
    <span ref={node => { if (name) buttons.current[name] = node }}>{icon && <Icon name={icon} size={16} />}{text}</span>
  return <div className="sd" ref={box} aria-hidden style={{ '--lo': percent(spot.lo), '--hi': percent(spot.hi) } as CSSProperties}>
    <div className="sd-frame" />
    <div className="sd-label"><i ref={bar} /><span><Icon name="muted" size={16} />Recorded demo · No sound</span></div>
    <div className="sd-band" ref={band} />
    <svg className="sd-trace" ref={trace} viewBox="0 0 1000 100" preserveAspectRatio="none">
      <defs><linearGradient id="sd-tone" gradientUnits="userSpaceOnUse" x1="0" x2="1000" y1="0" y2="0">
        {[[0, 'side'], [spot.lo - 0.014, 'side'], [spot.lo + 0.014, 'spot'], [spot.hi - 0.014, 'spot'], [spot.hi + 0.014, 'side'], [1, 'side']]
          .map(([at, kind]) => <stop key={at} offset={at} className={`sd-${kind}`} />)}
      </linearGradient></defs>
      <polygon ref={fill} fill="url(#sd-tone)" />
      <polyline ref={stroke} fill="none" stroke="url(#sd-tone)" vectorEffect="non-scaling-stroke" />
    </svg>
    <div className="sd-volume">Volume</div>
    <div className="sd-head" ref={head}><b ref={dot} /></div>
    <div className="sd-say">
      <div className="sd-lines" ref={said}>{lines.map(({ text }) => <p key={text}>{text}</p>)}</div>
      <div className="sd-buttons">
        <div data-for="mark">{button('mark', 'Mark spot', 'flag')}</div>
        <div data-for="answer"><h3>You heard</h3>{button('louder', 'Louder', 'peak')}{button('', 'Quieter', 'dip')}</div>
        <div data-for="strength">{button('', 'Weaker')}{button('stronger', 'Stronger')}</div>
      </div>
    </div>
    <div className="sd-pointer" ref={pointer}><svg width="26" height="26" viewBox="0 0 24 24"><path d="M5 2.5v17l4.6-4.2 2.9 6.4 2.9-1.3-2.9-6.3 6.3-.5Z" /></svg></div>
  </div>
}
