import { expect, test } from "bun:test"
import { CAT_X, duck, type Game, go, jump, JUMP_TIME, newGame, step } from "../../official/mods/arcade/game.ts"

const FRAME = 0.016

// The same numbers for the same seed.
function numbers(seed: number) {
  let state = seed
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return state / 2_147_483_648
  }
}

// Plays with each jump `late` seconds after the best moment, and tells for how long the cat ran.
function play(seed: number, width: number, late: number): number {
  const random = numbers(seed)
  let game: Game = go(newGame())
  while (game.time < 120 && game.phase === "running") {
    const next = game.obstacles.find((one) => one.x + (one.art[0]?.length ?? 0) > CAT_X + 13)
    if (next) {
      // From now until its middle is over the cat's.
      const meet = (next.x + (next.art[0]?.length ?? 0) / 2 - CAT_X - 25.5) / game.speed
      const under = next.bird && next.bottom > 0
      if (under && meet < 0.3) game = duck(game)
      if (!under && meet <= JUMP_TIME / 2 - late) game = jump(game)
    }
    game = step(game, FRAME, width, random)
  }
  return game.time
}

test("the cat can get past everything the game puts in its way, also when it jumps a little early or late", () => {
  for (const late of [-0.04, 0, 0.04])
    for (let seed = 1; seed <= 60; seed++)
      expect([seed, late, play(seed, 290, late) >= 120]).toEqual([seed, late, true])
})
