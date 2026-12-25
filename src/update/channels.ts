import { z } from "zod"
import { parseJson } from "../json.ts"

export const CHANNELS = ["stable", "beta"] as const
export type Channel = (typeof CHANNELS)[number]

// x.y.z, or a semver prerelease such as 1.0.0-rc.1. Versions up to 0.8 take only x.y.z and x.y.z-beta.N, and drop the
// whole file over any other name, so tools/release.ts writes no other into channels.json.
const ID = "(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)"
export const SEMVER = new RegExp(`^\\d+\\.\\d+\\.\\d+(?:-${ID}(?:\\.${ID})*)?$`)

// What tools/release.ts writes in "format". Raised when the file's meaning changes; nothing is refused over it.
export const CHANNELS_FORMAT = 1

const asset = (protocol: RegExp) =>
  z.object({
    url: z.url({ protocol }),
    sha256: z.string().regex(/^[0-9a-f]{64}$/, "must be 64 hex characters"),
  })

const release = (Asset: ReturnType<typeof asset>) =>
  z.object({
    version: z.string().regex(SEMVER, "must be a version like 1.2.3 or 1.2.3-beta.4"),
    commit: z.string().regex(/^[0-9a-f]{40}$/, "must be a full 40-character commit SHA"),
    // The bundle hash of the commit (tools/build.ts), so a stable rebuild can prove it holds the beta's code.
    bundle: z.string().regex(/^[0-9a-f]{64}$/, "must be 64 hex characters"),
    assets: z.object({ "darwin-arm64": Asset, "darwin-x64": Asset, "linux-x64": Asset, "linux-arm64": Asset }),
  })

const Release = release(asset(/^https$/))
// A channel file read from disk for a test may point at files on disk too.
const LocalRelease = release(asset(/^(?:https|file)$/))

export type Release = z.output<typeof Release>
export type Platform = keyof Release["assets"]
export type Channels = Record<Channel, Release | null>
// `problems` names the entries that could not be read; they count as empty.
export type ChannelsResult = { ok: true; channels: Channels; problems: string[] } | { ok: false; problem: string }

// Unknown fields are ignored, and one channel that cannot be read leaves the other.
export function parseChannels(text: string, local = false): ChannelsResult {
  const json = parseJson(text)
  if (!json.ok) return { ok: false, problem: "channels.json is not valid JSON" }
  const file = z.record(z.string(), z.unknown()).safeParse(json.value).data
  if (!file) return { ok: false, problem: "channels.json: file: must be an object" }
  const problems: string[] = []
  const read = (channel: Channel): Release | null => {
    if (file[channel] === null) return null
    const parsed = (local ? LocalRelease : Release).safeParse(file[channel])
    if (parsed.success) return parsed.data
    const issue = parsed.error.issues[0]
    const path = [channel, ...(issue?.path ?? [])].join(".")
    problems.push(`channels.json: ${path}: ${issue?.message ?? "invalid"}`)
    return null
  }
  const channels = { stable: read("stable"), beta: read("beta") }
  const [problem] = problems
  if (problem && !channels.stable && !channels.beta) return { ok: false, problem }
  return { ok: true, channels, problems }
}
