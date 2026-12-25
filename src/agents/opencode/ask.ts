// A request to opencode and what came of it.
import { z } from "zod"
import type { Outcome } from "../../agent/ids.ts"
import type { Query, Request, Transport } from "./transport.ts"
import { type Answer, answerOf } from "./wire/envelope.ts"

// Null when no answer came.
export async function ask<T extends z.ZodType>(
  transport: Transport,
  request: Request,
  schema: T,
): Promise<Answer<z.output<T>> | null> {
  const reply = await transport.request(request).catch(() => null)
  return reply ? answerOf(reply, schema, request.path) : null
}

export const get = <T extends z.ZodType>(transport: Transport, path: string, schema: T, query?: Query) =>
  ask(transport, { method: "GET", path, query }, schema)

// For a request whose answer says no more than whether opencode took it.
export const act = (transport: Transport, request: Request): Promise<Answer<unknown> | null> =>
  ask(transport, request, z.unknown())

// opencode's own words for a refusal, else ours.
export const problemIn = (answer: Answer<unknown> | null, ours: string): string =>
  answer?.kind === "error" && answer.message ? answer.message : ours

export const outcomeOf = (answer: Answer<unknown> | null, refused: string): Outcome =>
  answer?.kind === "ok" ? { ok: true, note: null } : { ok: false, problem: problemIn(answer, refused) }

// For the log.
export const statusIn = (answer: Answer<unknown> | null): number | string =>
  answer?.kind === "error" ? answer.status : "no answer"
