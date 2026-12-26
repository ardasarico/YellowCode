import { basename } from "node:path"
import { createSignal, Show, untrack } from "solid-js"
import { defineMod, type ModEvents, theme } from "yellowcode/mod"
import { DEFAULT_SERVER, isTopic, newTopic, send, serverOf, TOPIC_ENV } from "./ntfy.ts"

const MINUTE_MS = 60_000

const ASKS: Record<string, string> = {
  permission: "The agent needs your permission",
  question: "The agent has a question",
  plan: "The agent has a plan for you to approve",
}

export default defineMod({
  settings: {
    server: { type: "text", label: "Server", default: DEFAULT_SERVER, note: "an ntfy server of your own, or ntfy.sh" },
    turns: { type: "boolean", label: "Long turns", default: true, note: "also when a long turn ends or fails" },
    minutes: { type: "number", label: "A long turn", min: 1, max: 120, step: 1, default: 5, unit: "minutes or more" },
  },
  setup(mod) {
    const given = process.env[TOPIC_ENV]
    // The environment's comes first. None until /notify made one, as nobody listens to it before.
    const topic = () => {
      const now = given ?? mod.storage.get("topic")
      return isTopic(now) ? now : null
    }
    const ready = () => topic() !== null || given !== undefined
    const server = () => serverOf(mod.settings.get("server"))

    // Told once, and again only after a message went through.
    let told = false
    const failed = (why: string) => {
      mod.log.warn(`not sent: ${why}`)
      if (!told) mod.notify(`No notification sent: ${why}`, { level: "warning" })
      told = true
    }
    // Why it was not sent, or null. The name of the folder and the event are all that leaves this machine.
    const tell = async (message: string): Promise<string | null> => {
      const to = topic()
      if (to === null) return given === undefined ? "no topic yet, type /notify" : `${TOPIC_ENV} is not a topic name`
      const at = server()
      if (at === null) return "the server in the settings is not an address"
      return send(at, to, { title: basename(mod.cwd) || "YellowCode", message })
    }
    const tellAway = async (message: string): Promise<void> => {
      if (!mod.window.away() || !ready()) return
      const why = await tell(message)
      if (why === null) told = false
      else failed(why)
    }

    mod.events.on("ask-opened", ({ kind }) => void tellAway(ASKS[kind] ?? "The agent needs an answer"))
    mod.events.on("turn-end", ({ error, interrupted, durationMs }: ModEvents["turn-end"]) => {
      if (!mod.settings.get("turns") || interrupted) return
      if (durationMs < mod.settings.get("minutes") * MINUTE_MS) return
      void tellAway(error === null ? "The agent is done" : "The turn failed")
    })

    if (!ready() && mod.storage.get("hinted") !== true) {
      mod.storage.set("hinted", true)
      mod.notify("type /notify to connect your phone")
    }
    mod.commands.add({
      name: "notify",
      description: "Get notifications on your phone",
      run() {
        if (!ready()) mod.storage.set("topic", newTopic())
        const [shown, setShown] = createSignal(topic())
        const [state, setState] = createSignal<{ text: string; bad?: boolean } | null>(null)
        const test = async () => {
          setState({ text: "Sending…" })
          const why = await tell("Notifications work")
          setState(
            why === null ? { text: "Sent. It should be on your phone now." } : { text: `Not sent: ${why}`, bad: true },
          )
        }
        mod.dialogs.open({
          title: "Notifications on your phone",
          hints: [
            { key: "t", action: "test" },
            { key: "c", action: "copy link" },
            ...(given === undefined ? [{ key: "n", action: "new topic" }] : []),
          ],
          view(props) {
            untrack(() => props.onKey)((key) => {
              if (key.text === "t") void test()
              else if (key.text === "c")
                void mod.clipboard
                  .write(`${server() ?? DEFAULT_SERVER}/${topic() ?? ""}`)
                  .then((done) => setState(done ? { text: "Copied" } : { text: "Could not copy", bad: true }))
              else if (key.text === "n" && given === undefined) {
                mod.storage.set("topic", newTopic())
                setShown(topic())
                setState({ text: "New topic. Subscribe to it; the old one gets nothing more." })
              }
            })
            return (
              <box flexDirection="column" width={props.width}>
                <text fg={theme.text}>1. Install the ntfy app on your phone, from its app store or ntfy.sh.</text>
                <text fg={theme.text}>2. Subscribe in it to this topic:</text>
                <box paddingLeft={3} marginY={1}>
                  <text fg={theme.accent}>{shown() ?? `${TOPIC_ENV} is not a topic name`}</text>
                </box>
                <Show when={server() !== DEFAULT_SERVER}>
                  <text
                    fg={theme.text}
                    marginBottom={1}
                  >{`   on the server ${server() ?? "that is set, which is not an address"}`}</text>
                </Show>
                <text fg={theme.text}>3. Press t to send a test.</text>
                <text fg={theme.muted} marginTop={1}>
                  {`Sent while you are away from this window, when the agent needs an answer${
                    mod.settings.get("turns") ? " or a long turn ends" : ""
                  }: this folder's name and what happened, nothing of the conversation. Whoever knows the topic can read it.${
                    given === undefined ? "" : ` The topic comes from ${TOPIC_ENV}.`
                  }`}
                </text>
                <Show when={state()}>
                  {(now) => (
                    <text fg={now().bad ? theme.error : theme.success} marginTop={1}>
                      {now().text}
                    </text>
                  )}
                </Show>
              </box>
            )
          },
        })
      },
    })
  },
})
