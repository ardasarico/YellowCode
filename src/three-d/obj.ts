import { creasedNormals, finish, MAX_TRIANGLES, type Mesh, MeshProblem, type Part, type Rgb, TOO_MANY } from "./mesh.ts"

const byte = (value: string | undefined) => Math.round(Math.min(1, Math.max(0, Number(value) || 0)) * 255)

// A corner's number, counted from 1, or back from the end when below 0.
const index = (written: string | undefined, count: number) => {
  const at = Number(written)
  return at < 0 ? count + at : at - 1
}

// The colors of a .mtl file by their names. Its textures are left out.
export function readMtl(source: string): Map<string, Rgb> {
  const colors = new Map<string, Rgb>()
  let name = ""
  for (const line of source.split("\n")) {
    const [key, ...rest] = line.trim().split(/\s+/)
    if (key === "newmtl") name = rest.join(" ")
    else if (key === "Kd") colors.set(name, [byte(rest[0]), byte(rest[1]), byte(rest[2])])
  }
  return colors
}

// `beside` reads a file next to the model by its name, or gives null.
export function readObj(source: string, beside: (name: string) => string | null): Mesh {
  const places: number[] = []
  const tints: number[] = []
  const directions: number[] = []
  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const parts: Part[] = []
  const materials = new Map<string, Rgb>()
  const libraries = new Set<string>()
  let bare = false
  let color: Rgb | null = null
  const close = () => {
    const from = parts.at(-1)?.to ?? 0
    const to = positions.length / 3
    if (to > from) parts.push({ from, to, color, texture: null, cutoff: 0 })
  }
  for (const line of source.split("\n")) {
    const [key, ...rest] = line.trim().split(/\s+/)
    if (key === "v") {
      places.push(Number(rest[0]), Number(rest[1]), Number(rest[2]))
      if (rest.length >= 6) tints.push(byte(rest[3]), byte(rest[4]), byte(rest[5]))
    } else if (key === "vn") {
      const [x, y, z] = [Number(rest[0]), Number(rest[1]), Number(rest[2])]
      // The file may give them in any length.
      const length = Math.hypot(x, y, z) || 1
      directions.push(x / length, y / length, z / length)
    } else if (key === "f") {
      if (positions.length / 9 + rest.length > MAX_TRIANGLES) throw new MeshProblem(TOO_MANY)
      const corners = rest.map((corner) => corner.split("/"))
      for (let at = 2; at < corners.length; at++)
        for (const corner of [corners[0], corners[at - 1], corners[at]]) {
          const place = index(corner?.[0], places.length / 3) * 3
          const direction = corner?.[2] ? index(corner[2], directions.length / 3) * 3 : -1
          if (!(place >= 0 && place < places.length)) throw new MeshProblem("names a corner it does not have")
          for (let axis = 0; axis < 3; axis++) {
            positions.push(places[place + axis] ?? 0)
            normals.push(directions[direction + axis] ?? 0)
            colors.push(tints[place + axis] ?? 255)
          }
          if (direction < 0 || direction >= directions.length) bare = true
        }
    } else if (key === "usemtl") {
      close()
      color = materials.get(rest.join(" ")) ?? null
    } else if (key === "mtllib" && !libraries.has(rest.join(" "))) {
      libraries.add(rest.join(" "))
      const found = beside(rest.join(" "))
      if (found !== null) for (const [name, value] of readMtl(found)) materials.set(name, value)
    }
  }
  close()
  const placed = new Float32Array(positions)
  return finish({
    positions: placed,
    normals: bare ? creasedNormals(placed) : new Float32Array(normals),
    uvs: null,
    colors: tints.length === places.length && tints.length > 0 ? new Uint8Array(colors) : null,
    parts,
  })
}
