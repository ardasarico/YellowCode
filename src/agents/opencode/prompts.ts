// Prompts and opencode's user messages. opencode keeps a session's messages in the order they were made, not by id,
// and takes the id a client gives, so a PromptId is the message id without its `msg_` prefix and history gives the
// same id back. A fork's copies get new ids.
import { pathToFileURL } from "node:url"
import type { z } from "zod"
import type { Prompt } from "../../agent/agent.ts"
import type { PromptId } from "../../agent/ids.ts"
import type { Image } from "../../agent/tools.ts"
import { log } from "../../log/log.ts"
import { sendsVideo, videoMentions, VideoTooLarge } from "../../input/video.ts"
import type { userFiles } from "./wire/messages.ts"

const PREFIX = "msg_"

export const messageOf = (prompt: PromptId): string => `${PREFIX}${prompt}`

export const promptOf = (message: string): PromptId =>
  message.startsWith(PREFIX) ? message.slice(PREFIX.length) : message

const nameOf = (index: number) => `Image ${index + 1}`

// The videos the user's own text names. One that is gone or has grown too large stays a path in the text.
const videosOf = (text: string) =>
  videoMentions(text).flatMap(({ n, path }) => {
    try {
      return sendsVideo(path) ? [{ uri: pathToFileURL(path).href, name: `Video ${n}` }] : []
    } catch (error) {
      if (!(error instanceof VideoTooLarge)) throw error
      log.warn("opencode: a video was not attached", error.message)
      return []
    }
  })

// Images go as `data:` uris, which opencode stores inline and hands the model as image blocks. A video goes as its
// file, which opencode reads. `videos`: the model takes them; opencode tells one that does not of an error.
function filesOf(prompt: Prompt, videos: boolean) {
  const files = [
    ...prompt.images.map((image, index) => ({
      uri: `data:${image.mediaType};base64,${image.base64}`,
      name: nameOf(index),
    })),
    ...(videos ? videosOf(prompt.text) : []),
  ]
  return files.length > 0 ? { files } : {}
}

export function promptBody(prompt: Prompt, videos: boolean) {
  const text = prompt.context === null ? prompt.text : `${prompt.context}\n\n${prompt.text}`
  return { id: messageOf(prompt.id), text, delivery: prompt.delivery, ...filesOf(prompt, videos) }
}

// A command takes no id: opencode makes the message from the command's template.
export function commandBody(prompt: Prompt, command: { name: string; args: string }, videos: boolean) {
  return { name: command.name, text: command.args, delivery: prompt.delivery, ...filesOf(prompt, videos) }
}

// A prompt's images as they show, named as `promptBody` sends them.
export const promptImages = (prompt: Prompt): Image[] =>
  prompt.images.map((image, index) => ({
    name: nameOf(index),
    mediaType: image.mediaType,
    data: image.base64,
    path: null,
  }))

// The images of a stored or enqueued user message; other files are not shown.
export function imagesOf(files: z.infer<typeof userFiles> = []): Image[] {
  return files
    .filter((file) => file.mime.startsWith("image/"))
    .map((file, index) => ({
      name: file.name ?? nameOf(index),
      mediaType: file.mime,
      data: file.data ?? null,
      path: null,
    }))
}
