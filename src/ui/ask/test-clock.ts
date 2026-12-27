// The time the asks go by, for tests. It stays ahead after a test, so nothing one leaves behind is still to come for the
// next.
import { clock } from "./typing.ts"

let ahead = 0
clock.now = () => performance.now() + ahead

export const pass = (ms: number): void => void (ahead += ms)

// Sets it to moments counted from now.
export function moments(): (at: number) => void {
  const start = clock.now()
  return (at) => pass(start + at - clock.now())
}
