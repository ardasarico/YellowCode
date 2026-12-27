import { type Accessor, createEffect, createMemo, createSignal, on, untrack } from "solid-js"
import { type OneShot, type SessionTitle, titleSession } from "../session/titler.ts"
import type { Session } from "../session/types.ts"
import { itemsOf } from "../session/walk.ts"
import type { AppProps } from "./app.tsx"
import { settings } from "../settings/settings.ts"

// A bare /rename takes up the title the agent sets this soon after.
const ADOPT_TITLE_MS = 10_000

const words = (text: string) => text.replace(/\s+/g, " ").trim()

// A session listed without a title of its own goes by its first message.
const fromPrompt = ({ title, summary }: SessionTitle): boolean =>
  words(summary).startsWith(words(title).replace(/…$/, "").trim())

// The first title stays, with its summary: once there is one, nothing is asked any more. Until then it asks after every
// user message, one request at a time, then once more if messages arrived meanwhile.
// A message isCommand rules out (/model sonnet, /clear) names no work, so it neither asks nor counts.
function useSessionTitle(
  session: () => Session,
  ask: OneShot,
  enabled: () => boolean,
  initial?: SessionTitle,
  isCommand: (text: string) => boolean = () => false,
  free: (title: string) => string = (title) => title,
): Accessor<SessionTitle | null> {
  const [title, setTitle] = createSignal<SessionTitle | null>(initial ?? null)
  // A message held for another session is none of this one's.
  const work = () => itemsOf(session(), "user").filter((item) => !item.held && !untrack(() => isCommand(item.text)))
  const messages = createMemo(() => work().map((item) => item.text), [], {
    equals: (a, b) => a.length === b.length && a.every((text, index) => text === b[index]),
  })
  const conversation = () => session().conversation
  let settled = initial !== undefined && !fromPrompt(initial)
  let running = false
  let again = false

  async function refresh(): Promise<void> {
    if (running) {
      again = true
      return
    }
    running = true
    again = false
    const asked = untrack(conversation)
    // A request that throws must not leave `running` set, or no later message would ever refresh the title.
    const next = await titleSession(messages(), ask).catch(() => null)
    // A title for the conversation before a /clear would name the new one.
    if (next && asked === untrack(conversation)) {
      setTitle({ ...next, title: free(next.title) })
      settled = true
    }
    running = false
    if (again && !settled) void refresh()
  }

  createEffect(
    on(
      conversation,
      () => {
        settled = false
        setTitle(null)
      },
      { defer: true },
    ),
  )
  // A message sent from here on, not the history a resumed session starts with or an earlier part loaded in front.
  const last = createMemo(() => work().at(-1)?.id)
  createEffect(
    on(
      last,
      () => {
        if (!settled && enabled() && messages().length > 0) void refresh()
      },
      { defer: true },
    ),
  )
  return title
}

type TitleProps = Pick<
  AppProps,
  "session" | "caps" | "oneShot" | "readOnly" | "title" | "movedTitle" | "onTitle" | "onShownTitle" | "freeTitle"
>

// What makes YellowCode's own titles; undefined for an agent that is not asked for one.
export const titlerOf = (app: Pick<AppProps, "caps" | "oneShot">): OneShot | undefined =>
  app.caps.titler === false ? undefined : app.oneShot

// The title the session shows, whatever its source. `runsBuiltin`: the message is one of the agent's own commands.
export function useShownTitle(props: TitleProps, runsBuiltin: (text: string) => boolean, say: (text: string) => void) {
  const titler = () => titlerOf(props)
  const ownTitle = useSessionTitle(
    () => props.session,
    (prompt, cwd) => titler()?.(prompt, cwd) ?? Promise.resolve(null),
    () => titler() !== undefined && settings.sessionTitle === "yellowcode",
    untrack(() => props.readOnly ?? props.title ?? props.movedTitle),
    runsBuiltin,
    (title) => props.freeTitle?.(title) ?? title,
  )
  // A name given with /rename (or the one the agent makes for a bare /rename), and the title of a chat that moved here,
  // win over both sources until a /clear.
  const movedTitle = untrack(() => props.movedTitle?.title) || null
  const [renamed, setName] = createSignal<string | null>(movedTitle)
  const toAgentTitle = (name: string) => {
    if (props.caps.rename) props.onTitle?.(name)
  }
  let adoptTitleUntil = 0
  createEffect(
    on(
      () => props.session.conversation,
      () => {
        setName(null)
        adoptTitleUntil = 0
      },
      { defer: true },
    ),
  )
  // Sent again once the session's id is known: claude takes a title only after it said the id, which can be after the
  // /rename. An agent that never says one takes it at once.
  // A chat that moved gives its title once the user goes on with it, as the session is nothing before that.
  const begun = createMemo(() => movedTitle === null || itemsOf(props.session, "user").length > 0)
  createEffect(
    on(
      () => [renamed(), props.session.info?.id, begun()] as const,
      ([name, , ready]) => {
        if (name && ready) toAgentTitle(name)
      },
    ),
  )
  createEffect(
    on(
      () => props.session.agentTitle,
      (text) => {
        if (Date.now() > adoptTitleUntil || !text) return
        adoptTitleUntil = 0
        setName(text)
      },
      { defer: true },
    ),
  )
  const ownName = createMemo(() => ownTitle()?.title)
  createEffect(on(ownName, (name) => name && !renamed() && toAgentTitle(name), { defer: true }))
  // The agent's own title has no summary, so the sidebar shows the first message under it.
  const agentTitle = () => {
    const text = props.session.agentTitle
    return text === null ? null : { title: text, summary: "" }
  }
  // A resumed session shows the title it was listed under until the agent reports one, or a /clear starts over.
  const listedTitle = untrack(() => props.title) ?? null
  // claude carries a title over into the session a /clear starts, so YellowCode's own source shows only its own.
  // An agent that titles its own sessions shows its titles when YellowCode cannot make them.
  const sourceTitle = () =>
    props.readOnly ||
    (settings.sessionTitle === "yellowcode" && (props.caps.titles === "none" || titler() !== undefined))
      ? ownTitle()
      : (agentTitle() ?? (props.session.conversation === 0 ? listedTitle : null))
  const title = () => {
    const name = renamed()
    return name ? { title: name, summary: sourceTitle()?.summary ?? "" } : sourceTitle()
  }
  // Other sessions are told the agent's title while none shows here.
  createEffect(() => props.onShownTitle?.(title() ?? { title: props.session.agentTitle ?? "", summary: "" }))
  // A bare /rename for an agent that makes no name itself. False: there is nothing to make one from, or with.
  function nameByTitler(): boolean {
    const ask = titler()
    const messages = props.session.items.flatMap((id) => {
      const item = props.session.byId[id]
      return item?.kind === "user" && !item.held && !runsBuiltin(item.text) ? [item.text] : []
    })
    if (!ask || messages.length === 0) {
      say("Type the name after /rename")
      return false
    }
    const asked = props.session.conversation
    void titleSession(messages, ask)
      .catch(() => null)
      .then((next) => {
        // A name for the conversation before a /clear would name the new one.
        if (asked !== props.session.conversation) return
        if (next) setName(next.title)
        else say("Couldn't make a name · type one after /rename")
      })
    return true
  }
  return {
    title,
    setName,
    // The next title the agent tells is the name it made for a bare /rename.
    adoptNext: (): void => void (adoptTitleUntil = Date.now() + ADOPT_TITLE_MS),
    nameByTitler,
  }
}
