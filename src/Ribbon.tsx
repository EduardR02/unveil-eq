import { memo, useId } from 'react'

// A folded ribbon, not a plot of gain or of measured response. Its geometry stays
// fixed so the listener can track the cursor without competing motion. x from 0 to
// 1000 is the axis; the folds beyond it only carry the drawing off the page.
const strands = Array.from({ length: 39 }, (_, i) => {
  const t = i / 38, s = Math.sin(t * Math.PI), twist = Math.sin(2 * Math.PI * t), u = t - 0.5
  return <path key={i} vectorEffect="non-scaling-stroke" strokeWidth={i % 19 ? 0.9 : 1.5}
    opacity={0.8 - 0.46 * s + 0.09 * twist}
    d={`M -640 ${100 + 70*u} C -540 ${100 + 70*u} -440 ${100 - 140*u} -330 ${100 - 140*u}
      C -230 ${100 - 140*u} ${-105 - 40*s} ${93 - 14*t} -20 ${114 - 38*t}
      C ${65 + 40*s} ${135 - 62*t} ${112 + 90*t} ${22 + 153*t - 32*s} ${195 + 80*t + 28*s} ${22 + 153*t - 32*s}
      C ${292 + 54*t} ${22 + 153*t - 32*s} ${302 + 48*t - 50*s} ${151 - 94*t - 23*s} ${395 + 46*t - 24*s} ${151 - 94*t - 23*s}
      C ${466 + 56*t} ${151 - 94*t - 23*s} ${489 + 52*t} ${79 + 83*t + 14*s} ${550 + 46*t} ${79 + 83*t + 14*s}
      C ${643 + 79*t} ${79 + 83*t + 14*s} ${664 - 28*t + 38*s} ${178 - 164*t + 26*twist} ${750 + 26*t + 80*s} ${178 - 164*t + 26*twist}
      C ${847 + 68*s} ${178 - 164*t + 26*twist} ${886 + 18*s} ${62 + 79*t} 1020 ${94 + 21*t}
      C ${1154 - 18*s} ${126 - 37*t} 1230 ${100 + 150*u} 1330 ${100 + 150*u} S 1530 ${100 - 80*u} 1640 ${100 - 80*u}`} />
})

export const Ribbon = memo(function Ribbon({ className = '' }: { className?: string }) {
  const id = useId()
  return <div className={`ribbon ${className}`} aria-hidden>
    <svg viewBox="0 0 1000 200" preserveAspectRatio="none">
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="-640" x2="1640">
          <stop offset=".1" stopColor="#5fc9c4" />
          <stop offset=".272" stopColor="#7beec6" />
          <stop offset=".34" stopColor="#acffdc" />
          <stop offset=".468" stopColor="#62e6dc" />
          <stop offset=".577" stopColor="#b6e2d9" />
          <stop offset=".655" stopColor="#ffb5c9" />
          <stop offset=".728" stopColor="#ff9fbc" />
          <stop offset=".9" stopColor="#c99bff" />
        </linearGradient>
      </defs>
      <g stroke={`url(#${id})`} fill="none">{strands}</g>
    </svg>
  </div>
})
