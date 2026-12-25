import { type ScrollBoxRenderable, TextAttributes } from "@opentui/core"
import { createEffect, createSignal, type JSX, on, Show } from "solid-js"
import { theme } from "../../theme/theme.ts"

// The part of an ask that gives way when the terminal is short. `focus` is the id of the child to keep in view;
// null shows the top, and `fromTop` shows the top first, then brings `focus` into view. A child as tall as the
// viewport is shown from its top. `scope` changes when the content is swapped without the focus changing.
// `title` stands over the content once its own first row, below a blank one, has scrolled away.
// `onOverflow` tells whether the content is taller than its viewport.
// The scroll happens before the next frame draws, once the layout is known, and again when the viewport resizes.
export function AskScroll(props: {
  focus: string | null
  fromTop?: boolean
  scope?: unknown
  title?: string | undefined
  scrollRef?: (element: ScrollBoxRenderable) => void
  onOverflow?: (overflows: boolean) => void
  children: JSX.Element
}) {
  let scroll: ScrollBoxRenderable | undefined
  const [top, setTop] = createSignal(0)

  const reveal = () => {
    const box = scroll
    const target = props.focus
    if (!box) return
    if (target === null || props.fromTop) box.scrollTo(0)
    if (target === null) return
    const child = box.findDescendantById(target)
    const tall = child && child.height >= box.viewport.height
    box.scrollChildIntoView(target, { align: tall ? "start" : "nearest" })
  }

  createEffect(
    on([() => props.scope, () => props.focus, () => props.fromTop], () => {
      scroll?.afterLayout(reveal)
    }),
  )

  return (
    <>
      <Show when={top() > 1 && props.title}>
        {(title) => (
          <text fg={theme.text} attributes={TextAttributes.BOLD} wrapMode="none" flexShrink={0}>
            {title()}
          </text>
        )}
      </Show>
      <scrollbox
        ref={(element: ScrollBoxRenderable) => {
          scroll = element
          props.scrollRef?.(element)
        }}
        renderBefore={function () {
          props.onOverflow?.(this.scrollHeight > this.viewport.height)
          setTop(this.scrollTop)
        }}
        flexShrink={1}
        flexGrow={0}
        viewportOptions={{ onSizeChange: reveal }}
        contentOptions={{ minHeight: 0 }}
        verticalScrollbarOptions={{ visible: false }}
      >
        {props.children}
      </scrollbox>
    </>
  )
}
