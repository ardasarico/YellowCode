// What the agents that speak JSON-RPC share.
export type RpcId = number | string

export class RpcError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(`${method}: ${message} (${code})`)
  }
}
