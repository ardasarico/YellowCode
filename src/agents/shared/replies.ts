// The requests an adapter sent that wait for their replies, by the number each one went out with.
type Waiting<T> = { what: string; resolve(value: T): void; reject(error: Error): void }

export type Replies<T> = {
  // Sends with `send`, and settles as whoever takes the request settles it. Rejects when the send throws, after `ms`
  // (null: never), and once the agent ended.
  ask(what: string, ms: number | null, send: (id: number) => void): Promise<T>
  // The request a reply is for; "late" when its time ran out before, undefined when there was none.
  take(id: number): Waiting<T> | "late" | undefined
  // Nothing answers any more: what waits is rejected, and so is whatever is asked after.
  end(): void
}

// The errors of a request, in the agent's name.
export type ReplyErrors = { ended(what: string): string; late(what: string): string }

export function createReplies<T>(errors: ReplyErrors): Replies<T> {
  const waiting = new Map<number, Waiting<T>>()
  const late = new Set<number>()
  let last = 0
  let over = false
  return {
    ask(what, ms, send) {
      if (over) return Promise.reject(new Error(errors.ended(what)))
      const id = ++last
      let timer: ReturnType<typeof setTimeout> | undefined
      return new Promise<T>((resolve, reject: (error: Error) => void) => {
        waiting.set(id, { what, resolve, reject })
        if (ms !== null)
          timer = setTimeout(() => {
            waiting.delete(id)
            late.add(id)
            reject(new Error(errors.late(what)))
          }, ms)
        try {
          send(id)
        } catch (error) {
          waiting.delete(id)
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      }).finally(() => clearTimeout(timer))
    },
    take(id) {
      const found = waiting.get(id)
      waiting.delete(id)
      return found ?? (late.delete(id) ? "late" : undefined)
    },
    end() {
      over = true
      for (const request of waiting.values()) request.reject(new Error(errors.ended(request.what)))
      waiting.clear()
    },
  }
}
