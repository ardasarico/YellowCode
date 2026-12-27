// How the commands that print and exit (help, update, mod) look. The terminal's own colors are used, so the lines read on
// a light and a dark background; output that is not a terminal gets plain text.
const tty = process.stdout.isTTY && !process.env["NO_COLOR"] && process.env["TERM"] !== "dumb"
const paint = (code: number, off: number) => (text: string) => (tty ? `\x1b[${code}m${text}\x1b[${off}m` : text)

export const accent = paint(33, 39)
export const dim = paint(2, 22)
export const bold = paint(1, 22)
const good = paint(32, 39)
const bad = paint(31, 39)

export const say = (line = "") => process.stdout.write(line ? `  ${line}\n` : "\n")
export const done = (line: string) => say(`${good("✓")} ${line}`)
export const warn = (line: string) => say(`${accent("⚠")} ${line}`)
export const problem = (line: string) => process.stderr.write(`  ${bad("✗")} ${line}\n`)
// A line beside a problem, or while something is waited for.
export const note = (line: string) => process.stderr.write(`  ${line}\n`)

// What a command takes: on stdout when asked for, on stderr after words it cannot take. Returns the exit code.
export function usage(lines: string[], asked = false): number {
  const out = asked ? process.stdout : process.stderr
  out.write(`\n  Usage\n${lines.map((line) => `    ${line}\n`).join("")}\n`)
  return asked ? 0 : 1
}
export const title = (rest: string) => say(`${accent("●")} ${bold("YellowCode")}  ${rest}`)

const BAR = 30
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1)

const draw = (text: string) => {
  if (tty) process.stdout.write(`\r\x1b[2K  ${text}`)
}

// One line that is redrawn in place while something runs, and is gone once it ends.
export function live() {
  let timer: ReturnType<typeof setInterval> | undefined
  return {
    bar: (got: number, total: number) => {
      if (total <= 0) return draw(dim(`${megabytes(got)} MB`))
      const filled = Math.min(BAR, Math.floor((got * BAR) / total))
      draw(
        `${accent("━".repeat(filled))}${dim("━".repeat(BAR - filled))}  ${dim(`${megabytes(got)} / ${megabytes(total)} MB`)}`,
      )
    },
    spin: (text: string) => {
      let frame = 0
      timer = setInterval(() => draw(`${accent(FRAMES[frame++ % FRAMES.length] ?? "")} ${dim(text)}`), 80)
    },
    clear: () => {
      clearInterval(timer)
      if (tty) process.stdout.write("\r\x1b[2K")
    },
  }
}

let stdin: AsyncIterator<Uint8Array> | undefined
let buffered = ""
const decoder = new TextDecoder()

// Reads one line from stdin. Only y or yes is yes; a closed stdin is no.
export async function ask(question: string): Promise<boolean> {
  process.stdout.write(`  ${question} ${dim("[y/N]")} `)
  const chunks = (stdin ??= Bun.stdin.stream()[Symbol.asyncIterator]())
  while (!buffered.includes("\n")) {
    // oxlint-disable-next-line no-await-in-loop -- the line arrives in chunks
    const chunk = await chunks.next()
    if (chunk.done) break
    buffered += decoder.decode(chunk.value, { stream: true })
  }
  const end = buffered.indexOf("\n")
  const line = end === -1 ? buffered : buffered.slice(0, end)
  buffered = end === -1 ? "" : buffered.slice(end + 1)
  // A typed answer is echoed by the terminal; a piped one is not.
  if (!process.stdin.isTTY) process.stdout.write(`${line}\n`)
  return /^(y|yes)$/i.test(line.trim())
}
