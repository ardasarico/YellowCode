// The cat as an actor: each mood is a script of poses it plays for as long as the mood lasts, with the steps between two
// poses that a cat would take.
import type { Inks, Layer } from "./pixels.ts"
import { type Art, BAT, CROUCH, GROOM, LIE, LOOK, REACH, SIT, SLEEP, STAND, STRETCH, WALK, YAWN } from "./sprites.ts"

export type Mood = "idle" | "working" | "asking" | "worried" | "happy" | "sad" | "asleep"

// For a terminal that draws no images.
export const FACES: Record<Mood, string> = {
  idle: "=^.^=",
  working: "=^o.o^=",
  asking: "=^O.O^= !",
  worried: "=^o.O^=",
  happy: "=^‿^= ♥",
  sad: "=;.;=",
  asleep: "=-.-= z",
}

// The room the cat and what floats beside it take, over the line it stands on. The cat fills its right side.
export const ROOM = { width: 47, height: 25 }
const CAT_WIDTH = 38
const HOME = ROOM.width - CAT_WIDTH

// The colors of what floats around it; the cat's own come from its coat.
export const THINGS: Inks = {
  R: [0xf2, 0x6d, 0x7d],
  r: [0xff, 0xb3, 0xba],
  O: [0xff, 0xa9, 0x4d],
  G: [0x7a, 0x84, 0x99],
  g: [0x9a, 0xa5, 0xba],
  B: [0x6f, 0xb1, 0xf2],
  Z: [0x9a, 0xa5, 0xba],
}
const HEART: Art = [".R.R.", "RrRRR", "RRRRR", ".RRR.", "..R.."]
const CALL: Art = ["OOO", "OOO", "OOO", "OOO", ".O.", "...", "OOO", "OOO"]
const BIG_Z: Art = ["ZZZZZ", "...Z.", "..Z..", ".Z...", "ZZZZZ"]
const SMALL_Z: Art = ["ZZZZ", "..Z.", ".Z..", "ZZZZ"]
const RAIN_CLOUD: Art = ["....ggg......", "..ggGGGgg....", ".gGGGGGGGgg..", "gGGGGGGGGGGg.", ".GGGGGGGGGGGG"]
const DROP: Art = ["B", "B"]

const WALK_SPEED = 13
// Between two of the frames of a walk, in pixels walked.
const STRIDE = 1.6

type Pose = "sit" | "up" | "down"
type Step = {
  pose: Pose
  seconds: number
  // The picture by the seconds since the step began.
  art: (time: number) => Art | undefined
  // Walks there instead of staying for `seconds`; 0 is home, and to the left is below 0.
  to?: number
}
type Script = Generator<Step, never>

const between = (low: number, high: number) => low + Math.random() * (high - low)
const flip = (frames: readonly Art[], seconds: number) => (time: number) =>
  frames[Math.floor(time / seconds) % frames.length]
const hold = (art: Art | undefined) => () => art

// Sits with a tail that turns every `sway` seconds, and blinks now and then, sometimes twice.
function sit(seconds: number, sway: number): Step {
  const blinks = Array.from({ length: Math.ceil(seconds / 3) }, (_, at) => at * 3 + between(0.6, 2.6))
  const twice = Math.random() < 0.3
  const shut = (time: number) =>
    blinks.some((at) => (time > at && time < at + 0.13) || (twice && time > at + 0.26 && time < at + 0.38))
  return { pose: "sit", seconds, art: (time) => SIT[(time % (sway * 2) < sway ? 0 : 2) + (shut(time) ? 1 : 0)] }
}
const look = (seconds: number): Step => ({
  pose: "sit",
  seconds,
  art: (time) => LOOK[time > seconds / 2 && time < seconds / 2 + 0.13 ? 1 : 0],
})
const stand = (seconds: number): Step => ({ pose: "up", seconds, art: flip(STAND, 0.35) })
const walk = (to: number): Step => ({ pose: "up", seconds: 0, art: hold(WALK[0]), to })
const yawn: Step = { pose: "sit", seconds: 1.3, art: (time) => YAWN[time > 0.3 && time < 1 ? 1 : 0] }
const groom = (): Step => ({ pose: "sit", seconds: between(1.8, 3), art: flip(GROOM, 0.28) })
const stretch: Step = { pose: "up", seconds: 0.95, art: hold(STRETCH) }

