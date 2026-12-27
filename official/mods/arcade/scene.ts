// Draws a moment of the game: the sky and the hills in shades of the theme, the cat and what it meets in their own
// colors.
import { CAT_X, ducking, type Game, scoreOf } from "./game.ts"
import { type Canvas, createCanvas, hex, type Ink, ink, mix, type Rgb, type Sprite, sprite } from "./pixels.ts"
import { type Art, BIRD, CACTI, CLOUDS, CUCUMBER, DUCK, MOON, RUN, SIT, STAND } from "./sprites.ts"

const GROUND = 9
// How high the scene is in the pictures' pixels; the pane's height decides how large one of those is.
const HEIGHT = 92
const NIGHT_EVERY = 700
const DUSK_POINTS = 25
const LOOP = 640

const CAT = {
  K: "#3A2618",
  Y: "#FFD23F",
  D: "#E6A51E",
  L: "#FFE88F",
  C: "#FFF3CF",
  P: "#F59C9C",
  E: "#2E1F16",
  W: "#FFFFFF",
}
const PLANT = { N: "#17352A", G: "#4DB36B", H: "#8BDD8F", h: "#6CCB7E", S: "#2F8755", F: "#F59C9C", f: "#FFE88F" }
const FEATHERS = {
  n: "#26304A",
  b: "#7FA3E0",
  d: "#5577BE",
  l: "#E8EEFA",
  o: "#F5A742",
  w: "#FFFFFF",
}
const inks = (colors: Record<string, string>) =>
  Object.fromEntries(Object.entries(colors).map(([key, value]) => [key, ink(hex(value))]))

// The letters of GAME OVER, five by seven.
const LETTERS: Record<string, Art> = {
  G: [".###.", "#...#", "#....", "#.###", "#...#", "#...#", ".###."],
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  V: ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
}
const words = (text: string): Art =>
  Array.from({ length: 7 }, (_, y) =>
    text
      .split("")
      .map((letter) => LETTERS[letter]?.[y] ?? ".....")
      .join(".."),
  )

// The same number for the same place each time, from 0 to 1.
const chance = (place: number) => {
  const value = Math.sin(place * 127.1 + 11.7) * 43758.5453
  return value - Math.floor(value)
}
const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

// The outline of far hills with flat tops, and of near dunes: a height for each column, which repeat after LOOP.
const mesas = Array.from({ length: LOOP }, () => 5)
for (let hill = 0; hill < 7; hill++) {
  const middle = (hill + 0.2 + chance(hill) * 0.6) * (LOOP / 7)
  const half = 16 + chance(hill + 20) * 20
  const top = 15 + Math.round(chance(hill + 40) * 13)
  for (let x = 0; x < LOOP; x++) {
    const away = Math.min(Math.abs(x - middle), LOOP - Math.abs(x - middle))
    const slope = away < half ? top : top - Math.floor((away - half) / 3) * 4
    mesas[x] = Math.max(mesas[x] ?? 0, slope)
  }
}
const turn = (Math.PI * 2) / LOOP
const dunes = Array.from({ length: LOOP }, (_, x) =>
  Math.round(6 + 3 * Math.sin(x * turn * 5) + 2 * Math.sin(x * turn * 11 + 2)),
)

// An X for each eye, on the cat that ran into something.
function dazed(art: Art): Art {
  const y = art.findIndex((row) => row.includes("W"))
  const x = art[y]?.indexOf("W") ?? 0
  return art.map((row, at) => {
    const cross = ["K.K", ".K.", "K.K"][at - y + 1]
    if (!cross) return row
    return row.slice(0, x) + cross.replaceAll(".", "Y") + row.slice(x + 3)
  })
}

// The theme's colors a scene is drawn in. Without a background of the theme's own the terminal's shows through.
export type Shades = { background: Rgb | null; text: Rgb; accent: Rgb }

