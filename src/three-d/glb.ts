import { z } from "zod"
import { parseJson } from "../json.ts"
import {
  creasedNormals,
  finish,
  MAX_TRIANGLES,
  type Mesh,
  MeshProblem,
  type Part,
  type Rgb,
  type Texture,
  TOO_MANY,
} from "./mesh.ts"

const MAGIC = 0x46546c67
const JSON_CHUNK = 0x4e4f534a
const TRIANGLES = 4
const DEEPEST = 64
// The most that is unpacked of the file's numbers and of its pictures; a picture past that is left out.
const MAX_VALUES = MAX_TRIANGLES * 36
const MAX_TEXTURE_PIXELS = 160_000_000

const index = z.number().int().min(0)
const Accessor = z.object({
  bufferView: index.optional(),
  byteOffset: index.default(0),
  componentType: z.number(),
  normalized: z.boolean().default(false),
  count: index,
  type: z.string(),
})
const Gltf = z.object({
  extensionsRequired: z.array(z.string()).default([]),
  scene: index.default(0),
  scenes: z.array(z.object({ nodes: z.array(index).default([]) })).default([]),
  nodes: z
    .array(
      z.object({
        children: z.array(index).default([]),
        mesh: index.optional(),
        matrix: z.array(z.number()).length(16).optional(),
        translation: z.array(z.number()).length(3).default([0, 0, 0]),
        rotation: z.array(z.number()).length(4).default([0, 0, 0, 1]),
        scale: z.array(z.number()).length(3).default([1, 1, 1]),
      }),
    )
    .default([]),
  meshes: z
    .array(
      z.object({
        primitives: z.array(
          z.object({
            attributes: z.record(z.string(), index),
            indices: index.optional(),
            material: index.optional(),
            mode: z.number().default(TRIANGLES),
          }),
        ),
      }),
    )
    .default([]),
  materials: z
    .array(
      z.object({
        pbrMetallicRoughness: z
          .object({
            baseColorFactor: z.array(z.number()).length(4).optional(),
            baseColorTexture: z.object({ index }).optional(),
          })
          .optional(),
        alphaMode: z.string().default("OPAQUE"),
        alphaCutoff: z.number().default(0.5),
      }),
    )
    .default([]),
  textures: z.array(z.object({ source: index.optional() })).default([]),
  images: z.array(z.object({ bufferView: index.optional() })).default([]),
  accessors: z.array(Accessor).default([]),
  bufferViews: z
    .array(z.object({ byteOffset: index.default(0), byteLength: index, byteStride: index.optional() }))
    .default([]),
})
type Gltf = z.output<typeof Gltf>

type Matrix = readonly number[]
const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const times = (a: Matrix, b: Matrix): Matrix =>
  Array.from({ length: 16 }, (_, at) => {
    const row = at % 4
    const column = at - row
    return [0, 1, 2, 3].reduce((sum, k) => sum + (a[row + k * 4] ?? 0) * (b[column + k] ?? 0), 0)
  })
function matrixOf(node: Gltf["nodes"][number]): Matrix {
  if (node.matrix) return node.matrix
  const [x = 0, y = 0, w = 0, q = 1] = node.rotation
  const [sx = 1, sy = 1, sz = 1] = node.scale
  const [tx = 0, ty = 0, tz = 0] = node.translation
  return [
    (1 - 2 * (y * y + w * w)) * sx,
    2 * (x * y + w * q) * sx,
    2 * (x * w - y * q) * sx,
    0,
    2 * (x * y - w * q) * sy,
    (1 - 2 * (x * x + w * w)) * sy,
    2 * (y * w + x * q) * sy,
    0,
    2 * (x * w + y * q) * sz,
    2 * (y * w - x * q) * sz,
    (1 - 2 * (x * x + y * y)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ]
}

const READERS: Record<number, { bytes: number; top: number; read: (view: DataView, at: number) => number }> = {
  5120: { bytes: 1, top: 127, read: (view, at) => view.getInt8(at) },
  5121: { bytes: 1, top: 255, read: (view, at) => view.getUint8(at) },
  5122: { bytes: 2, top: 32_767, read: (view, at) => view.getInt16(at, true) },
  5123: { bytes: 2, top: 65_535, read: (view, at) => view.getUint16(at, true) },
  5125: { bytes: 4, top: 1, read: (view, at) => view.getUint32(at, true) },
  5126: { bytes: 4, top: 1, read: (view, at) => view.getFloat32(at, true) },
}
const WIDTHS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }

