// The version a provider's binary gives, against the oldest one YellowCode was tested with.

// Stands for a version text YellowCode cannot read. Such a provider still opens.
export const UNKNOWN_VERSION = "unknown"

const numbers = (version: string) =>
  version
    .split(".")
    .slice(0, 3)
    .map((part) => Number.parseInt(part, 10))

// What to tell of one older than `oldest`; nothing for any other, or for a version that cannot be read. An older one
// is not refused: none is known to fail, only none was tried.
export function olderWarning(name: string, version: string, oldest: string, update: string): string | undefined {
  const given = numbers(version)
  const least = numbers(oldest)
  const at = least.findIndex((part, index) => given[index] !== part)
  const older = at >= 0 && (given[at] ?? Number.NaN) < (least[at] ?? 0)
  if (!older) return undefined
  return `${name} ${version} is older than ${oldest}, the oldest version YellowCode was tested with. Update it with \`${update}\`.`
}