export function createScene(width: number, height: number, shades: Shades) {
  const canvas: Canvas = createCanvas(width, height)
  const scale = Math.max(1, Math.round(height / HEIGHT))
  const ground = height - GROUND * scale
  const { background, text, accent } = shades
  const tint = (amount: number, to = text): Ink =>
    background ? ink(mix(background, to, amount)) : ink(to, Math.round(amount * 255))
  const sky = background ? ink(background) : 0
  const cat = inks(CAT)
  const plant = inks(PLANT)
  const feathers = inks(FEATHERS)
  const run = RUN.map((art) => sprite(art, cat))
  const sit = SIT.map((art) => sprite(art, cat))
  const crouch = sprite(DUCK, cat)
  const hurt = sprite(dazed(STAND), cat)
  const birds = BIRD.map((art) => sprite(art, feathers))
  const plants = new Map<Art, Sprite>([...CACTI, CUCUMBER].map((art) => [art, sprite(art, plant)]))
  const clouds = CLOUDS.map((art) => sprite(art, { "1": tint(0.2), "2": tint(0.13) }))
  const over = sprite(words("GAME OVER"), { "#": tint(0.85) })
  const star = sprite([".#.", "###", ".#."], { "#": cat["Y"] ?? 0 })
  const glow = [0.09, 0.065, 0.045, 0.025, 0.012].map((amount) => tint(amount, accent))
  const far = tint(0.07)
  const near = tint(0.115)
  const soil = tint(0.05)
  const line = tint(0.5)
  const stones = tint(0.24)
  const dust = tint(0.34)

  const wide = Math.ceil(width / scale)
  const stand = (picture: Sprite | undefined, x: number, bottom: number) => {
    if (picture) canvas.draw(picture, x * scale, ground - (picture.height - 1 + bottom) * scale, scale)
  }
  const hills = (heights: readonly number[], color: Ink, passed: number) => {
    const first = Math.floor(passed)
    for (let x = 0; x <= wide;) {
      const high = heights[(first + x) % LOOP] ?? 0
      let end = x + 1
      while (end <= wide && heights[(first + end) % LOOP] === high) end++
      canvas.rect((first + x - passed) * scale, ground - high * scale, (end - x) * scale, high * scale, color)
      x = end
    }
  }

  function night(amount: number): void {
    if (amount <= 0) return
    for (let place = 0; place < wide / 9; place++) {
      const x = (place + chance(place)) * 9
      const y = chance(place + 300) * (ground / scale - 34)
      const size = chance(place + 600) < 0.2 ? 2 : 1
      canvas.rect(x * scale, y * scale, size * scale, size * scale, tint(amount * (0.25 + chance(place + 900) * 0.4)))
    }
    const moon = sprite(MOON, { "3": tint(amount * 0.8), "4": tint(amount * 0.62) })
    canvas.draw(moon, width - 52 * scale, (6 + (1 - amount) * 20) * scale, scale)
  }

  // `clock` moves what lives while the game stands still.
  function draw(game: Game, clock: number): Canvas {
    canvas.fill(sky)
    glow.forEach((color, band) => canvas.rect(0, ground - (band + 1) * 9 * scale, width, 9 * scale, color))
    const cycle = scoreOf(game) % (NIGHT_EVERY * 2)
    night(
      between((cycle - NIGHT_EVERY) / DUSK_POINTS, 0, 1) - between((cycle - 2 * NIGHT_EVERY) / DUSK_POINTS + 1, 0, 1),
    )

    const drift = game.distance * 0.06 + clock * 1.5
    for (let place = Math.floor(drift / 95) - 1; place * 95 - drift < wide; place++) {
      const cloud = clouds[chance(place) < 0.6 ? 0 : 1]
      const x = place * 95 - drift + chance(place + 50) * 50
      if (cloud) canvas.draw(cloud, x * scale, (5 + chance(place + 70) * 20) * scale, scale)
    }
    hills(mesas, far, (game.distance * 0.12) % LOOP)
    hills(dunes, near, (game.distance * 0.35) % LOOP)

    canvas.rect(0, ground, width, height - ground, soil)
    canvas.rect(0, ground, width, scale, line)
    const first = Math.floor(game.distance)
    for (let x = 0; x <= wide; x++) {
      const place = first + x
      const kind = chance(place)
      if (kind > 0.085) continue
      const row = 2 + Math.floor(chance(place + 0.5) * (GROUND - 3))
      const long = 1 + Math.floor(chance(place + 0.25) * 4)
      canvas.rect((place - game.distance) * scale, ground + row * scale, long * scale, scale, stones)
    }

    for (const one of game.obstacles)
      stand(
        one.bird ? birds[[0, 1, 2, 3, 4, 3, 2, 1][Math.floor(game.time * 14) % 8] ?? 0] : plants.get(one.art),
        one.x,
        one.bottom,
      )

    const since = game.landed ? game.time - game.landed.time : 1
    if (game.landed && since < 0.35)
      for (let puff = 0; puff < 5; puff++) {
        const size = Math.max(1, Math.round((1 - since / 0.35) * (2 + chance(puff))))
        const x = CAT_X + 12 + puff * 6 - (game.distance - game.landed.distance) * 0.55 + (puff - 2) * since * 24
        canvas.rect(
          x * scale,
          ground - (size + since * 16 * chance(puff + 5)) * scale,
          size * scale,
          size * scale,
          dust,
        )
      }

    if (game.phase === "over") {
      stand(hurt, CAT_X + 6, game.height)
      for (let at = 0; at < 3; at++) {
        const angle = clock * 3 + (at * Math.PI * 2) / 3
        const x = CAT_X + 34 + Math.cos(angle) * 11
        canvas.draw(star, x * scale, ground - (game.height + 27 + Math.sin(angle) * 3) * scale, scale)
      }
      canvas.draw(over, ((wide - over.width) / 2) * scale, 14 * scale, scale)
    } else if (game.jumping) stand(run[game.climb > 0 ? 3 : 4], CAT_X, game.height)
    else if (game.phase !== "running") {
      const blinks = clock % 3.4 < 0.14
      stand(sit[(clock % 2.4 < 1.2 ? 0 : 2) + (blinks ? 1 : 0)], CAT_X + 6, 0)
    } else if (ducking(game)) stand(crouch, CAT_X, Math.floor(game.distance / 14) % 2 ? 0 : -1)
    else stand(run[Math.floor(game.distance / 8) % run.length], CAT_X, 0)
    return canvas
  }

  return { draw, columns: wide }
}
export type Scene = ReturnType<typeof createScene>
