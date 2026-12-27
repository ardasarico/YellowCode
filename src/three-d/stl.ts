import { creasedNormals, finish, type Mesh, MeshProblem } from "./mesh.ts"

const HEADER = 84
const TRIANGLE = 50
const VERTEX = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g

// STL files come from CAD and 3D printing, where z is up.
function upright(positions: Float32Array): Float32Array {
  for (let at = 0; at < positions.length; at += 3) {
    const y = positions[at + 1] ?? 0
    positions[at + 1] = positions[at + 2] ?? 0
    positions[at + 2] = -y
  }
  return positions
}

function binary(bytes: Uint8Array): Float32Array | null {
  if (bytes.length < HEADER) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const count = view.getUint32(80, true)
  // Some programs write more after the triangles; a text file's bytes give a count far larger than the file.
  if (count === 0 || HEADER + count * TRIANGLE > bytes.length) return null
  const positions = new Float32Array(count * 9)
  for (let triangle = 0; triangle < count; triangle++)
    for (let value = 0; value < 9; value++)
      positions[triangle * 9 + value] = view.getFloat32(HEADER + triangle * TRIANGLE + 12 + value * 4, true)
  return positions
}

function text(bytes: Uint8Array): Float32Array {
  const values: number[] = []
  for (const [, x, y, z] of new TextDecoder().decode(bytes).matchAll(VERTEX))
    values.push(Number(x), Number(y), Number(z))
  if (values.length === 0 || values.length % 9 !== 0) throw new MeshProblem("is not a whole STL file")
  return new Float32Array(values)
}

export function readStl(bytes: Uint8Array): Mesh {
  const positions = upright(binary(bytes) ?? text(bytes))
  const corners = positions.length / 3
  return finish({
    positions,
    normals: creasedNormals(positions),
    uvs: null,
    colors: null,
    parts: [{ from: 0, to: corners, color: null, texture: null, cutoff: 0 }],
  })
}
