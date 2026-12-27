import { basename } from "node:path"
import { decodePasteBytes, type PasteEvent, stripAnsiSequences, type TextareaRenderable } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { type Accessor, createEffect, createSignal, onCleanup, untrack } from "solid-js"
import type { PromptImage } from "../agent/agent.ts"
import {
  type Chip,
  chipLabel,
  collapses,
  type Draft,
  imagePath,
  type LoadImage,
  type Measure,
  normalizePaste,
  type PlacedChip,
  type ReadClipboard,
  videoPath,
  stringIndexes,
  toBufferOffset,
} from "../input/draft.ts"
import { NoClipboard } from "../input/clipboard.ts"
import { ImageTooLarge } from "../input/image-file.ts"
import { sendsVideo, VideoTooLarge } from "../input/video.ts"
import { pressed } from "../keys/keymap.ts"

export type ChipsOptions = {
  area: Accessor<TextareaRenderable | undefined>
  focused: Accessor<boolean>
  readClipboard: ReadClipboard
  loadImage: LoadImage
  takesVideo: () => boolean
  // Called with the text an edit by code will leave, before the edit, so the edit opens no completion list.
  place: (text: string) => void
  // Called whenever the chips are read again, so they can be repainted.
  onChange: () => void
}

const NOTICE_MS = 4000

const [promptNotice, setPromptNotice] = createSignal<string | null>(null)
export { promptNotice }
let noticeTimer: ReturnType<typeof setTimeout> | undefined

// What the prompt has to say, for a few seconds or, with `stays`, until the next one.
export function tellPrompt(text: string | null, stays = false): void {
  clearTimeout(noticeTimer)
  setPromptNotice(text)
  if (!stays) noticeTimer = setTimeout(() => setPromptNotice(null), NOTICE_MS)
}

// A too large image or video is left out, with a notice; a pasted path then stays as text. A clipboard that cannot be
// read gets one too.
function noticeFor(error: unknown, suffix = ""): null {
  const told = error instanceof ImageTooLarge || error instanceof VideoTooLarge || error instanceof NoClipboard
  if (!told) throw error
  tellPrompt(error.message + suffix)
  return null
}

// Pastes that landed after their input was gone, as when an ask takes its place. The next input takes them.
const [late, setLate] = createSignal<(PromptImage | string)[]>([])

function keepLate(content: PromptImage | string): null {
  setLate((waiting) => [...waiting, content])
  return null
}

const typeId = (area: TextareaRenderable) => area.extmarks.registerType("paste-chip")

export const measureIn =
  (area: TextareaRenderable): Measure =>
  (text) =>
    area.editBuffer.measureText(text)

// A chip as the textarea holds it: an atomic extmark with buffer offsets.
type Mark = { id: number; start: number; end: number; chip: Chip }

// The `[Pasted text N …]`, `[Image N]` and `[Video N]` labels of a textarea. Each label is a virtual extmark carrying
// its chip; the extmarks controller keeps the marks in place through edits and undo, and the cursor jumps over them.
export type FoldKey = "unfold" | "undo" | null

