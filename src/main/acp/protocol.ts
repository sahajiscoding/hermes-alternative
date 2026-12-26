import type { Readable, Writable } from 'node:stream'

/**
 * Agent Client Protocol, spoken over a pipe. Sesori's bridge launches
 * `Hermes.exe acp` and talks to it here, which is how a phone drives this app.
 *
 * The same protocol is what Zed's agent panel and any other ACP client use, so
 * nothing below is Sesori-specific: newline-delimited JSON-RPC 2.0, requests in
 * both directions, notifications that never expect an answer.
 */

export const ACP_PROTOCOL_VERSION = 1

/** JSON-RPC error codes the protocol, not the app, defines. */
export const RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const

export type RpcId = number | string

export interface RpcFailureBody {
  code: number
  message: string
  data?: unknown
}

/** Thrown by a handler to answer with a specific JSON-RPC error. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}

type Handler = (params: Record<string, unknown>) => Promise<unknown> | unknown
type NotificationHandler = (params: Record<string, unknown>) => void
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

/**
 * One end of an ACP conversation. Frames are newline-delimited JSON, and any
 * line that isn't a JSON object is dropped: a stray console message from the
 * app must never take the session down.
 */
export class RpcConnection {
  private nextId = 1
  private buffer = ''
  private readonly waiting = new Map<RpcId, Pending>()
  private readonly requests = new Map<string, Handler>()
  private readonly notifications = new Map<string, NotificationHandler>()
  private closedReason: Error | null = null

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    /** Called with anything written to stderr, for the ACP mode's log. */
    private readonly log?: (line: string) => void,
  ) {
    input.setEncoding?.('utf8')
    input.on('data', (chunk: string | Buffer) => this.receive(chunk.toString()))
    input.on('end', () => this.fail(new Error('The client closed the connection.')))
    input.on('close', () => this.fail(new Error('The client closed the connection.')))
    input.on('error', (error: Error) => this.fail(error))
  }

  /** Answers a request the client sends. Only one handler per method. */
  onRequest(method: string, handler: Handler): void {
    this.requests.set(method, handler)
  }

  /** Listens for a notification. It never gets an answer. */
  onNotification(method: string, handler: NotificationHandler): void {
    this.notifications.set(method, handler)
  }

  /** Sends a request and resolves with its result. */
  request(method: string, params?: unknown): Promise<unknown> {
    if (this.closedReason) return Promise.reject(this.closedReason)
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** Sends a notification. Failures go to the log: nobody is waiting for an answer. */
  notify(method: string, params?: unknown): void {
    if (this.closedReason) return
    this.write({ jsonrpc: '2.0', method, params })
  }

  /** Ends the connection, failing anything still waiting. */
  close(reason = 'The connection closed.'): void {
    this.fail(new Error(reason))
  }

  private write(frame: Record<string, unknown>): void {
    try {
      this.output.write(`${JSON.stringify(frame)}\n`)
    } catch (error) {
      this.fail(error as Error)
    }
  }

  private fail(error: Error): void {
    if (this.closedReason) return
    this.closedReason = error
    for (const { reject } of this.waiting.values()) reject(error)
    this.waiting.clear()
  }

  private receive(chunk: string): void {
    this.buffer += chunk
    let at = this.buffer.indexOf('\n')
    while (at >= 0) {
      const line = this.buffer.slice(0, at).trim()
      this.buffer = this.buffer.slice(at + 1)
      if (line) this.dispatch(line)
      at = this.buffer.indexOf('\n')
    }
    // A client that never sends a newline must not grow the buffer forever.
    if (this.buffer.length > 8_000_000) this.buffer = ''
  }

  private dispatch(line: string): void {
    let frame: Record<string, unknown>
    try {
      const parsed = JSON.parse(line) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      frame = parsed as Record<string, unknown>
    } catch {
      this.log?.(`[acp] dropped a line that wasn't JSON: ${line.slice(0, 200)}`)
      return
    }

    const id = frame.id as RpcId | undefined
    const method = typeof frame.method === 'string' ? frame.method : undefined
    const params = (frame.params ?? {}) as Record<string, unknown>

    // An answer to something we asked.
    if (method === undefined) {
      if (id === undefined || id === null) return
      const pending = this.waiting.get(id)
      this.waiting.delete(id)
      if (!pending) return
      const error = frame.error as RpcFailureBody | undefined
      if (error) pending.reject(new RpcError(error.code, error.message, error.data))
      else pending.resolve(frame.result)
      return
    }

    if (id === undefined || id === null) {
      const handler = this.notifications.get(method)
      if (!handler) return
      try {
        handler(params)
      } catch (error) {
        this.log?.(`[acp] notification ${method} failed: ${(error as Error).message}`)
      }
      return
    }

    void this.answer(id, method, params)
  }

  private async answer(id: RpcId, method: string, params: Record<string, unknown>): Promise<void> {
    const handler = this.requests.get(method)
    if (!handler) {
      this.write({
        jsonrpc: '2.0',
        id,
        error: { code: RPC_ERRORS.methodNotFound, message: `“${method}” isn’t supported here.` },
      })
      return
    }
    try {
      this.write({ jsonrpc: '2.0', id, result: (await handler(params)) ?? null })
    } catch (error) {
      const failure =
        error instanceof RpcError
          ? { code: error.code, message: error.message, data: error.data }
          : { code: RPC_ERRORS.internal, message: (error as Error).message }
      this.write({ jsonrpc: '2.0', id, error: failure })
    }
  }
}
