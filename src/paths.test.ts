import { expect, test } from "bun:test"
import { projectFolder, sessionsDir, yellowcodeHome } from "./paths.ts"

test("the folder and the sessions folder resolve from YELLOWCODE_HOME", () => {
  expect(yellowcodeHome({}, "/home/u")).toBe("/home/u/.yellowcode")
  expect(yellowcodeHome({ YELLOWCODE_HOME: "" }, "/home/u")).toBe("/home/u/.yellowcode")
  expect(yellowcodeHome({ YELLOWCODE_HOME: "relative" }, "/home/u")).toBe("/home/u/.yellowcode")
  expect(yellowcodeHome({ YELLOWCODE_HOME: "/data/yc" }, "/home/u")).toBe("/data/yc")
  expect(sessionsDir({}, "/home/u")).toBe("/home/u/.yellowcode/sessions")
  const long = sessionsDir({ YELLOWCODE_HOME: `/data/${"long/".repeat(20)}yc` }, "/home/u")
  expect(long).toMatch(/^\/tmp\/yellowcode-\d+-[0-9a-f]{12}$/)
  expect(sessionsDir({ YELLOWCODE_HOME: `/data/${"long/".repeat(20)}yc` }, "/home/u")).toBe(long)
})

test("no two projects get the same folder, and its name can be read", () => {
  const paths = ["/w/my-app", "/w/my_app", "/w/my/app", "/v/my-app", "/w/项目", "/w/工程", "/w/...", "/w/.config"]
  const names = paths.map(projectFolder)
  expect(new Set(names).size).toBe(paths.length)
  expect(names[0]).toMatch(/^my-app-[0-9a-f]{12}$/)
  expect(names[4]).toMatch(/^项目-[0-9a-f]{12}$/)
  // Any of them is a folder's name: no hidden one, and none too long.
  expect(names.every((name) => /^[\p{L}\p{N}]/u.test(name))).toBe(true)
  expect(Buffer.byteLength(projectFolder(`/w/${"项".repeat(80)}`))).toBeLessThan(255)
})
