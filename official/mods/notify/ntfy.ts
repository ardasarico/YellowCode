// One notification to a topic of an ntfy server. Whoever knows the topic's name can read it, so a message holds the
// project's folder name and what happened, and nothing of the conversation.

export const TOPIC_ENV = "YELLOWCODE_NTFY_TOPIC"
export const DEFAULT_SERVER = "https://ntfy.sh"

const TOPIC = /^[-_A-Za-z0-9]{1,64}$/
const LIMIT_MS = 10_000

// Long enough that nobody finds it by guessing.
export const newTopic = () => `yellowcode-${crypto.randomUUID().replaceAll("-", "")}`

export const isTopic = (text: unknown): text is string => typeof text === "string" && TOPIC.test(text)

// The server's address without a slash at the end, or null for text that is none.
export function serverOf(text: string): string | null {
  const url = URL.parse(text.trim() || DEFAULT_SERVER)
  if (!url || !["http:", "https:"].includes(url.protocol) || url.search || url.hash) return null
  return url.href.replace(/\/+$/, "")
}

export type Message = { title: string; message: string }

// Null once the server took it, else why it did not. The reason never names the topic.
export async function send(server: string, topic: string, message: Message): Promise<string | null> {
  const { host } = new URL(server)
  try {
    const response = await fetch(server, {
      method: "POST",
      body: JSON.stringify({ topic, ...message }),
      // The topic goes to no other server than the one that was set.
      redirect: "error",
      signal: AbortSignal.timeout(LIMIT_MS),
    })
    await response.body?.cancel()
    return response.ok ? null : `${host} answered ${response.status}`
  } catch (error) {
    const late = error instanceof Error && error.name === "TimeoutError"
    return late ? `${host} did not answer` : `${host} could not be reached`
  }
}
