// A folded ribbon, not a plot of gain or of measured response. Its outline never changes, so the listener can
// track the cursor. x from 0 to 1000 is the axis; the folds beyond it only carry the drawing off the page.

/**
 * `gaps` fine lines apart from one edge to the other. The edges and the middle line are stronger. A line fades out
 * softly to both sides and is this wide at half its strength. Anything thinner glitters when it moves.
 */
export const gaps = 38, fine = 1.5, strong = 2
export const colorStops = [-412, -20, 135, 427, 625, 750, 930, 1412]

/** The line at `t` from 0 (one edge) to 1: how opaque it is, where it starts, then three points for each Bézier curve. */
export function strand(t: number, s = Math.sin(Math.PI * t), twist = Math.sin(2 * Math.PI * t)) {
  const u = t - 0.5, a = 22 + 153*t - 32*s, b = 151 - 94*t - 23*s, c = 79 + 83*t + 14*s, d = 178 - 164*t + 26*twist
  return { alpha: 0.8 - 0.46*s + 0.09*twist, points: [-640, 100 + 70*u,
    -540, 100 + 70*u, -440, 100 - 140*u, -330, 100 - 140*u,
    -230, 100 - 140*u, -105 - 40*s, 93 - 14*t, -20, 114 - 38*t,
    65 + 40*s, 135 - 62*t, 112 + 90*t, a, 195 + 80*t + 28*s, a,
    292 + 54*t, a, 302 + 48*t - 50*s, b, 395 + 46*t - 24*s, b,
    466 + 56*t, b, 489 + 52*t, c, 550 + 46*t, c,
    643 + 79*t, c, 664 - 28*t + 38*s, d, 750 + 26*t + 80*s, d,
    847 + 68*s, d, 886 + 18*s, 62 + 79*t, 1020, 94 + 21*t,
    1154 - 18*s, 126 - 37*t, 1230, 100 + 150*u, 1330, 100 + 150*u,
    1430, 100 + 150*u, 1530, 100 - 80*u, 1640, 100 - 80*u] }
}

/** Every number of a strand is c0 + c1 t + c2 s + c3 twist. These are those four for each point's x and y, and last for alpha. */
export function coefficients() {
  const numbers = (...at: [number, number, number]) => { const { points, alpha } = strand(...at); return [...points, alpha] }
  const start = numbers(0, 0, 0), t = numbers(1, 0, 0), s = numbers(0, 1, 0), twist = numbers(0, 0, 1)
  return new Float32Array(start.flatMap((c, i) => [c, t[i] - c, s[i] - c, twist[i] - c]))
}
