import type { z } from "zod"

// What a tool of ours tells the model about input it cannot take.
export const invalidInput = (error: z.ZodError): string =>
  `Invalid input: ${error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ")}.`
