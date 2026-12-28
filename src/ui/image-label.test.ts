import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { atVersion, decodeImage, loadImage } from "./image-label.tsx"

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data])
  const head = Buffer.alloc(4)
  head.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(Bun.hash.crc32(body))
  return Buffer.concat([head, body, crc])
}

test("a picture with a valid header but broken pixels does not decode", () => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(64, 0)
  header.writeUInt32BE(48, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const signature = Buffer.from("\x89PNG\r\n\x1a\n", "latin1")
  const garbage = Buffer.from("not deflate data at all", "latin1")
  const png = Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", garbage), chunk("IEND", new Uint8Array())])
  expect(decodeImage(png)).toBeNull()
})

test("a file that is no picture says so, not only its name", () => {
  const image = { name: "broken.png", mediaType: "image/png", data: btoa("not a picture"), path: null }
  expect(loadImage(image)).toMatchObject({ size: null, broken: true })
})

test("a file written again under its name shows as it is now, and the picture shown before stays", () => {
  const dir = mkdtempSync(join(tmpdir(), "yc-label-"))
  const path = join(dir, "shot.svg")
  const write = (side: number) =>
    writeFileSync(path, `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}"/>`)
  try {
    write(10)
    const image = { name: "shot.svg", mediaType: "", data: null, path }
    const before = atVersion(image)
    expect(loadImage(image)?.size).toEqual({ width: 10, height: 10 })
    write(20)
    expect(loadImage(image)?.size).toEqual({ width: 20, height: 20 })
    expect(loadImage(before)?.size).toEqual({ width: 10, height: 10 })
  } finally {
    rmSync(dir, { recursive: true })
  }
})
