import type { RGBA } from "@opentui/core"
import { providerColor } from "../theme/brand.ts"
import { theme } from "../theme/theme.ts"

// Its maker's brand color; an agent YellowCode does not know always gets the same one of the theme's agent colors.
export function agentColor(agent: string): RGBA {
  const brand = providerColor(agent, theme.rgb, theme.light)
  if (brand !== null) return brand === "text" ? theme.text : brand
  let place = 0
  for (let index = 0; index < agent.length; index++) place += agent.charCodeAt(index)
  return theme.agents[place % theme.agents.length] ?? theme.accent
}
