import type { KeyEvent } from "@opentui/core"
import { typedText } from "../keys/keys.ts"
import type { ModKeyEvent } from "./api.ts"

export function modKeyEvent(key: KeyEvent): ModKeyEvent {
  // A terminal without the kitty keyboard protocol sends ctrl+j as a bare line feed.
  const linefeed = key.name === "linefeed"
  return {
    name: linefeed ? "j" : key.name.toLowerCase(),
    text: typedText(key),
    ctrl: key.ctrl || linefeed,
    shift: key.shift,
    alt: key.meta || key.option,
    cmd: key.super === true,
    native: key,
  }
}
