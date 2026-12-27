import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { useKeyboard } from "@opentui/solid"
import { createEffect, createMemo, createSignal, Match, on, Show, Switch } from "solid-js"
import { log } from "../../log/log.ts"
import { tildePath } from "../../files.ts"
import type { ChatImage } from "../../session/types.ts"
import { theme } from "../../theme/theme.ts"
import { measures, triangles } from "../../three-d/load.ts"
import { cutPath } from "../format.ts"
import { localImageProblem } from "../markdown/images.ts"
import { createDecoded, isMesh, isVideo, loadImage, sizeText, videoSize } from "../image-label.tsx"
import { Frame, useViewPanel } from "./frame.tsx"
import { openPath } from "./open-file.ts"
import { Footer, PAD_X } from "./list-view.tsx"
import { createTurner, MeshStage } from "./mesh-stage.tsx"
import { createPlayer, VideoStage } from "./video-stage.tsx"

let viewedDir: string | undefined

export function removeViewedImages(): void {
  if (viewedDir) rmSync(viewedDir, { recursive: true, force: true })
  viewedDir = undefined
}

// False when the default app could not open it.
async function openImage(image: ChatImage): Promise<boolean> {
  try {
    let path = image.path && existsSync(image.path) ? image.path : null
    if (!path && image.data) {
      const bytes = Uint8Array.fromBase64(image.data)
      viewedDir ??= mkdtempSync(join(tmpdir(), "yellowcode-viewed-"))
      path = join(viewedDir, `${Bun.hash(bytes).toString(36)}.${/^image\/(\w+)/.exec(image.mediaType)?.[1] ?? "png"}`)
      if (!existsSync(path)) await Bun.write(path, bytes)
    }
    if (!path) {
      log.warn("image not found", image.name)
      return false
    }
    return await openPath(path)
  } catch (error) {
    log.warn("open failed", error)
  }
  return false
}

const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

function Rule(props: { width: number }) {
  return (
    <box height={1} paddingLeft={PAD_X}>
      <text wrapMode="none" fg={theme.frame}>
        {"─".repeat(Math.max(0, props.width))}
      </text>
    </box>
  )
}

