import { EmbeddedTerminalRenderable } from "@opentui/core"
import { extend } from "@opentui/solid/components"
import { type Dispose, defineMod } from "yellowcode/mod"
import { TerminalPane } from "./pane.tsx"
import { addRows } from "./rows.tsx"
import { createTerminals } from "./terminals.ts"
import { addTools } from "./tools.ts"

declare module "@opentui/solid" {
  interface OpenTUIComponents {
    embedded_terminal: typeof EmbeddedTerminalRenderable
  }
}

extend({ embedded_terminal: EmbeddedTerminalRenderable })

// "ctrl+1…9" or "ctrl+1-9" → "ctrl+"; tab n is that prefix plus n.
const TAB_RANGE = /1\s*(?:…|\.\.\.|-)\s*9$/
const tabPrefix = (keys: string) => keys.replace(TAB_RANGE, "")

export default defineMod({
  settings: {
    position: {
      type: "choice",
      label: "Position",
      options: [
        { id: "bottom", label: "Bottom" },
        { id: "right", label: "Right" },
      ],
      default: "bottom",
    },
    height: { type: "number", label: "Height", min: 5, max: 60, step: 1, default: 14, unit: "rows" },
    width: { type: "number", label: "Width", min: 30, max: 160, step: 2, default: 80, unit: "columns" },
    shell: { type: "text", label: "Shell", default: "$SHELL", note: "a path, or $SHELL for your login shell" },
    keepRunning: { type: "boolean", label: "Keep running", default: true, note: "when the pane is hidden" },
    toggleKey: { type: "key", label: "Toggle key", default: "ctrl+`" },
    tabKeys: { type: "text", label: "Tab keys", default: "ctrl+1…9" },
  },
  setup(mod) {
    const right = () => mod.settings.get("position") === "right"
    const terminals = createTerminals({
      shell: () => {
        const shell = mod.settings.get("shell").trim()
        return shell === "" || shell === "$SHELL" ? (process.env["SHELL"] ?? "/bin/sh") : shell
      },
      cwd: mod.cwd,
      size: () => ({ cols: right() ? mod.settings.get("width") : 80, rows: right() ? 24 : mod.settings.get("height") }),
      onEmpty: () => pane.hide(),
      onFailed: (message) => mod.notify(message, { level: "error" }),
    })

    const pane = mod.panes.add({
      id: "terminal",
      title: "Terminal",
      position: () => (right() ? "right" : "bottom"),
      size: () => (right() ? mod.settings.get("width") : mod.settings.get("height")),
      onResize: (size) => mod.settings.set(right() ? "width" : "height", size),
      view: (props) => <TerminalPane {...props} terminals={terminals} />,
    })

    const open = () => {
      if (terminals.list().length > 0 || terminals.add()) pane.focus()
    }
    const hide = () => {
      pane.hide()
      if (!mod.settings.get("keepRunning")) terminals.closeAll()
    }
    // Closed: open and focus. Focused: hide. Open but not focused: focus.
    const toggle = () => (pane.focused() ? hide() : open())

    // Keys come from the settings, so a change there binds them again.
    let unbindToggle: Dispose | null = null
    // A key that does not parse keeps the one bound before it.
    const bindToggle = () => {
      try {
        const next = mod.keys.add({ key: mod.settings.get("toggleKey"), run: toggle })
        unbindToggle?.()
        unbindToggle = next
      } catch (error) {
        mod.notify(`Toggle key "${mod.settings.get("toggleKey")}" is not a key`, { level: "warning" })
        mod.log.warn("the toggle key setting is not a key", error)
      }
    }
    let unbind: Dispose[] = []
    const bindKeys = () => {
      for (const dispose of unbind) dispose()
      unbind = []
      try {
        if (!TAB_RANGE.test(mod.settings.get("tabKeys"))) throw new Error("no 1…9 at the end")
        const prefix = tabPrefix(mod.settings.get("tabKeys"))
        for (let tab = 1; tab <= 9; tab++)
          unbind.push(mod.keys.add({ key: `${prefix}${tab}`, when: "pane", run: () => void terminals.select(tab) }))
      } catch (error) {
        mod.notify(`Tab keys "${mod.settings.get("tabKeys")}" are not keys`, { level: "warning" })
        mod.log.warn("the tab keys setting is not a key", error)
      }
    }
    bindToggle()
    bindKeys()
    mod.settings.onChange("toggleKey", bindToggle)
    mod.settings.onChange("tabKeys", bindKeys)

    mod.commands.add({
      name: "terminal",
      description: "Show or hide your terminals; new opens another, a number switches to it",
      argumentHint: "[new|<number>]",
      run(args) {
        if (args === "new") {
          if (terminals.add()) pane.focus()
        } else if (/^\d+$/.test(args)) {
          if (terminals.select(Number(args))) pane.focus()
          else mod.notify(`There is no terminal ${args}`, { level: "warning" })
        } else toggle()
      },
    })

    // Pi takes no tools from YellowCode; there the terminals are the user's alone.
    if (mod.tools.supported) addTools(mod, terminals)
    addRows(mod)
    return () => terminals.closeAll()
  },
})