const fromLinear = (value: number) => Math.round(Math.min(1, Math.max(0, value)) ** (1 / 2.2) * 255)

// `decode` turns the bytes of a PNG or JPEG into pixels, or null.
export function readGlb(bytes: Uint8Array, decode: (image: Uint8Array) => Texture | null): Mesh {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  if (bytes.length < 20 || view.getUint32(0, true) !== MAGIC || view.getUint32(16, true) !== JSON_CHUNK)
    throw new MeshProblem("is not a GLB file")
  const jsonEnd = 20 + view.getUint32(12, true)
  const json = parseJson(new TextDecoder().decode(bytes.subarray(20, jsonEnd)))
  const parsed = json.ok ? Gltf.safeParse(json.value) : null
  if (!parsed?.success) throw new MeshProblem("is not a whole GLB file")
  const gltf = parsed.data
  const packed = gltf.extensionsRequired.find((name) => /draco|meshopt/i.test(name))
  if (packed) throw new MeshProblem(`is packed with ${packed}, which can't be read here`)
  const start = jsonEnd + 8

  type Values = { data: Float32Array; width: number } | null
  // Many parts often share one list of corners.
  const unpacked = new Map<number, Values>()
  function values(at: number | undefined): Values {
    if (at === undefined) return null
    const known = unpacked.get(at)
    if (known !== undefined) return known
    const found = unpack(at)
    unpacked.set(at, found)
    return found
  }

  let numbers = 0
  function unpack(at: number): Values {
    const accessor = gltf.accessors[at]
    const from = accessor?.bufferView === undefined ? undefined : gltf.bufferViews[accessor.bufferView]
    const reader = accessor && READERS[accessor.componentType]
    const width = accessor && WIDTHS[accessor.type]
    if (!accessor || !from || !reader || !width) return null
    // A stride of 0 means the same as none.
    const stride = Math.max(from.byteStride ?? 0, reader.bytes * width)
    const first = start + from.byteOffset + accessor.byteOffset
    if (accessor.count > 0 && first + (accessor.count - 1) * stride + reader.bytes * width > bytes.length)
      throw new MeshProblem("is not a whole GLB file")
    numbers += accessor.count * width
    if (numbers > MAX_VALUES) throw new MeshProblem(TOO_MANY)
    const data = new Float32Array(accessor.count * width)
    const divide = accessor.normalized ? reader.top : 1
    for (let item = 0; item < accessor.count; item++)
      for (let part = 0; part < width; part++)
        data[item * width + part] = reader.read(view, first + item * stride + part * reader.bytes) / divide
    return { data, width }
  }

  const textures = new Map<number, Texture | null>()
  let pixels = 0
  function textureOf(at: number | undefined): Texture | null {
    const source = at === undefined ? undefined : gltf.textures[at]?.source
    if (source === undefined) return null
    const known = textures.get(source)
    if (known !== undefined) return known
    const place = gltf.images[source]?.bufferView
    const from = place === undefined ? undefined : gltf.bufferViews[place]
    const found =
      from && pixels < MAX_TEXTURE_PIXELS
        ? decode(bytes.subarray(start + from.byteOffset, start + from.byteOffset + from.byteLength))
        : null
    pixels += found ? found.width * found.height : 0
    textures.set(source, found)
    return found
  }

  const pieces: {
    positions: Float32Array
    normals: Float32Array
    uvs: Float32Array | null
    colors: Uint8Array | null
    part: Part
  }[] = []
  let taken = 0
  function add(primitive: Gltf["meshes"][number]["primitives"][number], matrix: Matrix): void {
    const places = values(primitive.attributes["POSITION"])
    if (!places || primitive.mode !== TRIANGLES) return
    const order =
      values(primitive.indices)?.data ?? Float32Array.from({ length: places.data.length / 3 }, (_, at) => at)
    const count = order.length - (order.length % 3)
    taken += count
    if (taken > MAX_TRIANGLES * 3) throw new MeshProblem(TOO_MANY)
    const directions = values(primitive.attributes["NORMAL"])
    const texture = values(primitive.attributes["TEXCOORD_0"])
    const tint = values(primitive.attributes["COLOR_0"])
    const positions = new Float32Array(count * 3)
    let normals = new Float32Array(count * 3)
    const uvs = texture && new Float32Array(count * 2)
    const colors = tint && new Uint8Array(count * 3)
    const m = (at: number) => matrix[at] ?? 0
    for (let corner = 0; corner < count; corner++) {
      const from = order[corner] ?? 0
      const place = (axis: number) => places.data[from * 3 + axis] ?? 0
      for (let axis = 0; axis < 3; axis++)
        positions[corner * 3 + axis] =
          m(axis) * place(0) + m(axis + 4) * place(1) + m(axis + 8) * place(2) + m(axis + 12)
      if (directions) {
        const toward = (axis: number) => directions.data[from * 3 + axis] ?? 0
        const turned = [0, 1, 2].map((axis) => m(axis) * toward(0) + m(axis + 4) * toward(1) + m(axis + 8) * toward(2))
        const length = Math.hypot(...turned) || 1
        for (let axis = 0; axis < 3; axis++) normals[corner * 3 + axis] = (turned[axis] ?? 0) / length
      }
      if (uvs && texture)
        for (let axis = 0; axis < 2; axis++) uvs[corner * 2 + axis] = texture.data[from * 2 + axis] ?? 0
      if (colors && tint)
        for (let axis = 0; axis < 3; axis++)
          colors[corner * 3 + axis] = fromLinear(tint.data[from * tint.width + axis] ?? 1)
    }
    if (!directions) normals = new Float32Array(creasedNormals(positions))
    const material = primitive.material === undefined ? undefined : gltf.materials[primitive.material]
    const base = material?.pbrMetallicRoughness
    const factor = base?.baseColorFactor
    const found = uvs ? textureOf(base?.baseColorTexture?.index) : null
    const color: Rgb | null = factor
      ? [fromLinear(factor[0] ?? 1), fromLinear(factor[1] ?? 1), fromLinear(factor[2] ?? 1)]
      : found || colors || base
        ? [255, 255, 255]
        : null
    // Glass and the like would hide what is behind it, as nothing here is drawn see-through.
    if (material?.alphaMode === "BLEND" && (factor?.[3] ?? 1) < 0.35) return
    const cutoff = material?.alphaMode === "OPAQUE" || !material ? 0 : Math.round(material.alphaCutoff * 255)
    pieces.push({ positions, normals, uvs, colors, part: { from: 0, to: count, color, texture: found, cutoff } })
  }

  const walked = new Set<number>()
  function walk(at: number, above: Matrix, depth: number): void {
    const node = gltf.nodes[at]
    // A node has one parent; a file that gives it more would be walked without end.
    if (!node || depth > DEEPEST || walked.has(at)) return
    walked.add(at)
    const matrix = times(above, matrixOf(node))
    for (const primitive of node.mesh === undefined ? [] : (gltf.meshes[node.mesh]?.primitives ?? []))
      add(primitive, matrix)
    for (const child of node.children) walk(child, matrix, depth + 1)
  }
  const scene = gltf.scenes[gltf.scene]
  if (scene) for (const node of scene.nodes) walk(node, IDENTITY, 0)
  else for (const mesh of gltf.meshes) for (const primitive of mesh.primitives) add(primitive, IDENTITY)

  const corners = pieces.reduce((sum, piece) => sum + piece.part.to, 0)
  const positions = new Float32Array(corners * 3)
  const normals = new Float32Array(corners * 3)
  const uvs = pieces.some((piece) => piece.uvs) ? new Float32Array(corners * 2) : null
  const colors = pieces.some((piece) => piece.colors) ? new Uint8Array(corners * 3).fill(255) : null
  const parts: Part[] = []
  let at = 0
  for (const piece of pieces) {
    positions.set(piece.positions, at * 3)
    normals.set(piece.normals, at * 3)
    if (piece.uvs) uvs?.set(piece.uvs, at * 2)
    if (piece.colors) colors?.set(piece.colors, at * 3)
    parts.push({ ...piece.part, from: at, to: at + piece.part.to })
    at += piece.part.to
  }
  return finish({ positions, normals, uvs, colors, parts })
}
