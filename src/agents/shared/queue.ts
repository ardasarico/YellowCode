// One async iterable fed by callbacks, for a process's lines, socket frames and an adapter's events.
export type Queue<T> = AsyncIterable<T> & {
  // Items pushed after the end are dropped.
  push(...items: T[]): void
  end(): void
}

export function createQueue<T>(): Queue<T> {
  // Boxed, so an undefined item is not taken for an empty queue.
  const items: { item: T }[] = []
  let ended = false
  let wake: (() => void) | undefined
  const poke = () => {
    wake?.()
    wake = undefined
  }
  return {
    push(...more) {
      if (ended) return
      items.push(...more.map((item) => ({ item })))
      poke()
    },
    end() {
      ended = true
      poke()
    },
    async *[Symbol.asyncIterator](): AsyncIterator<T> {
      for (;;) {
        const next = items.shift()
        if (next) yield next.item
        else if (ended) return
        // oxlint-disable-next-line no-await-in-loop -- waits for the next item
        else await new Promise<void>((resolve) => (wake = resolve))
      }
    },
  }
}
