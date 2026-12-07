import { expect, test } from "bun:test"
import { matches, nameByPosition, parseKey } from "./keys.ts"

const key = (name: string, ctrl = false) => ({ name, ctrl, shift: false, meta: false })

test("a binding matches only its own key and modifiers", () => {
  const toggle = parseKey("ctrl+`")
  const tab = parseKey("ctrl+1")
  if (!toggle || !tab) throw new Error("bindings did not parse")
  expect(matches(toggle, key("`", true))).toBe(true)
  // A terminal without the kitty keyboard protocol sends ctrl+` as NUL, read as ctrl+space.
  expect(matches(toggle, key("space", true))).toBe(true)
  expect(matches(tab, key("1", true))).toBe(true)
  expect(matches(tab, key("1"))).toBe(false)
  expect(parseKey("hyper+x")).toBeNull()
  expect(parseKey("ctrl++")).toMatchObject({ name: "+", ctrl: true })
  expect(parseKey("ctrl+")).toBeNull()
})

test("cmd is its own modifier and a bare line feed is ctrl+j", () => {
  const paste = parseKey("cmd+v")
  const newline = parseKey("ctrl+j")
  if (!paste || !newline) throw new Error("bindings did not parse")
  expect(matches(paste, { ...key("v"), super: true })).toBe(true)
  expect(matches(paste, key("v", true))).toBe(false)
  expect(matches(newline, key("linefeed"))).toBe(true)
})

test("a key that types no Latin letter is named by its place", () => {
  const cyrillic = { name: "з", baseCode: 112 }
  const latin = { name: "q", baseCode: 97 }
  nameByPosition(cyrillic)
  nameByPosition(latin)
  expect(cyrillic.name).toBe("p")
  expect(latin.name).toBe("q")
})
