import { homedir } from "node:os"
import type { PromptImage } from "../agent/agent.ts"
import type { ChatImage } from "../session/types.ts"
import { isVideoPath, videoLabel, videoMention, videoMentions } from "./video.ts"

export type Chip =
  | { kind: "text"; n: number; content: string }
  | { kind: "image"; n: number; image: PromptImage }
  | { kind: "video"; n: number; path: string }
export type PlacedChip = { start: number; end: number; chip: Chip }
// `to` is the agent a draft was written to.
export type Draft = { text: string; chips: PlacedChip[]; to?: { id: string; name: string } }

type ClipboardContent =
  | { kind: "image"; image: PromptImage }
  | { kind: "path"; path: string }
  | { kind: "text"; text: string }
  | null
export type ReadClipboard = () => Promise<ClipboardContent>
export type LoadImage = (path: string) => Promise<PromptImage | null>

const COLLAPSE_LENGTH = 800
const COLLAPSE_NEWLINES = 3

function newlines(text: string): number {
  return text.split("\n").length - 1
}

// NFC joins a letter and a combining mark into one character, which the prompt draws in one cell.
export function normalizePaste(text: string): string {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").normalize("NFC")
}

export function collapses(text: string): boolean {
  return text.length > COLLAPSE_LENGTH || newlines(text) >= COLLAPSE_NEWLINES
}

export function chipLabel(chip: Chip): string {
  if (chip.kind === "image") return `[Image ${chip.n}]`
  if (chip.kind === "video") return videoLabel(chip.n)
  const count = newlines(chip.content)
  if (count === 0) return `[Pasted text ${chip.n}]`
  return `[Pasted text ${chip.n} +${count} ${count === 1 ? "line" : "lines"}]`
}

// The path a paste is, as a terminal writes one dropped file; null for any other text.
function droppedPath(paste: string): string | null {
  const line = paste.replace(/\n$/, "")
  if (line.includes("\n")) return null
  let path = line.trim()
  const quote = path[0]
  if (path.length >= 2 && (quote === "'" || quote === '"') && path.endsWith(quote)) path = path.slice(1, -1)
  path = path.replaceAll(/\\(.)/g, "$1")
  if (path.startsWith("~/")) path = homedir() + path.slice(1)
  return path.startsWith("/") ? path : null
}

export function imagePath(paste: string): string | null {
  const path = droppedPath(paste)
  return path && /\.(png|jpe?g|gif|webp)$/i.test(path) ? path : null
}

export function videoPath(paste: string): string | null {
  const path = droppedPath(paste)
  return path && isVideoPath(path) ? path : null
}

export function expandDraft(draft: Draft): { text: string; images: PromptImage[] } {
  const images: PromptImage[] = []
  let videos = 0
  let text = ""
  let at = 0
  for (const { start, end, chip } of draft.chips.toSorted((a, b) => a.start - b.start)) {
    text += draft.text.slice(at, start)
    if (chip.kind === "text") {
      text += chip.content
    } else if (chip.kind === "video") {
      text += videoMention(++videos, chip.path)
    } else {
      images.push(chip.image)
      text += chipLabel({ ...chip, n: images.length })
    }
    at = end
  }
  return { text: text + draft.text.slice(at), images }
}

const MEDIA_TYPES: PromptImage["mediaType"][] = ["image/png", "image/jpeg", "image/gif", "image/webp"]

function mediaType(type: string): PromptImage["mediaType"] {
  return MEDIA_TYPES.find((known) => known === type) ?? "image/png"
}

// An image whose bytes are not here, such as one another client sent by its file, goes as its path instead of a chip.
export function draftFromMessage(text: string, images: ChatImage[], to?: Draft["to"]): Draft {
  let full = text
  for (const [index, { data, path }] of images.entries()) {
    const label = `[Image ${index + 1}]`
    const shown = data ? label : (path ?? "[image]")
    if (full.includes(label)) full = full.replaceAll(label, () => shown)
    else full = [full, shown].filter(Boolean).join(" ")
  }
  // Written last, so the places of their labels stay right.
  const videos: PlacedChip[] = []
  let short = ""
  let at = 0
  for (const { start, end, n, path } of videoMentions(full)) {
    short += full.slice(at, start)
    videos.push({
      start: short.length,
      end: short.length + videoLabel(n).length,
      chip: { kind: "video", n, path },
    })
    short += videoLabel(n)
    at = end
  }
  full = short + full.slice(at)
  const chips = images.flatMap(({ mediaType: type, data }, index): PlacedChip[] => {
    if (!data) return []
    const label = `[Image ${index + 1}]`
    const start = full.indexOf(label)
    const image = { mediaType: mediaType(type), base64: data }
    return [{ start, end: start + label.length, chip: { kind: "image", n: index + 1, image } }]
  })
  return { text: full, chips: [...chips, ...videos].toSorted((a, b) => a.start - b.start), ...(to ? { to } : {}) }
}

// A draft typed in shell mode, as the prompt takes it outside of it.
export const shellDraft = ({ text, chips }: Draft): Draft => ({
  text: `!${text}`,
  chips: chips.map(({ start, end, chip }) => ({ start: start + 1, end: end + 1, chip })),
})

export const graphemes = new Intl.Segmenter()

// A textarea's own measure of text in buffer offsets, `EditBuffer.measureText`: control characters and tabs take
// cells there that Bun.stringWidth does not count.
export type Measure = (text: string) => number

const PRINTABLE = /^[\x20-\x7e\n]*$/

export function toBufferOffset(text: string, index: number, measure: Measure): number {
  return measure(text.slice(0, index))
}

// Maps buffer offsets of `text` to string indexes, measured in one pass. An offset inside a grapheme maps to its end.
export function stringIndexes(text: string, measure: Measure): (offset: number) => number {
  if (PRINTABLE.test(text)) return (offset) => Math.min(offset, text.length)
  const indexes: number[] = []
  let reached = 0
  for (const { segment, index } of graphemes.segment(text)) {
    while (indexes.length <= reached) indexes.push(index)
    reached += PRINTABLE.test(segment) ? segment.length : measure(segment)
  }
  return (offset) => indexes[offset] ?? text.length
}
