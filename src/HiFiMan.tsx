export const hifiMan = <>
  <defs>
    <path id="hifiman-window" d="M64 186C44 186 31 214 31 254c0 39 9 75 23 75 16 0 33-51 33-93 0-31-9-50-23-50Z" />
    <clipPath id="hifiman-grille">
      <use href="#hifiman-window" />
    </clipPath>
    <g id="hifiman-ear" transform="rotate(-15 80 255)">
      <path d="M81 103v33" strokeDasharray=".1 7" strokeWidth="3" stroke="var(--panel)" />
      <path d="M76 183h28c27 0 36 13 37 38 2 35-2 69-9 91-5 15-14 22-31 22H68Z" stroke="currentColor" fill="currentColor" fillOpacity=".16" />
      <path d="M114 191c14 4 18 14 19 31 2 36-2 68-8 87q-4 14-15 17" stroke="currentColor" strokeWidth="1.5" />
      <path d="M64 178h18c21 0 30 23 30 58 0 45-17 101-40 101H54Z" fill="#704f3c" stroke="#c29b79" />
      <path d="M103 265c-4 27-13 49-22 59" stroke="#ac8060" strokeWidth="1.5" />
      <path d="M64 178c-24 0-40 33-40 76 0 43 11 83 30 83 23 0 40-57 40-101 0-36-12-58-30-58Z" fill="#414a4c" />
      <use href="#hifiman-window" fill="var(--panel)" />
      <path clipPath="url(#hifiman-grille)" strokeWidth="2.5" d="M22 193l74 9M22 204l74 9M22 215l74 9M22 226l74 9M22 237l74 9M22 248l74 9M22 259l74 9M22 270l74 9M22 281l74 9M22 292l74 9M22 303l74 9M22 314l74 9" />
      <path d="M69 162q0 5-7 6c-30 4-47 38-47 82q0 4 4 4h5v-7h-2c1-43 19-72 47-72h9c20 0 26 24 26 59l-1 14h7l1-14c0-34-5-53-15-62q-3-3-3-10Z" fill="#596566" />
      <circle cx="106.5" cy="248" r="6.5" fill="#303638" />
      <circle cx="106.5" cy="248" r="2" stroke="currentColor" />
      <rect x="69" y="139" width="24" height="26" rx="3" fill="#303638" />
      <path d="M70 157h22" stroke="currentColor" strokeWidth="3" />
      <path d="M77 148h8" stroke="#738180" />
    </g>
  </defs>
  <path d="M45 146 32 98q-3-12 5-24C59 40 115 10 200 10s141 30 163 64q8 12 5 24l-13 48-13-4 13-48q2-7-4-15C327 46 273 22 200 22S73 46 49 79q-6 8-4 15l13 48Z" fill="#596566" />
  <path d="M66 53C95 31 141 16 200 16s105 15 134 37" stroke="var(--panel)" strokeWidth="4.5" />
  <path d="M51 148C71 79 124 44 200 44s129 35 149 104l-14 8C309 99 267 68 200 68S91 99 65 156Z" fill="#403c38" />
  <g stroke="#ae9e8d" strokeWidth="4.5" strokeDasharray=".01 .99">
    <path pathLength="24" d="M70 119C96 75 140 52 200 52s104 23 130 67" />
    <path pathLength="23" d="M75 123C102 82 143 60 200 60s98 22 125 63" />
  </g>
  <use href="#hifiman-ear" color="var(--mint)" />
  <use href="#hifiman-ear" color="var(--pink)" transform="translate(400 0) scale(-1 1)" />
</>
