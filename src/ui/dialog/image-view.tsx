import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { useKeyboard } from "@opentui/solid"
import { createEffect, createMemo, createSignal, on, Show } from "solid-js"
import { log } from "../../log/log.ts"
import { tildePath } from "../../files.ts"
import type { ChatImage } from "../../session/types.ts"
import { theme } from "../../theme/theme.ts"
import { cutPath } from "../format.ts"
import { createDecoded, isVideo, loadImage, sizeText, videoSize } from "../image-label.tsx"
import { Frame, useViewPanel } from "./frame.tsx"
import { openPath } from "./open-file.ts"
import { Footer, PAD_X } from "./list-view.tsx"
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
  const file = () => {
    const shown = image()
    return shown ? loadImage(shown) : null
  }
  const pixels = createDecoded(image, () => true)
  const several = () => props.images.length > 1
  const details = () => {
    const path = video()
    if (path !== null) {
      const meta = playing()?.player.meta()
      const bytes = videoSize(path)
      return ` ${[meta ? `${meta.width}×${meta.height}` : "", bytes === null ? "not found" : sizeText(bytes)].filter(Boolean).join(" · ")}`
    }
    const loaded = file()
    if (!loaded) return " not found"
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
    ...(several() ? [{ key: video() === null ? "←→" : "↑↓", action: "previous/next" }] : []),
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
    if (key.name === "up" || (key.name === "left" && !player)) props.onIndex(Math.max(0, props.index - 1))
    else if (key.name === "down" || (key.name === "right" && !player))
      props.onIndex(Math.min(props.images.length - 1, props.index + 1))
    else if (key.name === "left") player?.step(-1)
    else if (key.name === "right") player?.step(1)
    else if (key.name === "space") player?.toggle()
    else if (key.name === "m") player?.sound()
    else if (key.name === "o") {
      const shown = image()
      if (shown) {
        setNotice("")
        void openImage(shown).then((opened) => {
          if (!opened) setNotice("Could not open it")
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
      <Show
        when={playing()}
        keyed
        fallback={
          <box flexGrow={1} flexDirection="column" paddingX={PAD_X}>
            <Show when={pixels()}>{(decoded) => <image source={decoded()} fit="fit" flexGrow={1} />}</Show>
          </box>
        }
      >
        {(one) => <VideoStage path={one.path} player={one.player} width={inner()} />}
      </Show>
      <Rule width={inner()} />
      <box height={1} flexDirection="row" paddingRight={PAD_X}>
        <Footer items={actions()} width={inner()} />
        <box flexGrow={1} />
        <text wrapMode="none" flexShrink={0} fg={notice() ? theme.panelMuted : theme.panelFaint}>
          {notice() || path()}
        </text>
      </box>
    </Frame>
  )
}
