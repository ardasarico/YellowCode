import { BaseRenderable } from "@opentui/core"
import { children, createMemo, ErrorBoundary, type JSX, untrack } from "solid-js"
import { reportModError } from "./registry.ts"

// Whose drawing an element is the top of; null for a part of the app drawn inside a mod's.
const drawnBy = new WeakMap<object, string | null>()

// The mod an element was drawn by.
export function modOfElement(element: unknown): string | null {
  for (let at = element; at instanceof BaseRenderable; at = at.parent) {
    const mod = drawnBy.get(at)
    if (mod !== undefined) return mod
  }
  return null
}

// What `view` draws, as the mod's. Something that cannot be drawn throws here, inside the boundary, and not in the app's
// element it would go into.
export function Drawn(props: { mod: string | null; view: () => JSX.Element }) {
  const mod = untrack(() => props.mod)
  const nodes = children(untrack(() => props.view))
  const checked = createMemo(() => {
    for (const node of nodes.toArray()) {
      if (node instanceof BaseRenderable) drawnBy.set(node, mod)
      else if (typeof node === "object" && node !== null) throw new Error("the view gave something that is no element")
    }
    return nodes()
  })
  return <>{checked()}</>
}

// A mod's own drawing. A throw in it, now or later, turns the mod off, and nothing is drawn in its place.
export function ModView(props: { mod: string; view: () => JSX.Element }) {
  return (
    <ErrorBoundary
      fallback={(error: unknown) => {
        // Read at the throw: another mod's drawing can take this place once one is turned off.
        const mod = untrack(() => props.mod)
        queueMicrotask(() => reportModError(mod, error))
        return null
      }}
    >
      <Drawn mod={props.mod} view={props.view} />
    </ErrorBoundary>
  )
}
