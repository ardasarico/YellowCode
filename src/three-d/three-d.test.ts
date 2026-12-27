import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readGlb } from "./glb.ts"
import { loadMesh } from "./load.ts"
import { MeshProblem } from "./mesh.ts"
import { readObj } from "./obj.ts"
import { createRenderer } from "./render.ts"
import { readStl } from "./stl.ts"

const CORNERS = [
  [0, 0, 0],
  [2, 0, 0],
  [0, 0, 3],
] as const

function binaryStl(): Uint8Array {
  const bytes = new DataView(new ArrayBuffer(84 + 50))
  bytes.setUint32(80, 1, true)
  CORNERS.flat().forEach((value, at) => bytes.setFloat32(84 + 12 + at * 4, value, true))
  return new Uint8Array(bytes.buffer)
}

function glb(gltf: object, data: Float32Array): Uint8Array {
  const text = JSON.stringify(gltf)
  const json = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4))
  const out = new Uint8Array(28 + json.length + data.byteLength)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(12, json.length, true)
  view.setUint32(16, 0x4e4f534a, true)
  out.set(json, 20)
  view.setUint32(20 + json.length, data.byteLength, true)
  out.set(new Uint8Array(data.buffer), 28 + json.length)
  return out
}

const refused = (bytes: Uint8Array) => {
  try {
    readGlb(bytes, () => null)
  } catch (error) {
    return error instanceof MeshProblem ? error.message : error
  }
  return null
}

const square = (z: number, material: string) =>
  `usemtl ${material}\nv -1 -1 ${z}\nv 1 -1 ${z}\nv 1 1 ${z}\nv -1 1 ${z}\nf -4 -3 -2 -1\n`

test("both kinds of STL give the same model, standing up", () => {
  const text = `solid x\nfacet normal 0 0 0\nouter loop\n${CORNERS.map((at) => `vertex ${at.join(" ")}`).join("\n")}\nendloop\nendfacet\nendsolid x`
  const binary = readStl(binaryStl())
  expect(readStl(new TextEncoder().encode(text))).toEqual(binary)
  expect(binary.size).toEqual([2, 3, 0])
})

test("an OBJ's polygons, corners counted from the end and colors are read", () => {
  const source = "mtllib a.mtl\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nusemtl red\nf -4 -3 -2 -1\nusemtl none\nf 1 2 3\n"
  const mesh = readObj(source, (name) => (name === "a.mtl" ? "newmtl red\nKd 1 0 0.5\n" : null))
  expect(mesh.positions.length / 9).toBe(3)
  expect(mesh.parts.map(({ from, to, color }) => [from, to, color])).toEqual([
    [0, 6, [255, 0, 128]],
    [6, 9, null],
  ])
  expect(() => readObj("v 0 0 0\nf 1 2 3\n", () => null)).toThrow(MeshProblem)
})

test("a GLB's nodes place their meshes, and a broken or packed file says why it does not show", () => {
  const gltf = {
    nodes: [
      { children: [1], translation: [10, 0, 0] },
      { mesh: 0, scale: [2, 2, 2] },
    ],
    scenes: [{ nodes: [0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
    bufferViews: [{ byteLength: 36 }],
  }
  const data = new Float32Array(CORNERS.flat())
  const mesh = readGlb(glb(gltf, data), () => null)
  expect([mesh.size, mesh.center, mesh.parts[0]?.color]).toEqual([
    [4, 0, 6],
    [12, 0, 3],
    [255, 0, 0],
  ])
  expect(refused(new Uint8Array(4))).toBe("is not a GLB file")
  expect(refused(glb({ ...gltf, bufferViews: [{ byteOffset: 4000, byteLength: 36 }] }, data))).toBe(
    "is not a whole GLB file",
  )
  expect(refused(glb({ ...gltf, extensionsRequired: ["KHR_draco_mesh_compression"] }, data))).toStartWith("is packed")
})

// Each of these would read or work for minutes, or for ever.
test("a file made to never end is refused, or shows what it has", () => {
  const zeros = new Uint8Array(84 + 100_000 * 50)
  new DataView(zeros.buffer).setUint32(80, 100_000, true)
  expect(() => readStl(zeros)).toThrow("has no surface")
  const nodes = Array.from({ length: 60 }, (_, at) => ({ children: [at + 1, at + 1] }))
  expect(refused(glb({ scenes: [{ nodes: [0] }], nodes }, new Float32Array(0)))).toBe("has no surface")
  const again = "f 1 2 3 1 2 3 1 2 3 1 2 3\n".repeat(400_000)
  expect(() => readObj(`v 0 0 0\nv 1 0 0\nv 1 1 0\n${again}`, () => null)).toThrow("more than 3 million triangles")

  const dir = mkdtempSync(join(tmpdir(), "yellowcode-mesh-"))
  try {
    const [large, linked] = [join(dir, "large.stl"), join(dir, "linked.obj")]
    writeFileSync(large, "")
    truncateSync(large, 61 * 1024 * 1024)
    symlinkSync("/dev/zero", join(dir, "a.mtl"))
    writeFileSync(linked, `mtllib a.mtl\n${square(0, "red")}`)
    expect(loadMesh(large, "large", () => null).problem).toBe("is larger than 60 MB")
    expect(loadMesh(linked, "linked", () => null).mesh?.parts).toHaveLength(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)

test("the nearer of two surfaces is drawn, from both sides", () => {
  const mesh = readObj(
    `mtllib m.mtl\n${square(0.5, "red")}${square(-0.5, "blue")}`,
    () => "newmtl red\nKd 1 0 0\nnewmtl blue\nKd 0 0 1",
  )
  const { draw } = createRenderer()
  const middle = (yaw: number) => {
    const pixels = draw(mesh, { yaw, pitch: 0, zoom: 1 }, { background: [0, 0, 0], plain: [9, 9, 9] }, 40, 40)
    const at = (20 * 40 + 20) * 4
    return (pixels[at] ?? 0) > (pixels[at + 2] ?? 0) ? "red" : "blue"
  }
  expect([middle(0), middle(Math.PI)]).toEqual(["red", "blue"])
})
