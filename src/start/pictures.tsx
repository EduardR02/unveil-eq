import type { ReactNode } from 'react'
import { headphoneFamily } from '../headphoneFamily'
import { hifiMan } from '../HiFiMan'
import { hd600 } from '../HD600'
import { dt770 } from '../DT770'
import { airPodsMax } from '../AirPodsMax'
import { hd800 } from '../HD800'

const buds = <>
  <defs>
    <g id="buds-one">
      <path d="M126 92c8-30 34-47 53-37 18 9 20 40 4 66-13 21-33 31-47 24Z" fill="currentColor" fillOpacity=".18" stroke="currentColor" />
      <path d="M166 63c12 6 13 28 2 46-8 13-18 21-27 23" stroke="currentColor" strokeWidth="1.5" />
      <path d="M124 90c12-8 27 0 30 15 3 17-6 34-20 37Z" fill="#303638" />
      <path d="M62 128c0-37 25-61 57-61 28 0 43 21 43 48 0 32-22 55-48 63-8 3-11 8-11 17v62c0 11-8 19-20 19s-21-8-21-19Z" fill="#414a4c" />
      <path d="M74 131c0-30 18-50 43-52" stroke="#738180" />
      <path d="M92 196v52" stroke="#738180" strokeWidth="1.5" />
      <path d="M63 253q19 8 39 0" stroke="#738180" />
      <rect x="66" y="196" width="9" height="34" rx="4.5" fill="#1b2024" stroke="#738180" strokeWidth="1.5" />
      <path d="M96 100c10-6 22-5 29 2l-6 10c-6-5-12-5-19-1Z" fill="#1b2024" strokeWidth="1.5" />
      <circle cx="120" cy="140" r="5" fill="#1b2024" strokeWidth="1.5" />
    </g>
  </defs>
  <use href="#buds-one" color="var(--mint-line)" transform="translate(-34 34) rotate(-7 110 140) scale(1.16)" />
  <use href="#buds-one" color="var(--pink-line)" transform="translate(434 34) scale(-1 1) rotate(-7 110 140) scale(1.16)" />
</>

const closed = <>
  <defs>
    <g id="closed-ear">
      <path d="M50 138c-8 20-9 40-5 60l17-4c-3-17-2-33 4-50Z" fill="#596566" />
      <path d="M52 158q-4 15-1 30" stroke="#849291" strokeWidth="1.5" />
      <g transform="rotate(-10 84 262)">
        <path d="M84 188h18c29 0 41 31 41 74s-12 74-41 74H84Z" fill="currentColor" fillOpacity=".17" stroke="currentColor" />
        <path d="M114 194c17 8 23 35 23 68s-6 60-23 68" stroke="currentColor" strokeWidth="1.5" />
        <path d="M70 184h20c25 0 35 33 35 78s-10 78-35 78H70Z" fill="#303638" />
        <path d="M70 184c-30 0-46 34-46 78s16 78 46 78c27 0 40-34 40-78s-13-78-40-78Z" fill="#414a4c" />
        <path d="M66 198c-20 2-31 29-31 62" stroke="#738180" />
        <path d="M64 316c-10-3-18-12-23-24" stroke="#596566" />
        <rect x="58" y="246" width="20" height="5" rx="2.5" fill="#1b2024" stroke="#738180" strokeWidth="1.4" />
        <circle cx="68" cy="323" r="2" fill="#1b2024" stroke="#738180" strokeWidth="1.4" />
      </g>
    </g>
  </defs>
  <path d="M45 146C46 62 108 12 200 12s154 50 155 134l-19 3C332 80 282 38 200 38S68 80 64 149Z" fill="#373f41" />
  <path d="M92 66C117 41 154 28 200 28s83 13 108 38" stroke="#738180" strokeWidth="1.5" />
  <path d="M44 128l21 3m270 0 21-3" stroke="#738180" />
  <use href="#closed-ear" color="var(--mint-line)" />
  <use href="#closed-ear" color="var(--pink-line)" transform="translate(400 0) scale(-1 1)" />
</>

const drawings: Record<string, ReactNode> = { hifiMan, hd600, dt770, airPodsMax, hd800, buds, closed }

/** The nearest drawing for a model. `inEar` comes with its measurement. */
export function pictureOf(name: string, inEar = /airpods(?! max)|buds|\bin-ear/i.test(name)) {
  const family = headphoneFamily(name)
  return family !== 'hifiMan' ? family : inEar ? 'buds' : /^hifiman/i.test(name) ? 'hifiMan' : 'closed'
}

export function Picture({ of, className }: { of: string; className?: string }) {
  return <svg className={className} viewBox="0 0 400 352" fill="none" stroke="#a9b5b4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{drawings[of]}</svg>
}
