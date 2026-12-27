// Draws a mesh into pixels: a z-buffer, light from a picture of a lit ball, and a soft shadow on the ground.
import type { Mesh, Part, Rgb } from "./mesh.ts"

export type View = {
  // Around the upright axis and over the top, in radians.
  yaw: number
  pitch: number
  // 1 fits the model into the picture.
  zoom: number
}
// `plain` colors what comes without a color.
export type Paint = { background: Rgb; plain: Rgb }

// From the camera to the model's middle, in radiuses of the model; far enough that it never comes through the lens.
const DISTANCE = 4.2
const FILL = 0.9
const BALL = 256
const HALF_BALL = (BALL - 1) / 2
const SHADOW = 96
// How often a model may cover the whole picture. Only a file of random triangles comes near it, and would take minutes.
const MOST_COVERED = 300

const pack = (red: number, green: number, blue: number) => ((255 << 24) | (blue << 16) | (green << 8) | red) >>> 0

// How bright a surface is by the way it faces, seen from the front, as a picture of a ball. It stands still while the
// model turns, like a lamp beside the camera.
const unit = (x: number, y: number, z: number) => {
  const length = Math.hypot(x, y, z)
  return [x / length, y / length, z / length] as const
}
const lit = new Float32Array(BALL * BALL)
const shine = new Float32Array(BALL * BALL)
{
  const key = unit(-0.5, 0.72, 0.62)
  const fill = unit(0.8, 0.05, 0.5)
  const half = unit(key[0], key[1], key[2] + 1)
  for (let row = 0; row < BALL; row++)
    for (let column = 0; column < BALL; column++) {
      const x = (column / (BALL - 1)) * 2 - 1
      const y = (row / (BALL - 1)) * 2 - 1
      const flat = Math.min(1, Math.hypot(x, y))
      const z = Math.sqrt(1 - flat * flat)
      const toward = (light: readonly [number, number, number]) => x * light[0] + y * light[1] + z * light[2]
      const wrapped = Math.max(0, (toward(key) + 0.25) / 1.25)
      lit[row * BALL + column] = 0.3 + 0.66 * wrapped + 0.16 * Math.max(0, toward(fill)) + 0.07 * y
      shine[row * BALL + column] =
        255 * (0.26 * Math.max(0, toward(half)) ** 42 + 0.13 * (1 - z) ** 3 * Math.max(0, 0.35 + y * 0.65))
    }
}

// The model's shadow seen from above, once for each model: dark where it is close over the ground.
const shadows = new WeakMap<Mesh, Float32Array>()
function shadowOf(mesh: Mesh, half: number): Float32Array {
  const known = shadows.get(mesh)
  if (known) return known
  let map = new Float32Array(SHADOW * SHADOW)
  const { positions, center, size } = mesh
  const low = center[1] - size[1] / 2
  const place = (value: number, middle: number) => ((value - middle) / half / 2 + 0.5) * SHADOW
  for (let at = 0; at < positions.length; at += 9) {
    const p = (offset: number) => positions[at + offset] ?? 0
    const [ax, ay, bx, by, cx, cy] = [
      place(p(0), center[0]),
      place(p(2), center[2]),
      place(p(3), center[0]),
      place(p(5), center[2]),
      place(p(6), center[0]),
      place(p(8), center[2]),
    ]
    const above = (Math.min(p(1), p(4), p(7)) - low) / Math.max(size[0], size[1], size[2])
    const dark = Math.max(0.15, 1 - above * 1.6)
    const steps = Math.min(48, Math.ceil(Math.max(Math.hypot(bx - ax, by - ay), Math.hypot(cx - ax, cy - ay))) + 1)
    for (let i = 0; i <= steps; i++)
      for (let j = 0; j <= steps - i; j++) {
        const x = Math.floor(ax + ((bx - ax) * i + (cx - ax) * j) / steps)
        const y = Math.floor(ay + ((by - ay) * i + (cy - ay) * j) / steps)
        if (x < 0 || y < 0 || x >= SHADOW || y >= SHADOW) continue
        const cell = y * SHADOW + x
        if (dark > (map[cell] ?? 0)) map[cell] = dark
      }
  }
  for (let pass = 0; pass < 3; pass++)
    for (const [stepX, stepY] of [
      [1, 0],
      [0, 1],
    ] as const) {
      const soft = new Float32Array(SHADOW * SHADOW)
      for (let y = 0; y < SHADOW; y++)
        for (let x = 0; x < SHADOW; x++) {
          let sum = 0
          for (let k = -4; k <= 4; k++) {
            const [nx, ny] = [x + k * stepX, y + k * stepY]
            if (nx >= 0 && ny >= 0 && nx < SHADOW && ny < SHADOW) sum += map[ny * SHADOW + nx] ?? 0
          }
          soft[y * SHADOW + x] = sum / 9
        }
      map = soft
    }
  shadows.set(mesh, map)
  return map
}

