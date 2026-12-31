import type { ReactNode } from 'react'
import { headphoneFamily } from '../headphoneFamily'
import { hifiMan } from '../HiFiMan'
import { hd600 } from '../HD600'
import { dt770 } from '../DT770'
import { airPodsMax } from '../AirPodsMax'
import { hd800 } from '../HD800'
import { wh1000xm } from '../WH1000XM'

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

const drawings: Record<string, ReactNode> = { hifiMan, hd600, dt770, airPodsMax, hd800, wh1000xm, buds }

/** The nearest drawing for a model. `inEar` comes with its measurement. */
export function pictureOf(name: string, inEar = /airpods(?! max)|buds|\bin-ear/i.test(name)) {
  const family = headphoneFamily(name)
  return family === 'hifiMan' && inEar ? 'buds' : family
}

export function Picture({ of, className }: { of: string; className?: string }) {
  return <svg className={className} viewBox="0 0 400 352" fill="none" stroke="#a9b5b4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{drawings[of]}</svg>
}
