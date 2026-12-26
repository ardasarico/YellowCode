import { statSync } from "node:fs"

const VIDEO = /\.(?:mp4|m4v|mov|webm|mkv)$/i
export const isVideoPath = (path: string) => VIDEO.test(path)

// What a model can take, by the file's ending and opencode's limit for one file.
const SENT = /\.(?:mp4|mov|webm)$/i
export const MAX_VIDEO_BYTES = 20 * 1024 * 1024

// A sent video is its path in a label, all in the message's text. So every agent, the history, the queue and a session
// that moves to another agent have it, and an agent whose model takes no video still reads where the file is.
const LABEL = /\[Video (\d+): (\/[^\n]+?\.(?:mp4|mov|webm))\]/gi

export const videoLabel = (n: number) => `[Video ${n}]`
export const videoMention = (n: number, path: string) => `[Video ${n}: ${path}]`

type Mention = { start: number; end: number; n: number; path: string }

export const videoMentions = (text: string): Mention[] =>
  [...text.matchAll(LABEL)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    n: Number(match[1]),
    path: match[2] ?? "",
  }))

export const withoutVideoPaths = (text: string) => text.replace(LABEL, (_, n: string) => videoLabel(Number(n)))

export class VideoTooLarge extends Error {
  constructor(bytes: number) {
    super(`video too large to attach (${(bytes / 1024 / 1024).toFixed(1)} MB, limit 20 MB)`)
  }
}

// Whether the file can go to a model; throws VideoTooLarge for one that is only too large.
export function sendsVideo(path: string): boolean {
  const stat = statSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile() || !SENT.test(path)) return false
  if (stat.size > MAX_VIDEO_BYTES) throw new VideoTooLarge(stat.size)
  return true
}