type Corner = { x: number; y: number; w: number }
// A place on the shadow's map, from 0 to 1, in its cells.
const spread = (value: number) => Math.min(SHADOW - 1.001, Math.max(0, value * SHADOW - 0.5))

export function createRenderer() {
  let depth = new Float32Array(0)
  let out = new Uint32Array(0)
  // What is behind the model, kept while the picture's size and color stay.
  let behind: { key: string; pixels: Uint32Array } | null = null
  // Of every corner: its place on the screen, one over its distance, and the way it faces the camera.
  let screen = new Float32Array(0)

  // The pixels are the renderer's own, and hold until the next picture.
  function draw(mesh: Mesh, view: View, paint: Paint, width: number, height: number): Uint8Array {
    if (out.length < width * height) {
      out = new Uint32Array(width * height)
      depth = new Float32Array(width * height)
    }
    const pixels = out.subarray(0, width * height)
    depth.fill(0, 0, pixels.length)
    const key = `${width} ${height} ${paint.background.join(" ")}`
    if (behind?.key !== key) behind = { key, pixels: backdrop(width, height, paint.background) }
    pixels.set(behind.pixels)

    const { positions, normals, center, size } = mesh
    const corners = positions.length / 3
    if (screen.length < corners * 5) screen = new Float32Array(corners * 5)
    const [cy, sy, cp, sp] = [Math.cos(view.yaw), Math.sin(view.yaw), Math.cos(view.pitch), Math.sin(view.pitch)]
    const flat = Math.hypot(size[0], size[2]) / 2
    const radius = Math.hypot(flat, size[1] / 2)
    const distance = radius * DISTANCE
    // The same while the model turns around, so that it does not seem to breathe.
    const tall = (size[1] / 2) * Math.abs(cp) + flat * Math.abs(sp)
    const focus = distance * FILL * view.zoom * Math.min(width / 2 / flat, height / 2 / Math.max(tall, radius * 0.2))

    const project = (x: number, y: number, z: number): Corner => {
      const back = -x * sy + z * cy
      const w = 1 / (distance - (y * sp + back * cp))
      return { x: width / 2 + (x * cy + z * sy) * focus * w, y: height / 2 - (y * cp - back * sp) * focus * w, w }
    }
    if (view.pitch > 0.02) shadow(pixels, width, height, mesh, flat * 1.5, project, Math.min(1, view.pitch * 5))

    for (let corner = 0; corner < corners; corner++) {
      const at = corner * 3
      const to = corner * 5
      const x = (positions[at] ?? 0) - center[0]
      const y = (positions[at + 1] ?? 0) - center[1]
      const z = (positions[at + 2] ?? 0) - center[2]
      const back = -x * sy + z * cy
      const w = 1 / (distance - (y * sp + back * cp))
      screen[to] = width / 2 + (x * cy + z * sy) * focus * w
      screen[to + 1] = height / 2 - (y * cp - back * sp) * focus * w
      screen[to + 2] = w
      const nx = normals[at] ?? 0
      const ny = normals[at + 1] ?? 0
      const nz = normals[at + 2] ?? 0
      const inward = -nx * sy + nz * cy
      // A surface seen from its back is lit as if it faced the camera.
      const side = ny * sp + inward * cp < 0 ? -1 : 1
      screen[to + 3] = side * (nx * cy + nz * sy)
      screen[to + 4] = side * (ny * cp - inward * sp)
    }
    let room = pixels.length * MOST_COVERED
    for (const part of mesh.parts) room = fillPart(pixels, width, height, mesh, part, paint.plain, room)
    return new Uint8Array(pixels.buffer, 0, pixels.length * 4)
  }

  // `room` is how many pixels it may still go over; gives what is left.
  function fillPart(
    pixels: Uint32Array,
    width: number,
    height: number,
    mesh: Mesh,
    part: Part,
    plain: Rgb,
    room: number,
  ): number {
    let rest = room
    const { uvs, colors } = mesh
    const { texture, cutoff } = part
    const words =
      texture && new Uint32Array(texture.pixels.buffer, texture.pixels.byteOffset, texture.pixels.length / 4)
    const [red, green, blue] = part.color ?? plain
    const s = screen
    const light = lit
    const glint = shine
    // Written out and without small arrays, as it runs for every pixel of every frame.
    for (let corner = part.from; corner + 2 < part.to && rest > 0; corner += 3) {
      const a = corner * 5
      const ax = s[a] ?? 0
      const ay = s[a + 1] ?? 0
      const bx = s[a + 5] ?? 0
      const by = s[a + 6] ?? 0
      const cx = s[a + 10] ?? 0
      const cy = s[a + 11] ?? 0
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
      if (!(area > 1e-9 || area < -1e-9)) continue
      const top = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5))
      const bottom = Math.min(height - 1, Math.floor(Math.max(ay, by, cy) - 0.5))
      if (top > bottom || Math.max(ax, bx, cx) < 0 || Math.min(ax, bx, cx) > width) continue
      // How much of b and c is in a pixel, which changes by the same step along a row.
      const bRight = (cy - ay) / area
      const bDown = -(cx - ax) / area
      const cRight = -(by - ay) / area
      const cDown = (bx - ax) / area
      const aRight = -bRight - cRight
      const aw = s[a + 2] ?? 0
      const bw = (s[a + 7] ?? 0) - aw
      const cw = (s[a + 12] ?? 0) - aw
      const anx = s[a + 3] ?? 0
      const bnx = (s[a + 8] ?? 0) - anx
      const cnx = (s[a + 13] ?? 0) - anx
      const any = s[a + 4] ?? 0
      const bny = (s[a + 9] ?? 0) - any
      const cny = (s[a + 14] ?? 0) - any
      for (let y = top; y <= bottom; y++) {
        const down = y + 0.5 - ay
        const rowB = (0.5 - ax) * bRight + down * bDown
        const rowC = (0.5 - ax) * cRight + down * cDown
        const rowA = 1 - rowB - rowC
        // Where the row enters and leaves the triangle: a pixel is inside while all three shares are above 0.
        let left = 0
        let right = width - 1
        if (aRight > 0) left = Math.max(left, -rowA / aRight)
        else if (aRight < 0) right = Math.min(right, -rowA / aRight)
        else if (rowA < 0) continue
        if (bRight > 0) left = Math.max(left, -rowB / bRight)
        else if (bRight < 0) right = Math.min(right, -rowB / bRight)
        else if (rowB < 0) continue
        if (cRight > 0) left = Math.max(left, -rowC / cRight)
        else if (cRight < 0) right = Math.min(right, -rowC / cRight)
        else if (rowC < 0) continue
        const from = Math.ceil(left - 1e-6)
        const to = Math.floor(right + 1e-6)
        const row = y * width
        if (to >= from) rest -= to - from + 1
        for (let x = from; x <= to; x++) {
          const inB = rowB + x * bRight
          const inC = rowC + x * cRight
          const w = aw + inB * bw + inC * cw
          const pixel = row + x
          if (w <= (depth[pixel] ?? 0)) continue
          let r = red
          let g = green
          let bl = blue
          if (words && texture && uvs) {
            const inA = (1 - inB - inC) * aw
            const wB = inB * (bw + aw)
            const wC = inC * (cw + aw)
            const uv = corner * 2
            const u = (inA * (uvs[uv] ?? 0) + wB * (uvs[uv + 2] ?? 0) + wC * (uvs[uv + 4] ?? 0)) / w
            const v = (inA * (uvs[uv + 1] ?? 0) + wB * (uvs[uv + 3] ?? 0) + wC * (uvs[uv + 5] ?? 0)) / w
            const tx = Math.min(texture.width - 1, ((u - Math.floor(u)) * texture.width) | 0)
            const ty = Math.min(texture.height - 1, ((v - Math.floor(v)) * texture.height) | 0)
            const word = words[ty * texture.width + tx] ?? 0
            if (word >>> 24 < cutoff) continue
            r = (r * (word & 255)) / 255
            g = (g * ((word >> 8) & 255)) / 255
            bl = (bl * ((word >> 16) & 255)) / 255
          }
          if (colors) {
            const inA = 1 - inB - inC
            const tint = corner * 3
            r *= (inA * (colors[tint] ?? 0) + inB * (colors[tint + 3] ?? 0) + inC * (colors[tint + 6] ?? 0)) / 255
            g *= (inA * (colors[tint + 1] ?? 0) + inB * (colors[tint + 4] ?? 0) + inC * (colors[tint + 7] ?? 0)) / 255
            bl *= (inA * (colors[tint + 2] ?? 0) + inB * (colors[tint + 5] ?? 0) + inC * (colors[tint + 8] ?? 0)) / 255
          }
          depth[pixel] = w
          const ball =
            (((any + inB * bny + inC * cny) * HALF_BALL + HALF_BALL + 0.5) | 0) * BALL +
            (((anx + inB * bnx + inC * cnx) * HALF_BALL + HALF_BALL + 0.5) | 0)
          const bright = light[ball] ?? 0
          const add = glint[ball] ?? 0
          r = r * bright + add
          g = g * bright + add
          bl = bl * bright + add
          pixels[pixel] = 0xff000000 | ((bl > 255 ? 255 : bl) << 16) | ((g > 255 ? 255 : g) << 8) | (r > 255 ? 255 : r)
        }
      }
    }
    return rest
  }

  return { draw }
}
export type Renderer = ReturnType<typeof createRenderer>

