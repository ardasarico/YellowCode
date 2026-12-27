// The run itself, with no screen: distances are in the pictures' own pixels, times in seconds, and heights count up
// from the ground.
import { type Art, BIRD, CACTI, CUCUMBER } from "./sprites.ts"

export const CAT_X = 12
const CAT_WIDTH = 43
const JUMP_HEIGHT = 42
export const JUMP_TIME = 0.62
const GRAVITY = (8 * JUMP_HEIGHT) / JUMP_TIME ** 2
const JUMP_SPEED = (4 * JUMP_HEIGHT) / JUMP_TIME
const DIVE_SPEED = 420

const START_SPEED = 150
const TOP_SPEED = 330
const SPEED_UP = 2.2
const PIXELS_A_POINT = 15

// A terminal tells of a key going down and not of it coming up, so a duck lasts this long and a held key renews it.
const DUCK_TIME = 0.55
// What is left of a jump over an obstacle, at least; an obstacle that leaves less waits for a higher speed.
const SPARE_TIME = 0.12
// From the landing to the next obstacle, at least.
const REST_TIME = 0.38
const BIRDS_FROM = 200
const LOW_BIRD = -1
const DUCK_BIRD = 10
const HIGH_BIRD = 34

export type Obstacle = { x: number; bottom: number; art: Art; bird: boolean }
export type Phase = "ready" | "running" | "paused" | "over"
export type Game = {
  phase: Phase
  time: number
  // How far the cat has run.
  distance: number
  speed: number
  height: number
  // Upward, 0 on the ground.
  climb: number
  jumping: boolean
  duckUntil: number
  // When and where the cat last came down.
  landed: { time: number; distance: number } | null
  obstacles: Obstacle[]
  // The distance at which the next obstacle comes in.
  nextAt: number
}

export const newGame = (): Game => ({
  phase: "ready",
  time: 0,
  distance: 0,
  speed: START_SPEED,
  height: 0,
  climb: 0,
  jumping: false,
  duckUntil: 0,
  landed: null,
  obstacles: [],
  nextAt: 130,
})

export const scoreOf = (game: Game) => Math.floor(game.distance / PIXELS_A_POINT)
export const ducking = (game: Game) => !game.jumping && game.duckUntil > game.time

type Box = { left: number; right: number; bottom: number; top: number }
const widthOf = (art: Art) => art[0]?.length ?? 0

// The boxes are smaller than the pictures, so that a tail, an ear or a wing tip does not end a run.
const catBox = (game: Game): Box => ({
  left: CAT_X + 13,
  right: CAT_X + 38,
  bottom: game.height + 3,
  top: game.height + (ducking(game) ? 11 : 17),
})
const boxOf = ({ x, bottom, art, bird }: Obstacle): Box =>
  bird
    ? { left: x + 3, right: x + 22, bottom: bottom + 5, top: bottom + 13 }
    : { left: x + 2, right: x + widthOf(art) - 2, bottom, top: bottom + art.length - 2 }
const touch = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.bottom < b.top && b.bottom < a.top

// Whether a jump at this speed is above the obstacle for long enough to pass it.
function canJump(obstacle: Obstacle, speed: number): boolean {
  const box = boxOf(obstacle)
  const cat = catBox(newGame())
  const over = box.top - cat.bottom
  if (over >= JUMP_HEIGHT) return false
  const above = Math.sqrt(1 - over / JUMP_HEIGHT) * JUMP_TIME
  return (cat.right - cat.left + box.right - box.left) / speed + SPARE_TIME <= above
}

function newObstacle(game: Game, x: number, random: () => number): Obstacle {
  const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)]
  const birds = scoreOf(game) >= BIRDS_FROM && random() < 0.28
  const plants = random() < 0.15 ? [CUCUMBER] : CACTI
  const choice = birds
    ? [LOW_BIRD, DUCK_BIRD, HIGH_BIRD].map((bottom) => ({ x, bottom, art: BIRD[2] ?? [], bird: true }))
    : plants.map((art) => ({ x, bottom: 0, art, bird: false }))
  const fair = choice.filter((one) => one.bottom >= DUCK_BIRD || canJump(one, game.speed))
  return pick(fair) ?? { x, bottom: 0, art: CUCUMBER, bird: false }
}

export function step(game: Game, seconds: number, width: number, random: () => number = Math.random): Game {
  if (game.phase !== "running") return game
  const time = game.time + seconds
  const speed = Math.min(TOP_SPEED, game.speed + SPEED_UP * seconds)
  const moved = speed * seconds
  const next: Game = { ...game, time, speed, distance: game.distance + moved }
  if (game.jumping) {
    next.height = game.height + game.climb * seconds - (GRAVITY * seconds ** 2) / 2
    next.climb = game.climb - GRAVITY * seconds
    if (next.height <= 0)
      Object.assign(next, { height: 0, climb: 0, jumping: false, landed: { time, distance: next.distance } })
  }
  next.obstacles = game.obstacles
    .map((one) => ({ ...one, x: one.x - moved }))
    .filter((one) => one.x + widthOf(one.art) > 0)
  if (next.distance >= game.nextAt) {
    const obstacle = newObstacle(next, width, random)
    next.obstacles.push(obstacle)
    const least = widthOf(obstacle.art) + speed * (JUMP_TIME + REST_TIME)
    next.nextAt = next.distance + least * (1 + random() * 0.9)
  }
  const cat = catBox(next)
  if (next.obstacles.some((one) => touch(cat, boxOf(one)))) next.phase = "over"
  return next
}

export function jump(game: Game): Game {
  if (game.phase !== "running" || game.jumping) return game
  return { ...game, jumping: true, climb: JUMP_SPEED, duckUntil: 0 }
}

// In the air it brings the cat down at once, and the cat lands ducking.
export function duck(game: Game): Game {
  if (game.phase !== "running") return game
  const climb = game.jumping ? Math.min(game.climb, -DIVE_SPEED) : 0
  return { ...game, climb, duckUntil: game.time + DUCK_TIME }
}

// Starts a run or goes on with one. What the cat was about to meet is gone then, as the game may have stopped by itself.
export function go(game: Game): Game {
  if (game.phase === "running") return game
  if (game.phase === "over") return { ...newGame(), phase: "running" }
  const near = CAT_X + CAT_WIDTH + game.speed * REST_TIME
  return { ...game, phase: "running", obstacles: game.obstacles.filter((one) => one.x > near) }
}
export const pause = (game: Game): Game => (game.phase === "running" ? { ...game, phase: "paused" } : game)
