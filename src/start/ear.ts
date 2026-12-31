// The ear from the trailer, as points, so that it can turn into other ears.
export type EarShape = { size: number; wide: number; lobe: number; point: number; tilt: number; bowl: number; skin: [number, number, number] }

const outline = 'M60 116C50 60 82 12 132 10C180 8 201 50 198 98C195 150 172 180 157 214C145 242 139 284 106 291C82 296 66 278 66 252C66 228 53 208 53 180C53 154 63 138 60 116Z'
const folds = 'M97 150C80 147 70 132 72 110C74 70 98 36 132 36C164 36 177 66 174 98C171 134 157 158 147 184M112 230C130 222 138 200 141 176C144 132 122 97 93 99M141 160C144 124 138 90 121 70M66 148C82 154 87 168 83 180C80 190 72 196 73 206C75 219 87 222 94 215C102 208 111 216 112 230'
export const canal = { x: 100, y: 185 }

const near = (x: number, y: number, px: number, py: number, r: number) => Math.exp(-((x - px) ** 2 + (y - py) ** 2) / (2 * r * r))

function bend(shape: EarShape, x: number, y: number): [number, number] {
  const { size, wide, lobe, point, tilt, bowl } = shape
  if (y > 205) y += lobe * 30 * ((y - 205) / 86) ** 1.4
  const top = near(x, y, 178, 34, 34)
  x += point * 17 * top
  y -= point * 15 * top
  const deep = bowl * 0.3 * near(x, y, 108, 178, 52)
  x += (x - 100) * deep
  y += (y - 182) * deep
  const dx = (x - canal.x) * (1 + 0.15 * size) * (1 + 0.12 * wide), dy = (y - canal.y) * (1 + 0.15 * size), a = tilt * 0.12
  return [canal.x + dx * Math.cos(a) - dy * Math.sin(a), canal.y + dx * Math.sin(a) + dy * Math.cos(a)]
}

function bent(path: string, shape: EarShape) {
  return path.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_, x, y) => bend(shape, +x, +y).map(v => v.toFixed(1)).join(' ')).replace(/(\d)(?=-)/g, '$1 ')
}
export const earPaths = (shape: EarShape) => ({ outline: bent(outline, shape), folds: bent(folds, shape) })

export function blendEars(a: EarShape, b: EarShape, p: number): EarShape {
  const at = (x: number, y: number) => x + (y - x) * p
  return { size: at(a.size, b.size), wide: at(a.wide, b.wide), lobe: at(a.lobe, b.lobe), point: at(a.point, b.point), tilt: at(a.tilt, b.tilt), bowl: at(a.bowl, b.bowl),
    skin: a.skin.map((v, i) => Math.round(at(v, b.skin[i]))) as [number, number, number] }
}
