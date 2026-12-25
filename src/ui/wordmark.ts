// Rows 0-1 are the ascender, 2-6 the x-height, 7 the descender.
const GLYPHS: Record<string, string[]> = {
  y: ["....", "....", "#..#", "#..#", "#..#", "####", "...#", "####"],
  e: ["....", "....", "####", "#..#", "####", "#...", "####", "...."],
  l: ["#", "#", "#", "#", "#", "#", "#", "."],
  o: ["....", "....", "####", "#..#", "#..#", "#..#", "####", "...."],
  w: [".....", ".....", "#...#", "#...#", "#.#.#", "#.#.#", "#####", "....."],
  c: ["....", "....", "####", "#...", "#...", "#...", "####", "...."],
  d: ["...#", "...#", "####", "#..#", "#..#", "#..#", "####", "...."],
}

// A size down, for the plain terminal: row 0 is the ascender, 1-5 the x-height, and the y stays above the line.
const SMALL: Record<string, string[]> = {
  y: ["...", "#.#", "#.#", "###", "..#", "###"],
  e: ["...", "###", "#.#", "###", "#..", "###"],
  l: ["#", "#", "#", "#", "#", "#"],
  o: ["...", "###", "#.#", "#.#", "#.#", "###"],
  w: [".....", "#...#", "#...#", "#.#.#", "#.#.#", "#####"],
  c: ["...", "###", "#..", "#..", "#..", "###"],
  d: ["..#", "###", "#.#", "#.#", "#.#", "###"],
}

type Tone = 0 | 1 | 2
// Palette keys: "yellow" is L (light), a, A (deep); "code" is M (light), b, B (deep).
const TONES = { yellow: "LaA", code: "MbB" }

function draw(glyphs: Record<string, string[]>, height: number, toneOf: (y: number) => Tone): string[] {
  const rows: string[] = Array.from({ length: height }, () => "")
  "yellowcode".split("").forEach((letter, index) => {
    const glyph = glyphs[letter] ?? []
    const tones = index < 6 ? TONES.yellow : TONES.code
    rows.forEach((_, y) => {
      rows[y] += (index === 0 ? "" : ".") + (glyph[y] ?? "").replaceAll("#", tones.charAt(toneOf(y)))
    })
  })
  return rows
}

export const wordmark = () => draw(GLYPHS, 8, (y) => (y <= 2 ? 0 : y >= 5 ? 2 : 1))
export const smallWordmark = () => draw(SMALL, 6, (y) => (y <= 1 ? 0 : y >= 4 ? 2 : 1))
