// The title itself, or with the first number from 2 on that makes it unlike every one in `taken`.
export function freeTitle(title: string, taken: readonly string[]): string {
  const names = new Set(taken.map((one) => one.toLowerCase()))
  let free = title
  for (let n = 2; names.has(free.toLowerCase()); n++) free = `${title} ${n}`
  return free
}
