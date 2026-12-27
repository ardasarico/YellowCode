import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { statOf } from "../files.ts"
import { log } from "../log/log.ts"
import { readGlb } from "./glb.ts"
import { type Mesh, MeshProblem, type Texture } from "./mesh.ts"
import { readObj } from "./obj.ts"
import { readStl } from "./stl.ts"

const MESH = /\.(?:stl|obj|glb)$/i
export const isMeshPath = (path: string) => MESH.test(path)
export const MAX_MESH_BYTES = 60 * 1024 * 1024
const MAX_MTL_BYTES = 1024 * 1024
// The large view opens what the chat has just drawn, so the last few stay read.
const KEPT = 3

export type Loaded = { mesh: Mesh; problem: null } | { mesh: null; problem: string }
const loaded = new Map<string, Loaded>()

// A .mtl file by the name an .obj gives, only from the model's own folder.
function besideOf(path: string) {
  return (name: string): string | null => {
    const file = resolve(join(dirname(path), name))
    if (dirname(file) !== dirname(resolve(path)) || !/\.mtl$/i.test(file)) return null
    // A link of that name may lead to something that never ends, such as /dev/zero.
    const stat = statOf(file)
    if (!stat?.isFile() || stat.size > MAX_MTL_BYTES) return null
    try {
      return readFileSync(file, "utf8")
    } catch {
      return null
    }
  }
}

function read(path: string, decode: (image: Uint8Array) => Texture | null): Mesh {
  if ((statOf(path)?.size ?? 0) > MAX_MESH_BYTES)
    throw new MeshProblem(`is larger than ${MAX_MESH_BYTES / 1024 / 1024} MB`)
  const bytes = readFileSync(path)
  if (/\.glb$/i.test(path)) return readGlb(bytes, decode)
  return /\.obj$/i.test(path) ? readObj(bytes.toString("utf8"), besideOf(path)) : readStl(bytes)
}

// `key` changes when the file is written again.
export function loadMesh(path: string, key: string, decode: (image: Uint8Array) => Texture | null): Loaded {
  let found = loaded.get(key)
  loaded.delete(key)
  if (!found) {
    try {
      found = { mesh: read(path, decode), problem: null }
    } catch (error) {
      log.warn("3D model could not be read", String(error))
      found = { mesh: null, problem: error instanceof MeshProblem ? error.message : "can't be read" }
    }
  }
  loaded.set(key, found)
  for (const oldest of loaded.keys()) {
    if (loaded.size <= KEPT) break
    loaded.delete(oldest)
  }
  return found
}

export function triangles(mesh: Mesh): string {
  const count = mesh.positions.length / 9
  return `${count.toLocaleString("en-US")} triangle${count === 1 ? "" : "s"}`
}

// Width, depth and height as the file has them; it does not say in what unit.
export const measures = ({ size: [width, height, depth] }: Mesh): string =>
  [width, depth, height].map((value) => String(Number(value.toPrecision(3)))).join(" × ")
