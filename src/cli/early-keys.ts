// OpenTUI drops whatever waits in the terminal when it starts, so keys typed while YellowCode starts are read here and
// typed into the prompt once it shows.

// The printable text of what was typed: control keys and escape sequences (arrows, Enter) are left out.
export function typedText(raw: string): string {
  let text = ""
  for (let at = 0; at < raw.length; at++) {
    const code = raw.charCodeAt(at)
    if (code === 27) {
      // ESC [ or ESC O, then up to the sequence's final letter.
      if (raw[at + 1] === "[" || raw[at + 1] === "O") at++
      while (at + 1 < raw.length && !/[@-~]/.test(raw[at + 1] ?? "")) at++
      at++
    } else if (code >= 32 && code !== 127) text += raw[at]
  }
  return text
}

export function keepEarlyKeys() {
  const kept: Buffer[] = []
  const keep = (chunk: Buffer) => {
    // Raw mode keeps the terminal from turning Ctrl+C into a signal, so it is sent here, to the starting agents too.
    if (chunk.includes(3)) {
      process.stdin.setRawMode(false)
      process.kill(0, "SIGINT")
      return
    }
    kept.push(chunk)
  }
  process.stdin.setRawMode(true)
  process.stdin.on("data", keep)
  process.stdin.resume()
  return {
    // From here on the renderer reads the terminal.
    stop(): void {
      process.stdin.off("data", keep)
      process.stdin.pause()
    },
    typeInto(renderer: { keyInput: { processPaste(bytes: Uint8Array): void } }): void {
      const text = typedText(Buffer.concat(kept).toString("utf8"))
      kept.length = 0
      if (text) renderer.keyInput.processPaste(new TextEncoder().encode(text))
    },
  }
}
