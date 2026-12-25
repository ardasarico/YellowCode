// The entry: the command line first, and the app only when it is the app that was asked for.
import { commandLine } from "./command-line.ts"

await commandLine()
await import("../index.tsx")
