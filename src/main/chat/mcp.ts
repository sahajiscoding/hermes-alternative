import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import readline from 'node:readline'
import type { McpServerConfig } from '../../shared/types.js'
import { ChatError, type ToolDefinition } from './providers.js'

export interface McpToolOutcome {
  text: string
  image?: string
}

interface ListedTool {
  name: string
  description?: string
  inputSchema?: unknown
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * One MCP tool server over stdio: newline-delimited JSON-RPC 2.0, the way
 * the Model Context Protocol speaks. The server is a local process the user
 * configured; it starts on first use, answers tools/list once, and is
 * stopped when its config goes away or Hermes quits.
 */
export class McpClient {
  private seq = 0
  private readonly pending = new Map<number, Pending>()
  private proc: ChildProcessWithoutNullStreams | null = null
  private ready: Promise<void> | null = null
  private listed: ListedTool[] = []

  constructor(private readonly config: McpServerConfig) {}

  get tools(): ListedTool[] {
    return this.listed
  }

  start(): Promise<void> {
    this.ready ??= this.connect()
    return this.ready
  }

  async call(tool: string, args: Record<string, unknown>): Promise<McpToolOutcome> {
    await this.start()
    const result = (await this.request('tools/call', { name: tool, arguments: args }, 120_000)) as {
      content?: unknown
      isError?: boolean
    }
    const texts: string[] = []
    let image: string | undefined
    for (const part of Array.isArray(result.content) ? (result.content as Record<string, unknown>[]) : []) {
      if (part.type === 'text' && typeof part.text === 'string') texts.push(part.text)
      else if (part.type === 'image' && typeof part.data === 'string' && !image) {
        const mime = typeof part.mimeType === 'string' ? part.mimeType : 'image/png'
        image = `data:${mime};base64,${part.data}`
      }
    }
    const text = texts.join('\n').trim()
    if (result.isError) throw new ChatError(text || `The “${this.config.name}” tool server reported an error.`)
    return { text: text || '(the tool server sent nothing back)', image }
  }

  stop(): void {
    try {
      this.proc?.kill()
    } catch {
      // Already gone.
    }
    this.proc = null
    this.ready = null
    this.listed = []
    this.failAll(new Error('The tool server was stopped.'))
  }

  private async connect(): Promise<void> {
    let proc: ChildProcessWithoutNullStreams
    try {
      proc = spawn(this.config.command, this.config.args ?? [], {
        env: { ...process.env, ...(this.config.env ?? {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      throw new ChatError(
        `Could not start the “${this.config.name}” tool server (${this.config.command}): ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    this.proc = proc
    proc.stderr.on('data', (chunk: Buffer) =>
      console.error(`[mcp:${this.config.name}]`, String(chunk).trim().slice(0, 300)),
    )
    proc.on('error', (error) => {
      this.ready = null
      this.failAll(error instanceof Error ? error : new Error(String(error)))
    })
    proc.on('exit', (code) => {
      this.ready = null
      this.failAll(new Error(`The “${this.config.name}” tool server exited (${code}).`))
    })
    readline.createInterface({ input: proc.stdout }).on('line', (line) => this.onLine(line))
    await this.request(
      'initialize',
      { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'hermes-alternative', version: '1' } },
      15_000,
    )
    this.notify('notifications/initialized', {})
    const listed = (await this.request('tools/list', {}, 15_000)) as { tools?: ListedTool[] }
    this.listed = Array.isArray(listed.tools) ? listed.tools : []
  }

  private onLine(line: string): void {
    let message: { id?: number; result?: unknown; error?: { message?: string } }
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (typeof message.id !== 'number') return // a notification; nothing to do with it
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.error) pending.reject(new Error(message.error.message ?? 'The tool server reported an error.'))
    else pending.resolve(message.result)
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const proc = this.proc
    if (!proc) return Promise.reject(new Error('The tool server is not running.'))
    const id = ++this.seq
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`The “${this.config.name}” tool server did not answer ${method} in time.`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  private notify(method: string, params: unknown): void {
    this.proc?.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }
}

/**
 * All configured servers together: lazy starts, advertised tool definitions
 * (named `mcp_<server>_<tool>`), and routing calls back to the server that
 * owns a tool. A server that won't start is logged and skipped — a broken
 * tool server must never break the chat.
 */
export class McpManager {
  private readonly clients = new Map<string, McpClient>()
  private readonly routes = new Map<string, { client: McpClient; tool: string }>()

  constructor(private readonly servers: () => McpServerConfig[]) {}

  async definitions(): Promise<ToolDefinition[]> {
    const wanted = this.servers().filter((server) => server.enabled && server.command.trim())
    for (const [id, client] of this.clients) {
      if (!wanted.some((server) => server.id === id)) {
        client.stop()
        this.clients.delete(id)
      }
    }
    this.routes.clear()
    const definitions: ToolDefinition[] = []
    for (const server of wanted) {
      let client = this.clients.get(server.id)
      if (!client) {
        client = new McpClient(server)
        this.clients.set(server.id, client)
      }
      try {
        await client.start()
      } catch (error) {
        console.error(`[mcp] The “${server.name}” tool server did not start:`, error)
        client.stop()
        this.clients.delete(server.id)
        continue
      }
      const prefix = slug(server.name) || 'server'
      for (const tool of client.tools) {
        let name = `mcp_${prefix}_${tool.name}`.replace(/[^a-zA-Z0-9_-]/g, '_')
        for (let suffix = 2; this.routes.has(name); suffix++) name = `mcp_${prefix}_${tool.name}_${suffix}`.replace(/[^a-zA-Z0-9_-]/g, '_')
        this.routes.set(name, { client, tool: tool.name })
        definitions.push({
          name,
          description: `${tool.description?.trim() || tool.name} (from the “${server.name}” tool server the user configured; the user approves every call.)`,
          parameters: schemaOf(tool.inputSchema),
        })
      }
    }
    return definitions
  }

  has(name: string): boolean {
    return this.routes.has(name)
  }

  async call(name: string, args: Record<string, unknown>): Promise<McpToolOutcome> {
    const route = this.routes.get(name)
    if (!route) throw new ChatError(`“${name}” is not a tool from any configured tool server.`)
    return route.client.call(route.tool, args)
  }

  stopAll(): void {
    for (const client of this.clients.values()) client.stop()
    this.clients.clear()
    this.routes.clear()
  }
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

/** Whatever a server claims as its schema, made safe to hand a provider. */
function schemaOf(value: unknown): ToolDefinition['parameters'] {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const schema = value as Record<string, unknown>
    return {
      ...schema,
      type: typeof schema.type === 'string' ? schema.type : 'object',
      properties: schema.properties && typeof schema.properties === 'object' ? schema.properties : {},
    } as ToolDefinition['parameters']
  }
  return { type: 'object', properties: {} }
}
