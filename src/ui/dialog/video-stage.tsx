import type { MouseEvent, VideoRenderable } from "@opentui/core"
import { createSignal, onMount, Show } from "solid-js"
import { log } from "../../log/log.ts"
import { theme } from "../../theme/theme.ts"
import { animated } from "../ticker.ts"
import { PAD_X } from "./list-view.tsx"

const STEP_S = 5

type Meta = { width: number; height: number; duration: number; hasAudio: boolean }

const clock = (seconds: number) => {
  const whole = Math.floor(seconds)
  const [hours, minutes, rest] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
  const tail = String(rest).padStart(2, "0")
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${tail}` : `${minutes}:${tail}`
}

// The player's state and controls. It starts silent, and opens no sound device until the sound is first turned on.
export function createPlayer(onNotice: (text: string) => void) {
  let video: VideoRenderable | undefined
  const [meta, setMeta] = createSignal<Meta | null>(null)
  const [second, setSecond] = createSignal(0)
  const [playing, setPlaying] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [audio, setAudio] = createSignal(false)
  const [muted, setMuted] = createSignal(true)
  // Where to go on after the file is opened again with its sound.
  let resumeAt = 0

  const seek = (to: number) => {
    const known = meta()
    if (!video || !known) return
    video.seek(Math.min(Math.max(0, to), Math.max(0, known.duration - 0.1)))
  }
  return {
    meta,
    second,
    playing,
    failed,
    audio,
    muted,
    seek,
    toggle: () => {
      if (!video || !meta()) return
      if (video.ended) video.seek(0)
      video.toggle()
    },
    step: (direction: -1 | 1) => seek((video?.currentTime ?? 0) + direction * STEP_S),
    sound: () => {
      const known = meta()
      if (!known) return
      if (!known.hasAudio) return onNotice("This video has no sound")
      setMuted((now) => !now)
      if (audio()) return
      resumeAt = video?.currentTime ?? 0
      setAudio(true)
    },
    attach: (element: VideoRenderable) => {
      video = element
    },
    events: {
      onReady: (found: Meta) => {
        setMeta(found)
        setFailed(false)
        if (resumeAt > 0) seek(resumeAt)
        resumeAt = 0
      },
      onError: (error: Error) => {
        log.warn("video could not be played", error.message)
        // Without a sound device the file does not open with its sound; it goes on without, where it was.
        if (audio()) {
          setAudio(false)
          setMuted(true)
          onNotice("The sound could not be turned on")
          if (!video?.ready) video?.play()
          return
        }
        setPlaying(false)
        setFailed(true)
      },
      onPlay: () => setPlaying(true),
      onPause: () => setPlaying(false),
      onEnd: () => setPlaying(false),
      onTimeUpdate: (time: number) => setSecond(Math.floor(time)),
    },
  }
}

export type Player = ReturnType<typeof createPlayer>

export function VideoStage(props: { path: string; player: Player; width: number }) {
  // A new source may tell what it is before the element is handed over, so it is set after.
  const [source, setSource] = createSignal<string>()
  onMount(() => setSource(props.path))
  const duration = () => props.player.meta()?.duration ?? 0
  const left = () => ` ${props.player.playing() ? "▶" : "‖"} ${clock(props.player.second())} `
  const right = () =>
    ` ${clock(duration())}${props.player.meta()?.hasAudio ? (props.player.muted() ? "  sound off" : "  sound on") : ""}`
  const bar = () => Math.max(0, props.width - Bun.stringWidth(left()) - Bun.stringWidth(right()))
  const filled = () => (duration() > 0 ? Math.min(bar(), Math.round((props.player.second() / duration()) * bar())) : 0)
  return (
    <Show
      when={!props.player.failed()}
      fallback={
        <box flexGrow={1} paddingX={PAD_X} justifyContent="center" alignItems="center">
          <text fg={theme.text}>This video cannot be played here</text>
          <text fg={theme.panelMuted}>
            YellowCode plays MP4 and MOV files with H.264 video. Press o to open it in your player.
          </text>
        </box>
      }
    >
      <box flexGrow={1} flexDirection="column" paddingX={PAD_X}>
        <video
          ref={props.player.attach}
          source={source()}
          fit="fit"
          flexGrow={1}
          autoplay={animated() && !props.player.meta()}
          audio={props.player.audio()}
          muted={props.player.muted()}
          onMouseDown={(event: MouseEvent) => {
            event.preventDefault()
            props.player.toggle()
          }}
          {...props.player.events}
        />
        <text
          wrapMode="none"
          flexShrink={0}
          onMouseDown={function (event: MouseEvent) {
            event.preventDefault()
            const at = event.x - this.x - Bun.stringWidth(left())
            if (at >= 0 && at < bar()) props.player.seek((at / Math.max(1, bar() - 1)) * duration())
          }}
        >
          <span style={{ fg: theme.text }}>{left()}</span>
          <span style={{ fg: theme.accent }}>{"━".repeat(filled())}</span>
          <span style={{ fg: theme.frame }}>{"─".repeat(bar() - filled())}</span>
          <span style={{ fg: theme.panelMuted }}>{right()}</span>
        </text>
      </box>
    </Show>
  )
}