// A walk along the line and, after a while there, back home.
function* stroll(reach: number): Generator<Step, void> {
  if (reach < 12) return
  yield stand(0.25)
  yield walk(-between(12, reach))
  yield sit(between(4, 8), 1.4)
  yield stand(0.3)
  yield walk(0)
}

const SCRIPTS: Record<Mood, (reach: number) => Script> = {
  *idle(reach) {
    for (;;) {
      yield sit(between(4, 9), 1.6)
      const next = Math.random()
      if (next < 0.35) yield groom()
      else if (next < 0.5) yield yawn
      else if (next < 0.75) yield look(between(1.4, 2.6))
      else yield* stroll(reach)
    }
  },
  // It follows the work, up on its feet when that takes long.
  *working(reach) {
    for (;;) {
      yield sit(between(3, 6), 0.7)
      yield look(between(1.2, 2.4))
      if (Math.random() < 0.22) yield* stroll(reach)
    }
  },
  *asking() {
    for (;;) {
      yield { pose: "sit", seconds: 0.09, art: hold(BAT[1]) }
      yield { pose: "sit", seconds: 0.09, art: hold(BAT[0]) }
      yield {
        pose: "sit",
        seconds: 1.5,
        art: flip(
          [REACH[0], REACH[1]].flatMap((art) => (art ? [art] : [])),
          0.19,
        ),
      }
      yield { pose: "sit", seconds: 1.1, art: hold(REACH[1]) }
      yield { pose: "sit", seconds: 0.09, art: hold(BAT[0]) }
    }
  },
  *worried() {
    for (;;) yield { pose: "up", seconds: 2, art: flip(CROUCH, 0.45) }
  },
  *happy() {
    yield stretch
    for (;;) yield { pose: "sit", seconds: 4, art: (time) => SIT[time % 1.2 < 0.6 ? 1 : 3] }
  },
  *sad() {
    for (;;) yield { pose: "down", seconds: 4.2, art: (time) => LIE[time > 3.95 ? 1 : 0] }
  },
  *asleep() {
    yield yawn
    yield { pose: "down", seconds: 1.2, art: hold(LIE[0]) }
    yield { pose: "down", seconds: 0.7, art: hold(LIE[1]) }
    for (;;) {
      yield { pose: "down", seconds: between(8, 14), art: (time) => SLEEP[time % 3.2 < 1.6 ? 0 : 1] }
      // An ear twitches.
      yield { pose: "down", seconds: 0.14, art: hold(SLEEP[2]) }
    }
  },
}

// How a cat gets from one pose into another.
function bridge(from: Pose, to: Pose, slept: boolean): Step[] {
  if (from === to) return []
  if (from === "down") return [{ pose: "down", seconds: 0.18, art: hold(LIE[0]) }, ...(slept ? [yawn, stretch] : [])]
  if (to === "down") return [{ pose: "down", seconds: 0.25, art: hold(LIE[0]) }]
  return [{ pose: "up", seconds: 0.12, art: hold(STAND[0]) }]
}

// Something that comes up beside the cat and fades.
type Float = { art: Art; x: number; y: number; rise: number; drift: number; age: number; life: number }

