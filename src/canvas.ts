/** Supersample hairlines on ordinary displays. Bound each RGBA surface to 16 MiB even on a large Retina screen. */
export function density(width: number, height: number, scale = Math.max(2, devicePixelRatio)) {
  return Math.min(scale, 3, 2048 / Math.sqrt(width * height), 8192 / Math.max(width, height))
}

export function sizeCanvas(node: HTMLCanvasElement, width: number, height: number, scale = density(width, height)) {
  const w = Math.round(width * scale), h = Math.round(height * scale)
  if (node.width !== w) node.width = w
  if (node.height !== h) node.height = h
}

/** Zoom or changing displays needn't change the CSS box. Re-arm at the new density after each change. */
export function watchCanvas(node: Element, measure: () => void, other?: Element) {
  const size = new ResizeObserver(measure)
  size.observe(node)
  if (other) size.observe(other)
  let query: MediaQueryList
  function watch(change?: MediaQueryListEvent) {
    query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`)
    query.addEventListener('change', watch, { once: true })
    // ResizeObserver already supplies the initial size before the first paint.
    if (change) measure()
  }
  watch()
  return () => { query.removeEventListener('change', watch); size.disconnect() }
}
