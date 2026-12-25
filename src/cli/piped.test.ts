import { expect, test } from "bun:test"
import { expandDraft } from "../input/draft.ts"
import { firstMessage, HEAD_BYTES, readPiped, TAIL_BYTES } from "./piped.ts"

const chunks = (...texts: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const text of texts) controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    },
  })

test("a long input keeps its start and end, says it was cut, and cannot close its own block", async () => {
  const { block } = await readPiped(chunks("first\n```\n", "é".repeat(HEAD_BYTES + TAIL_BYTES), "\nlast\n"))
  expect(block).toStartWith("Piped input (cut: 200 KB came, its start and end are here):\n````\nfirst\n")
  expect(block).toEndWith("é\nlast\n````")
  expect(block).toContain("left out")
  expect(block).not.toContain("�")
  expect(block!.length).toBeLessThan(HEAD_BYTES + TAIL_BYTES)
})

test("piped input goes after the message, or waits unsent without one", () => {
  const sent = firstMessage("fix this", "Piped input:\n```\nboom\n```")
  if (!sent || !("send" in sent)) throw new Error("nothing to send")
  expect(sent.send.text).toBe("fix this\n\nPiped input:\n```\nboom\n```")
  expect(expandDraft(sent.send.draft).text).toBe(sent.send.text)
  const waits = firstMessage(null, "Piped input:\n```\nboom\n```")
  expect(waits && "draft" in waits && expandDraft(waits.draft).text).toBe("Piped input:\n```\nboom\n```\n")
})