export function createActor() {
  let mood: Mood = "idle"
  let script: Script | null = null
  let queue: Step[] = []
  let step: Step | null = null
  // In this step, in this mood, and until the next heart or z.
  let time = 0
  let since = 0
  let due = 0
  let x = 0
  let facing: "left" | "right" = "left"
  let floats: Float[] = []

  const next = (reach: number) => {
    const pose = step?.pose ?? "sit"
    if (queue.length === 0) {
      script ??= SCRIPTS[mood](reach)
      const coming = script.next().value
      queue = [...bridge(pose, coming.pose, false), coming]
    }
    step = queue.shift() ?? null
    time = 0
    // Toward where it goes, and otherwise toward the chat.
    facing = step?.to !== undefined && step.to > x ? "right" : "left"
  }

  function change(to: Mood, reach: number): void {
    const slept = mood === "asleep" && since > 6
    const pose = step?.pose ?? "sit"
    mood = to
    since = 0
    due = to === "happy" ? 0.9 : to === "asleep" ? 3.4 : 0
    script = SCRIPTS[to](reach)
    const first = script.next().value
    // What needs the user at once gets no yawn before it.
    queue = [...bridge(pose, first.pose, slept && to !== "asking"), first]
    next(reach)
  }

  function emit(): void {
    if (mood === "happy" && since < 7) {
      floats.push({
        art: HEART,
        x: x + between(0, 6),
        y: 13,
        rise: between(6, 8),
        drift: between(0.6, 1.4),
        age: 0,
        life: 1.7,
      })
      due = between(0.55, 0.95)
    } else if (mood === "asleep") {
      const small = floats.at(-1)?.art !== SMALL_Z
      floats.push({ art: small ? SMALL_Z : BIG_Z, x: x + 7, y: 14, rise: 5, drift: -1.6, age: 0, life: 2.9 })
      due = 1.6
    } else due = 1
  }

  // `reach` is how far from home it may walk. Gives what to draw after so many seconds more.
  function act(to: Mood, seconds: number, reach: number): Layer[] {
    if (to !== mood || step === null) change(to, reach)
    time += seconds
    since += seconds
    due -= seconds
    if (step?.to !== undefined) {
      const rest = step.to - x
      const pace = Math.min(Math.abs(rest), WALK_SPEED * seconds)
      x += Math.sign(rest) * pace
      if (Math.abs(step.to - x) < 0.01) next(reach)
    } else if (step && time >= step.seconds) next(reach)
    x = Math.max(x, -reach)
    if (due <= 0) emit()
    floats = floats.map((one) => ({ ...one, age: one.age + seconds })).filter((one) => one.age < one.life)

    const art = (step?.to === undefined ? step?.art(time) : WALK[Math.floor(Math.abs(x) / STRIDE) % WALK.length]) ?? []
    const layers: Layer[] = [{ art, x: HOME + x, y: ROOM.height - art.length, mirror: facing === "left" }]
    for (const one of floats) {
      const part = one.age / one.life
      const alpha = Math.min(1, one.age * 6, (1 - part) * 2.5)
      const sway = Math.sin(one.age * 3.2) * one.drift
      layers.push({ art: one.art, x: one.x + sway, y: one.y - one.rise * one.age, alpha, own: true })
    }
    if (mood === "asking") {
      // It drops in, and hops with each round of waves.
      const hop = Math.abs(Math.sin(Math.min(1, (since % 2.9) / 0.45) * Math.PI)) * 2.5
      layers.push({ art: CALL, x: x + 3, y: 6 - hop, alpha: Math.min(1, since * 6), own: true })
    }
    if (mood === "sad") {
      const alpha = Math.min(1, since * 1.5)
      const drift = Math.sin(since * 0.9) * 1.2
      layers.push({ art: RAIN_CLOUD, x: x + 14 + drift, y: 1, alpha, own: true })
      for (let drop = 0; drop < 4; drop++) {
        const fall = (since * 1.5 + drop * 0.37) % 1
        layers.push({
          art: DROP,
          x: x + 16 + drift + ((drop * 3) % 11),
          y: 6 + fall * 7,
          alpha: alpha * Math.min(1, (1 - fall) * 3),
          own: true,
        })
      }
    }
    return layers
  }

  return { act }
}

const STILL: Record<Mood, Art | undefined> = {
  idle: SIT[0],
  working: LOOK[0],
  asking: REACH[1],
  worried: CROUCH[0],
  happy: SIT[1],
  sad: LIE[0],
  asleep: SLEEP[0],
}
const BESIDE: Partial<Record<Mood, Layer>> = {
  asking: { art: CALL, x: 3, y: 6, own: true },
  happy: { art: HEART, x: 3, y: 7, own: true },
  sad: { art: RAIN_CLOUD, x: 14, y: 1, own: true },
  asleep: { art: BIG_Z, x: 3, y: 7, own: true },
}
// The mood as one picture, for a cat that keeps still.
export function still(mood: Mood): Layer[] {
  const art = STILL[mood] ?? []
  const beside = BESIDE[mood]
  return [{ art, x: HOME, y: ROOM.height - art.length, mirror: true }, ...(beside ? [beside] : [])]
}