export function useChips(options: ChipsOptions) {
  const [chips, setChips] = createSignal<PlacedChip[]>([])
  let pathUndo: { id: number; text: string } | null = null
  // The text right after Ctrl+X unfolded a chip. While it is unchanged, one undo takes back both steps of the unfold.
  let unfolded: string | null = null
  // Undo brings back marks by id, so a chip stays here after its mark is gone, until `clear` drops the undo history.
  const chipOf = new Map<number, Chip>()
  // The textarea is destroyed only after this, and an async paste may land either side of that.
  let gone = false
  onCleanup(() => (gone = true))

  const createMark = (area: TextareaRenderable, start: number, end: number, chip: Chip) => {
    const id = area.extmarks.create({ start, end, virtual: true, typeId: typeId(area) })
    chipOf.set(id, chip)
    return id
  }

  // A mark whose text is no longer its label (a selection cut into it) is dropped, and its text stays plain.
  const marks = (): Mark[] => {
    const area = options.area()
    if (!area) return []
    const type = typeId(area)
    const found: Mark[] = []
    for (const mark of area.extmarks.getAll()) {
      if (mark.typeId !== type) continue
      const chip = chipOf.get(mark.id)
      const label = area.editBuffer.getTextRange(mark.start, mark.end)
      if (chip && label === chipLabel(chip)) found.push({ id: mark.id, start: mark.start, end: mark.end, chip })
      else area.extmarks.delete(mark.id)
    }
    return found.toSorted((a, b) => a.start - b.start)
  }

  // The text chip the cursor touches, which Ctrl+X unfolds.
  const foldedAtCursor = () => {
    const cursor = options.area()?.cursorOffset
    if (cursor === undefined) return undefined
    return marks().find(({ start, end, chip }) => chip.kind === "text" && start <= cursor && cursor <= end)
  }

  // The key that folds or unfolds a pasted text now.
  const foldKey = (): FoldKey =>
    foldedAtCursor() ? "unfold" : unfolded !== null && options.area()?.plainText === unfolded ? "undo" : null

  const sync = () => {
    const area = options.area()
    const found = marks()
    const at = area && found.length > 0 ? stringIndexes(area.plainText, measureIn(area)) : () => 0
    setChips(found.map(({ start, end, chip }) => ({ start: at(start), end: at(end), chip })))
    options.onChange()
  }

  const draft = (): Draft => {
    sync()
    return { text: options.area()?.plainText ?? "", chips: chips() }
  }

  const load = (next: Draft) => {
    const area = options.area()
    if (!area) return
    area.replaceText(next.text)
    const measure = measureIn(area)
    for (const { start, end, chip } of next.chips) {
      createMark(area, toBufferOffset(next.text, start, measure), toBufferOffset(next.text, end, measure), chip)
    }
    sync()
  }

  // Empties the textarea and its undo history, so no mark can come back.
  const clear = () => {
    options.area()?.setText("")
    chipOf.clear()
  }

  // Replaces the buffer range [start, end) with text, keeping the marks around it and the undo history.
  const replace = (start: number, end: number, text: string) => {
    const area = options.area()
    if (!area) return
    const from = area.editBuffer.offsetToPosition(start)
    const to = area.editBuffer.offsetToPosition(end)
    if (end > start && from && to) area.deleteRange(from.row, from.col, to.row, to.col)
    area.cursorOffset = start
    if (text) area.insertText(text)
  }

  const replacePlaced = (start: number, end: number, text: string) => {
    const area = options.area()
    if (!area) return
    const plain = area.plainText
    const at = stringIndexes(plain, measureIn(area))
    options.place(plain.slice(0, at(start)) + text + plain.slice(at(end)))
    replace(start, end, text)
  }

  const insert = (chip: Chip): number | null => {
    const area = options.area()
    if (!area) return null
    area.deleteSelection()
    const start = area.cursorOffset
    replacePlaced(start, start, chipLabel(chip))
    const id = createMark(area, start, area.cursorOffset, chip)
    sync()
    return id
  }

  const next = (kind: Chip["kind"]) =>
    Math.max(0, ...marks().flatMap(({ chip }) => (chip.kind === kind ? [chip.n] : []))) + 1

  const insertImage = (image: PromptImage) =>
    gone ? keepLate(image) : insert({ kind: "image", n: next("image"), image })

  const pasteText = (text: string) => {
    if (gone) keepLate(text)
    else if (collapses(text)) insert({ kind: "text", n: next("text"), content: text })
    else options.area()?.insertText(text)
  }

  // A path that stays text does not stick to the label before it.
  const pasteApart = (text: string) => {
    const after = liveArea() && marks().some(({ end }) => end === liveArea()?.cursorOffset)
    pasteText(after ? ` ${text}` : text)
  }

  const liveArea = () => (gone ? undefined : options.area())

  // The cursor where an async paste started, put back when it lands if the text did not change meanwhile.
  const anchor = () => {
    const before = liveArea()?.plainText
    const at = liveArea()?.cursorOffset ?? 0
    return () => {
      const area = liveArea()
      if (area && area.plainText === before) area.cursorOffset = at
    }
  }

  const attachPath = async (path: string, text: string) => {
    const back = anchor()
    let told = false
    const image = await options.loadImage(path).catch((error: unknown) => {
      told = true
      return noticeFor(error, ", kept the path")
    })
    back()
    if (!image) {
      if (!told) tellPrompt(`Couldn't read ${basename(path)} as a picture, kept the path`)
      pasteApart(text)
      return
    }
    const id = insertImage(image)
    if (id === null) return
    pathUndo = { id, text: text.trimEnd() }
    // The space a terminal writes after a dropped file.
    if (text.endsWith(" ")) options.area()?.insertText(" ")
  }

  // False when the video does not go to the model; its path then stays as text.
  const attachVideo = (path: string, text: string): boolean => {
    if (gone || !options.takesVideo()) return false
    try {
      if (!sendsVideo(path)) return false
    } catch (error) {
      noticeFor(error, ", kept the path")
      return false
    }
    const id = insert({ kind: "video", n: next("video"), path })
    if (id !== null) pathUndo = { id, text }
    return true
  }

  const paste = (event: PasteEvent) => {
    const text = normalizePaste(stripAnsiSequences(decodePasteBytes(event.bytes)))
    const path = imagePath(text)
    const video = videoPath(text)
    if (path) {
      event.preventDefault()
      void attachPath(path, text)
    } else if (video && attachVideo(video, text)) {
      event.preventDefault()
    } else if (collapses(text)) {
      event.preventDefault()
      pasteText(text)
    }
  }

  const fromClipboard = async () => {
    const back = anchor()
    const content = await options.readClipboard().catch((error: unknown) => noticeFor(error))
    back()
    if (content?.kind === "image") insertImage(content.image)
    else if (content?.kind === "path") await attachPath(content.path, content.path)
    else if (content?.kind === "text") {
      const video = videoPath(content.text)
      if (!video || !attachVideo(video, content.text)) pasteText(normalizePaste(content.text))
    }
  }

  createEffect(() => {
    if (late().length === 0) return
    // After the input has its own draft back.
    queueMicrotask(() => {
      if (gone) return
      const waiting = untrack(late)
      setLate([])
      for (const content of waiting) {
        if (typeof content === "string") pasteText(content)
        else insertImage(content)
      }
    })
  })

  useKeyboard((key) => {
    const area = options.area()
    if (!options.focused() || !area) return
    const undo = pathUndo
    pathUndo = null
    const plain = !key.ctrl && !key.meta && !key.shift && !key.super
    const undoKey = pressed("undo", key)
    if (undoKey && unfolded !== null && area.plainText === unfolded) {
      unfolded = null
      key.preventDefault()
      area.undo()
      area.undo()
    } else if (undo && undoKey) {
      const mark = marks().find(({ id }) => id === undo.id)
      if (mark) {
        key.preventDefault()
        replacePlaced(mark.start, mark.end, undo.text)
      }
    } else if (pressed("paste", key)) {
      key.preventDefault()
      void fromClipboard()
    } else if (pressed("unfold", key)) {
      const mark = foldedAtCursor()
      if (mark?.chip.kind === "text") {
        key.preventDefault()
        replacePlaced(mark.start, mark.end, mark.chip.content)
        unfolded = area.plainText
      }
    } else if (plain && (key.name === "left" || key.name === "right") && !area.hasSelection()) {
      // The controller's own jump lands one cell beyond the label on both sides.
      const cursor = area.cursorOffset
      const mark = marks().find(({ start, end }) => (key.name === "left" ? end === cursor : start === cursor + 1))
      if (mark) {
        key.preventDefault()
        area.cursorOffset = mark.start
      }
    }
  })

  return { chips, sync, draft, load, clear, paste, replace, foldKey }
}