export function ImageView(props: {
  images: ChatImage[]
  index: number
  onIndex: (index: number) => void
  onClose: () => void
}) {
  const [notice, setNotice] = createSignal("")
  createEffect(
    on(
      () => props.index,
      () => setNotice(""),
    ),
  )
  const panel = useViewPanel()
  const inner = () => Math.max(0, panel().width - PAD_X * 2)
  const image = () => props.images[props.index] ?? props.images[0]
  const video = () => {
    const shown = image()
    return shown && isVideo(shown) ? shown.path : null
  }
  // A player of its own for each video, so one that is left stops.
  const playing = createMemo(() => {
    const path = video()
    return path === null ? null : { path, player: createPlayer(setNotice) }
  })
  const turning = createMemo(() => {
    const shown = image()
    return shown && isMesh(shown) ? { path: shown.path, turner: createTurner(shown.path) } : null
  })
  const still = () => (video() === null && !turning() ? image() : null)
  const file = () => {
    const shown = still()
    return shown ? loadImage(shown) : null
  }
  const pixels = createDecoded(still, () => true)
  const problem = () => {
    const shown = still()
    const loaded = file()
    if (!shown || (loaded && !loaded.broken)) return null
    const local = !loaded && shown.path && !shown.data ? localImageProblem(shown.path) : null
    return local ?? "unreadable"
  }
  const several = () => props.images.length > 1
  const details = () => {
    const path = video()
    if (path !== null) {
      const meta = playing()?.player.meta()
      const bytes = videoSize(path)
      return ` ${[meta ? `${meta.width}×${meta.height}` : "", bytes === null ? "not found" : sizeText(bytes)].filter(Boolean).join(" · ")}`
    }
    const model = turning()
    if (model) {
      const mesh = model.turner.found()?.mesh
      const bytes = videoSize(model.path)
      const shape = mesh ? [measures(mesh), triangles(mesh)] : []
      return ` ${[...shape, bytes === null ? "not found" : sizeText(bytes)].join(" · ")}`
    }
    const loaded = file()
    if (!loaded) return ` ${problem() ?? "not found"}`
    const size = loaded.size ? `${loaded.size.width}×${loaded.size.height} · ` : ""
    return ` ${size}${sizeText(loaded.bytes.length)}`
  }
  const counter = () => (several() ? `${props.index + 1} / ${props.images.length}  esc` : "esc")
  const actions = () => [
    ...(video() !== null && !playing()?.player.failed()
      ? [
          { key: "space", action: playing()?.player.playing() ? "pause" : "play" },
          { key: "←→", action: "5 s back/forward" },
          { key: "m", action: "sound" },
        ]
      : []),
    ...(turning()?.turner.found()?.mesh
      ? [
          { key: "drag ←→↑↓", action: "turn" },
          { key: "+ -", action: "zoom" },
          { key: "space", action: turning()?.turner.spinning() ? "stop" : "spin" },
          { key: "r", action: "reset" },
        ]
      : []),
    ...(several() ? [{ key: turning() ? "n p" : video() === null ? "←→" : "↑↓", action: "previous/next" }] : []),
    { key: "o", action: "open" },
    { key: "esc", action: "close" },
  ]
  const actionsWidth = () =>
    actions().reduce((sum, item, index) => sum + Bun.stringWidth(`${item.key} ${item.action}`) + (index ? 3 : 0), 0)
  const path = () => {
    const shown = image()?.path
    return shown ? cutPath(tildePath(shown), Math.max(0, inner() - actionsWidth() - 2)) : ""
  }

  useKeyboard((key) => {
    key.stopPropagation()
    key.preventDefault()
    if (key.ctrl || key.meta) return
    const player = playing()?.player
    const turner = turning()?.turner
    const go = (by: number) => props.onIndex(between(props.index + by, 0, props.images.length - 1))
    if (turner && key.name === "n") go(1)
    else if (turner && key.name === "p") go(-1)
    else if (turner && key.name === "left") turner.step(-1, 0)
    else if (turner && key.name === "right") turner.step(1, 0)
    else if (turner && key.name === "up") turner.step(0, -1)
    else if (turner && key.name === "down") turner.step(0, 1)
    else if (turner && (key.sequence === "+" || key.sequence === "=")) turner.zoom(1)
    else if (turner && key.sequence === "-") turner.zoom(-1)
    else if (turner && key.name === "space") turner.spin()
    else if (turner && key.name === "r") turner.reset()
    else if (key.name === "up" || (key.name === "left" && !player)) go(-1)
    else if (key.name === "down" || (key.name === "right" && !player)) go(1)
    else if (key.name === "left") player?.step(-1)
    else if (key.name === "right") player?.step(1)
    else if (key.name === "space") player?.toggle()
    else if (key.name === "m") player?.sound()
    else if (key.name === "o") {
      const shown = image()
      if (shown) {
        setNotice("")
        void openImage(shown).then((opened) => {
          if (!opened) setNotice("Couldn't open it")
        })
      }
    } else if (key.name === "escape") props.onClose()
  })

  return (
    <Frame panel={panel()}>
      <box height={1} flexDirection="row" paddingX={PAD_X}>
        <text wrapMode="none" flexGrow={1} flexShrink={1}>
          <span style={{ fg: theme.text, bold: true }}>{image()?.name ?? ""}</span>
          <span style={{ fg: theme.panelMuted }}>{details()}</span>
        </text>
        <text wrapMode="none" flexShrink={0} fg={theme.panelMuted}>
          {counter()}
        </text>
      </box>
      <Rule width={inner()} />
      <Switch
        fallback={
          <box flexGrow={1} flexDirection="column" paddingX={PAD_X}>
            <Show when={pixels()}>{(decoded) => <image source={decoded()} fit="fit" flexGrow={1} />}</Show>
            <Show when={problem()}>
              <box flexGrow={1} justifyContent="center" alignItems="center">
                <text fg={theme.text}>This picture can't be shown here</text>
                <text fg={theme.panelMuted}>Press o to open it in your viewer.</text>
              </box>
            </Show>
          </box>
        }
      >
        <Match when={playing()} keyed>
          {(one) => <VideoStage path={one.path} player={one.player} width={inner()} />}
        </Match>
        <Match when={turning()} keyed>
          {(one) => <MeshStage turner={one.turner} />}
        </Match>
      </Switch>
      <Rule width={inner()} />
      <box height={1} flexDirection="row" paddingRight={PAD_X}>
        <Footer items={actions()} width={inner() - (notice() ? Bun.stringWidth(notice()) + 2 : 0)} />
        <box flexGrow={1} />
        <text wrapMode="none" flexShrink={0} fg={notice() ? theme.panelMuted : theme.panelFaint}>
          {notice() || path()}
        </text>
      </box>
    </Frame>
  )
}