// A little lighter, or on a light background darker, behind the model.
function backdrop(width: number, height: number, [red, green, blue]: Rgb): Uint32Array {
  const pixels = new Uint32Array(width * height)
  const dark = red * 0.3 + green * 0.6 + blue * 0.1 < 128
  const glow = dark ? 13 : -9
  const reach = Math.hypot(width, height) / 2.1
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const near = Math.max(0, 1 - Math.hypot(x - width / 2, (y - height * 0.52) * 1.25) / reach)
      // The noise keeps the steps between so few shades from showing as rings.
      const add = glow * near * near * (3 - 2 * near) + ((x * 7 + y * 13) % 8) / 8 - 0.5
      const tone = (value: number) => Math.min(255, Math.max(0, Math.round(value + add)))
      pixels[y * width + x] = pack(tone(red), tone(green), tone(blue))
    }
  return pixels
}

// Darkens the ground under the model. `half` is half the width of the square of ground that is looked at.
function shadow(
  pixels: Uint32Array,
  width: number,
  height: number,
  mesh: Mesh,
  half: number,
  project: (x: number, y: number, z: number) => Corner,
  strength: number,
): void {
  const map = shadowOf(mesh, half)
  const ground = -mesh.size[1] / 2
  const spot = (x: number, z: number) => ({ ...project(x * half, ground, z * half), u: x / 2 + 0.5, v: z / 2 + 0.5 })
  const [a, b, c, d] = [spot(-1, -1), spot(1, -1), spot(1, 1), spot(-1, 1)]
  for (const [p, q, r] of [
    [a, b, c],
    [a, c, d],
  ] as const) {
    const area = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
    if (Math.abs(area) < 1e-9) continue
    const top = Math.max(0, Math.ceil(Math.min(p.y, q.y, r.y) - 0.5))
    const bottom = Math.min(height - 1, Math.floor(Math.max(p.y, q.y, r.y) - 0.5))
    const left = Math.max(0, Math.ceil(Math.min(p.x, q.x, r.x) - 0.5))
    const right = Math.min(width - 1, Math.floor(Math.max(p.x, q.x, r.x) - 0.5))
    // Both change by the same step along a row, and so does one over the distance.
    const qRight = (r.y - p.y) / area
    const rRight = -(q.y - p.y) / area
    for (let y = top; y <= bottom; y++) {
      const rowQ = ((left + 0.5 - p.x) * (r.y - p.y) - (y + 0.5 - p.y) * (r.x - p.x)) / area
      const rowR = ((q.x - p.x) * (y + 0.5 - p.y) - (q.y - p.y) * (left + 0.5 - p.x)) / area
      for (let x = left; x <= right; x++) {
        const inQ = rowQ + (x - left) * qRight
        const inR = rowR + (x - left) * rRight
        // The two triangles share an edge; only one of them has it.
        if (inQ < 0 || inR < 0 || inQ + inR > 1 || (r === d && inR === 0)) continue
        const wP = (1 - inQ - inR) * p.w
        const wQ = inQ * q.w
        const wR = inR * r.w
        const w = wP + wQ + wR
        const u = spread((p.u * wP + q.u * wQ + r.u * wR) / w)
        const v = spread((p.v * wP + q.v * wQ + r.v * wR) / w)
        const cell = (v | 0) * SHADOW + (u | 0)
        const fu = u - (u | 0)
        const fv = v - (v | 0)
        const dark =
          ((map[cell] ?? 0) * (1 - fu) + (map[cell + 1] ?? 0) * fu) * (1 - fv) +
          ((map[cell + SHADOW] ?? 0) * (1 - fu) + (map[cell + SHADOW + 1] ?? 0) * fu) * fv
        if (dark <= 0.004) continue
        const keep = 1 - dark * 0.62 * strength
        const at = y * width + x
        const word = pixels[at] ?? 0
        pixels[at] =
          0xff000000 |
          ((((word >> 16) & 255) * keep) << 16) |
          ((((word >> 8) & 255) * keep) << 8) |
          ((word & 255) * keep)
      }
    }
  }
}

// Half as wide and high, each pixel the mean of four, which smooths the edges.
export function halved(bytes: Uint8Array, width: number, height: number): Uint8Array {
  const from = new Uint32Array(bytes.buffer, bytes.byteOffset, width * height)
  const small = new Uint32Array((width / 2) * (height / 2))
  let to = 0
  for (let y = 0; y < height; y += 2)
    for (let x = 0; x < width; x += 2) {
      const at = y * width + x
      const a = from[at] ?? 0
      const b = from[at + 1] ?? 0
      const c = from[at + width] ?? 0
      const d = from[at + width + 1] ?? 0
      // Red and blue in one sum, as neither runs over into the other.
      const redBlue = (a & 0xff00ff) + (b & 0xff00ff) + (c & 0xff00ff) + (d & 0xff00ff)
      const green = (a & 0xff00) + (b & 0xff00) + (c & 0xff00) + (d & 0xff00)
      small[to++] = 0xff000000 | ((redBlue >> 2) & 0xff00ff) | ((green >> 2) & 0xff00)
    }
  return new Uint8Array(small.buffer)
}
