// A 3D model as the renderer takes it: y is up, every three corners are a triangle, and every triangle belongs to a part
// with a color or a texture.
export type Rgb = readonly [red: number, green: number, blue: number]
export type Texture = { width: number; height: number; pixels: Uint8Array }
export type Part = {
  // Its first corner, and the one after its last.
  from: number
  to: number
  // From 0 to 255; null takes the color the viewer gives a model without one.
  color: Rgb | null
  texture: Texture | null
  // A pixel of the texture that is less opaque than this, from 0 to 255, is a hole.
  cutoff: number
}
export type Mesh = {
  positions: Float32Array
  // Of length 1, pointing out of the surface.
  normals: Float32Array
  uvs: Float32Array | null
  // Red, green and blue of every corner, from 0 to 255.
  colors: Uint8Array | null
  parts: Part[]
  size: readonly [width: number, height: number, depth: number]
  center: readonly [x: number, y: number, z: number]
}

// Why a file does not show, in words for the user.
export class MeshProblem extends Error {}

// Far more than a file of the largest size has, unless it shows the same part again and again.
export const MAX_TRIANGLES = 3_000_000
export const TOO_MANY = "has more than 3 million triangles"

const CREASE = Math.cos((38 * Math.PI) / 180)
// The most triangles looked at around one place. A file full of zeros has all of its triangles at the same one.
const MOST_AROUND = 64

// Normals for triangles that come without them, three corners each: smooth over a curve, sharp at an edge.
export function creasedNormals(positions: Float32Array): Float32Array {
  const corners = positions.length / 3
  const faces = new Float32Array(corners)
  const normals = new Float32Array(positions.length)
  for (let at = 0; at < positions.length; at += 9) {
    const p = (offset: number) => positions[at + offset] ?? 0
    const [ax, ay, az] = [p(3) - p(0), p(4) - p(1), p(5) - p(2)]
    const [bx, by, bz] = [p(6) - p(0), p(7) - p(1), p(8) - p(2)]
    const [x, y, z] = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]
    const length = Math.hypot(x, y, z) || 1
    faces[at / 3] = x / length
    faces[at / 3 + 1] = y / length
    faces[at / 3 + 2] = z / length
  }

  // Corners at the same place are found with a table of their coordinates' bits.
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length)
  const slots = 2 ** Math.ceil(Math.log2(corners * 2 + 1))
  const table = new Int32Array(slots).fill(-1)
  const place = new Uint32Array(corners)
  const counts = new Uint32Array(corners + 1)
  let places = 0
  const first = new Uint32Array(corners)
  for (let corner = 0; corner < corners; corner++) {
    const at = corner * 3
    // Adding 0 turns -0 into 0, which has other bits.
    for (let axis = 0; axis < 3; axis++) positions[at + axis] = (positions[at + axis] ?? 0) + 0
    const [x, y, z] = [bits[at] ?? 0, bits[at + 1] ?? 0, bits[at + 2] ?? 0]
    let slot = (Math.imul(x, 73_856_093) ^ Math.imul(y, 19_349_663) ^ Math.imul(z, 83_492_791)) >>> 0
    slot = (slot ^ (slot >>> 15)) & (slots - 1)
    for (;;) {
      const known = table[slot] ?? -1
      if (known < 0) {
        table[slot] = places
        first[places] = at
        place[corner] = places++
        break
      }
      const same = first[known] ?? 0
      if (bits[same] === x && bits[same + 1] === y && bits[same + 2] === z) {
        place[corner] = known
        break
      }
      slot = (slot + 1) & (slots - 1)
    }
    const own = (place[corner] ?? 0) + 1
    counts[own] = (counts[own] ?? 0) + 1
  }
  for (let at = 1; at <= places; at++) counts[at] = (counts[at] ?? 0) + (counts[at - 1] ?? 0)
  const filled = counts.slice(0, places)
  const around = new Uint32Array(corners)
  for (let corner = 0; corner < corners; corner++) {
    const own = place[corner] ?? 0
    around[filled[own] ?? 0] = Math.floor(corner / 3) * 3
    filled[own] = (filled[own] ?? 0) + 1
  }

  for (let corner = 0; corner < corners; corner++) {
    const face = Math.floor(corner / 3) * 3
    const [fx, fy, fz] = [faces[face] ?? 0, faces[face + 1] ?? 0, faces[face + 2] ?? 0]
    const own = place[corner] ?? 0
    let [x, y, z] = [0, 0, 0]
    const from = counts[own] ?? 0
    const end = counts[own + 1] ?? 0
    const step = Math.ceil((end - from) / MOST_AROUND)
    for (let at = from; at < end; at += step) {
      const other = around[at] ?? 0
      const [ox, oy, oz] = [faces[other] ?? 0, faces[other + 1] ?? 0, faces[other + 2] ?? 0]
      if (ox * fx + oy * fy + oz * fz < CREASE) continue
      x += ox
      y += oy
      z += oz
    }
    const length = Math.hypot(x, y, z)
    normals[corner * 3] = length ? x / length : fx
    normals[corner * 3 + 1] = length ? y / length : fy
    normals[corner * 3 + 2] = length ? z / length : fz
  }
  return normals
}

export function finish(mesh: Omit<Mesh, "size" | "center">): Mesh {
  const { positions } = mesh
  if (positions.length < 9) throw new MeshProblem("has no surface")
  const low = [Infinity, Infinity, Infinity]
  const high = [-Infinity, -Infinity, -Infinity]
  for (let corner = 0; corner < positions.length; corner += 3)
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[corner + axis] ?? Number.NaN
      if (value < (low[axis] ?? 0)) low[axis] = value
      if (value > (high[axis] ?? 0)) high[axis] = value
    }
  const span = (axis: number) => (high[axis] ?? 0) - (low[axis] ?? 0)
  const middle = (axis: number) => ((high[axis] ?? 0) + (low[axis] ?? 0)) / 2
  const size = [span(0), span(1), span(2)] as const
  if (!size.every(Number.isFinite) || Math.max(...size) <= 0) throw new MeshProblem("has no surface")
  return { ...mesh, size, center: [middle(0), middle(1), middle(2)] }
}
