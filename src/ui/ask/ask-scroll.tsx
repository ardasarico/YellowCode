import { type ScrollBoxRenderable, TextAttributes } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createSignal, type JSX, Show } from "solid-js"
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
  const renderer = useRenderer()
  const [top, setTop] = createSignal(0)
  let target: string | null = null
  let fromTop = false
  let pending = false

  createEffect(() => {
    void props.scope
    target = props.focus
    fromTop = props.fromTop ?? false
    pending = true
    renderer.requestRender()
  })

  const reveal = (box: ScrollBoxRenderable) => {
    if (target === null || fromTop) box.scrollTo(0)
    if (target === null) return
    const child = box.content.findDescendantById(target)
    if (child && child.height >= box.viewport.height) box.scrollBy({ x: 0, y: child.y - box.viewport.y })
    else box.scrollChildIntoView(target)
  }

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
        ref={(element: ScrollBoxRenderable) => props.scrollRef?.(element)}
        renderBefore={function () {
          props.onOverflow?.(this.scrollHeight > this.viewport.height)
          if (pending) reveal(this)
          pending = false
          setTop(this.scrollTop)
        }}
        onSizeChange={() => {
          pending = true
          renderer.requestRender()
        }}
        flexShrink={1}
        flexGrow={0}
        wrapperOptions={{ flexGrow: 0, flexShrink: 1 }}
        viewportOptions={{ flexGrow: 0, flexShrink: 1 }}
        contentOptions={{ minHeight: 0 }}
        verticalScrollbarOptions={{ visible: false }}
      >
        {props.children}
      </scrollbox>
    </>
  )
}
