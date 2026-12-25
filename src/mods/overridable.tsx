import {
  catchError,
  type Component,
  createComponent,
  createMemo,
  ErrorBoundary,
  mergeProps,
  splitProps,
  untrack,
} from "solid-js"
import type { ModPartChanges, ModPartProps, ModWrap } from "./api.ts"
import { Drawn } from "./mod-view.tsx"
import { reportModError, wrapsOf } from "./registry.ts"

// How a part of the screen meets the mods: what they read of its props, and its props with what they changed.
export type PartForMods<K extends keyof ModPartProps, P> = {
  read(props: P): ModPartProps[K]
  change(props: P, changes: ModPartChanges[K]): P
}

// The fields of ModPartChanges, for what a mod gives beside them to be left out.
const CHANGES: { [K in keyof ModPartChanges]: readonly (keyof ModPartChanges[K])[] } = {
  "user-message": ["text"],
  thinking: ["text"],
  "turn-end": [],
  "system-row": ["text", "detail"],
  prompt: ["placeholder"],
  "status-line": ["width"],
}

// One mod's wrap over the part below it. A throw turns the mod off and draws the part below; when that throws as well,
// the fault is not this mod's and goes on up.
function layer<K extends keyof ModPartProps>(
  part: K,
  mod: string,
  wrap: ModWrap<K>,
  below: Component<ModPartChanges[K]>,
  seen: ModPartProps[K],
): Component<ModPartChanges[K]> {
  return (given) => {
    // What the wraps over this one changed holds for it, and for what it draws inside.
    const Original: Component<ModPartChanges[K]> = (changes) =>
      createComponent(below, mergeProps(given, splitProps(changes, CHANGES[part])[0]))
    return (
      <ErrorBoundary
        fallback={(error: unknown) => {
          let own = true
          const drawn = catchError(
            () => createComponent(below, given),
            (again) => {
              own = false
              throw again
            },
          )
          queueMicrotask(() => own && reportModError(mod, error))
          return drawn
        }}
      >
        <Drawn
          mod={mod}
          view={() => {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the merge's type is lost over K
            const props = mergeProps(seen, given) as ModPartProps[K] // SAFETY: a change has the type of what it changes
            return createComponent(wrap(Original), props)
          }}
        />
      </ErrorBoundary>
    )
  }
}

// A part of the screen mods may wrap; with no wraps it is the original.
export function overridable<K extends keyof ModPartProps, P extends object>(
  part: K,
  Original: Component<P>,
  forMods: PartForMods<K, P>,
): Component<P> {
  return (props) => {
    const wrapped = createMemo(() => {
      const wraps = wrapsOf(part)
      if (wraps.length === 0) return null
      const seen = untrack(() => forMods.read(props))
      return wraps.reduce<Component<ModPartChanges[K]>>(
        (below, entry) => layer(part, entry.mod, entry.wrap, below, seen),
        (changes) => <Drawn mod={null} view={() => createComponent(Original, forMods.change(props, changes))} />,
      )
    })
    return (
      <>
        {(() => {
          const Wrapped = wrapped()
          return untrack(() => (Wrapped ? createComponent(Wrapped, {}) : createComponent(Original, props)))
        })()}
      </>
    )
  }
}
