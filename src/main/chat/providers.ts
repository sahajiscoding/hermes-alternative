import type { ModelInfo, ProviderId } from '../../shared/types.js'

export interface Credentials {
  key?: string
  baseUrl?: string
}

/** A tool as it is offered to the model. `parameters` is a JSON Schema object. */
export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
}

/** A tool the model asked the app to run. */
export interface ToolCall {
  id: string
  name: string
  input: Record<string, unknown>
  /** Set when the model's arguments weren't valid JSON. */
  error?: string
}

export interface ProviderDefinition {
  id: ProviderId
  name: string
  needs: 'key' | 'url' | 'url-and-key'
  keyUrl?: string
  defaultBaseUrl: string
  protocol: 'openai' | 'anthropic'
  /** Turns the address the user typed into the API root. */
  apiRoot?: (baseUrl: string) => string
  /** Endpoint that rejects a bad key, for providers whose model list is public. */
  keyCheckPath?: string
  chatModel?: (id: string) => boolean
}

/** Things every provider lists next to its chat models. */
const NOT_CHAT =
  /embed|tts|speech|whisper|transcri|dall-e|image|\bveo|\bsora|audio|realtime|\blive\b|moderation|guard|rerank|orpheus|\baqa\b/i

export const PROVIDERS: ProviderDefinition[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    needs: 'key',
    keyUrl: 'https://platform.claude.com/settings/keys',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    protocol: 'anthropic',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    needs: 'key',
    keyUrl: 'https://platform.openai.com/api-keys',
    defaultBaseUrl: 'https://api.openai.com/v1',
    protocol: 'openai',
    // Pro, Codex and deep-research models only answer on the Responses API.
    chatModel: (id) =>
      /^(gpt-|o\d|chatgpt)/.test(id) &&
      !/-pro\b|codex|deep-research|instruct|search|computer-use/.test(id),
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    needs: 'key',
    keyUrl: 'https://aistudio.google.com/apikey',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    protocol: 'openai',
    chatModel: (id) => /^(gemini|gemma)/.test(id),
  },
  {
    id: 'groq',
    name: 'Groq',
    needs: 'key',
    keyUrl: 'https://console.groq.com/keys',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    protocol: 'openai',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    needs: 'key',
    keyUrl: 'https://openrouter.ai/settings/keys',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    protocol: 'openai',
    keyCheckPath: '/key',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    needs: 'key',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    defaultBaseUrl: 'https://api.deepseek.com',
    protocol: 'openai',
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    needs: 'key',
    keyUrl: 'https://console.mistral.ai/api-keys',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    protocol: 'openai',
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    needs: 'key',
    keyUrl: 'https://console.x.ai',
    defaultBaseUrl: 'https://api.x.ai/v1',
    protocol: 'openai',
    chatModel: (id) => !/imagine/.test(id),
  },
  {
    id: 'cerebras',
    name: 'Cerebras',
    needs: 'key',
    keyUrl: 'https://cloud.cerebras.ai',
    defaultBaseUrl: 'https://api.cerebras.ai/v1',
    protocol: 'openai',
  },
  {
    id: 'moonshot',
    name: 'Moonshot (Kimi)',
    needs: 'key',
    keyUrl: 'https://platform.moonshot.ai/console/api-keys',
    defaultBaseUrl: 'https://api.moonshot.ai/v1',
    protocol: 'openai',
  },
  {
    id: 'ollama',
    name: 'Ollama (this PC)',
    needs: 'url',
    keyUrl: 'https://ollama.com/download',
    defaultBaseUrl: 'http://127.0.0.1:11434',
    protocol: 'openai',
    apiRoot: (url) => `${url.replace(/\/v1$/, '')}/v1`,
  },
  {
    id: 'custom',
    name: 'Other (OpenAI-compatible)',
    needs: 'url-and-key',
    defaultBaseUrl: '',
    protocol: 'openai',
  },
]

export const providerById = (id: ProviderId): ProviderDefinition => {
  const found = PROVIDERS.find((provider) => provider.id === id)
  if (!found) throw new ChatError(`Unknown provider: ${id}`)
  return found
}

/** An error whose message is written for the person using the app. */
export class ChatError extends Error {}

export type Fetch = typeof globalThis.fetch

export function normalizeBaseUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '')
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    throw new ChatError('That address isn’t valid. It should look like http://127.0.0.1:11434.')
  }
  if (!url.hostname) throw new ChatError('That address is missing a host name.')
  return withScheme
}

function apiRoot(provider: ProviderDefinition, credentials: Credentials): string {
  const base = credentials.baseUrl || provider.defaultBaseUrl
  if (!base) throw new ChatError(`Add the server address for ${provider.name} in Settings.`)
  return provider.apiRoot ? provider.apiRoot(base) : base
}

function headers(provider: ProviderDefinition, credentials: Credentials): Record<string, string> {
  if (provider.protocol === 'anthropic') {
    return { 'x-api-key': credentials.key ?? '', 'anthropic-version': '2026-10-21' }
  }
  return credentials.key ? { authorization: `Bearer ${credentials.key}` } : {}
}

async function request(
  provider: ProviderDefinition,
  credentials: Credentials,
  path: string,
  init: RequestInit,
  fetcher: Fetch,
): Promise<Response> {
  const url = apiRoot(provider, credentials) + path
  let response: Response
  try {
    response = await fetcher(url, {
      ...init,
      headers: { ...headers(provider, credentials), ...init.headers },
    })
  } catch (error) {
    if (init.signal?.aborted && init.signal.reason?.name !== 'TimeoutError') throw error
    const host = new URL(url).host
    throw new ChatError(
      provider.id === 'ollama'
        ? `Nothing answered at ${host}. Start Ollama, then try again.`
        : `Couldn’t reach ${host}. Check your connection and try again.`,
    )
  }
  if (!response.ok) throw await describeFailure(provider, response)
  return response
}

async function describeFailure(provider: ProviderDefinition, response: Response): Promise<ChatError> {
  const body = await response.text().catch(() => '')
  const detail = errorDetail(body)
  const { status } = response
  const withDetail = (message: string) => new ChatError(detail ? `${message}\n${detail}` : message)

  if (status === 401) return withDetail(`${provider.name} rejected the API key. Check that it’s complete and still active.`)
  if (status === 402) return withDetail(`Your ${provider.name} account is out of credit.`)
  if (status === 429) return withDetail(`${provider.name} is rate-limiting this key, or its quota has run out.`)
  if (status >= 500) return withDetail(`${provider.name} is having trouble right now (${status}). Try again in a moment.`)
  return withDetail(`${provider.name} refused the request (${status}).`)
}

function errorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body)
    const source = Array.isArray(parsed) ? parsed[0] : parsed
    const message = source?.error?.message ?? source?.message ?? source?.error
    return typeof message === 'string' ? message.slice(0, 500) : ''
  } catch {
    return ''
  }
}

/** Lists chat models. Also how a new key gets checked, so it must fail on a bad one. */
export async function listModels(
  provider: ProviderDefinition,
  credentials: Credentials,
  fetcher: Fetch,
): Promise<ModelInfo[]> {
  const init = { signal: AbortSignal.timeout(20_000) }
  if (provider.keyCheckPath) await request(provider, credentials, provider.keyCheckPath, init, fetcher)

  const path = provider.protocol === 'anthropic' ? '/models?limit=1000' : '/models'
  const response = await request(provider, credentials, path, init, fetcher)
  const body = (await response.json().catch(() => null)) as { data?: unknown } | null
  if (!body || !Array.isArray(body.data)) {
    throw new ChatError(`${provider.name} answered, but not with a list of models. Check the address.`)
  }

  const entries = (body.data as Record<string, unknown>[])
    .filter((entry) => typeof entry?.id === 'string')
    .map((entry) => ({
      id: (entry.id as string).replace(/^models\//, ''),
      name: (entry.display_name ?? entry.name) as string | undefined,
      created: typeof entry.created === 'number' ? entry.created : 0,
      maxOutput: typeof entry.max_tokens === 'number' && entry.max_tokens > 0 ? entry.max_tokens : undefined,
    }))
    .filter(({ id }) => !NOT_CHAT.test(id) && (provider.chatModel?.(id) ?? true))

  // Hide "model-2026-01-31" when plain "model" is listed too.
  const ids = new Set(entries.map((entry) => entry.id))
  return entries
    .filter(({ id }) => {
      const undated = id.replace(/-(\d{4}-\d{2}-\d{2}|\d{8})$/, '')
      return undated === id || !ids.has(undated)
    })
    .sort((a, b) => b.created - a.created)
    .map(({ id, name, maxOutput }) => ({ id, name: name || id, ...(maxOutput && { maxOutput }) }))
}

export type WirePart =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaType: string; data: string }

export type WireMessage =
  | { role: 'user'; content: string | WirePart[] }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string | WirePart[] }

export interface StreamRequest {
  model: string
  maxOutput?: number
  system: string
  messages: WireMessage[]
  /** Left out when the chat has no folder, so a plain chat never sees a tool. */
  tools?: ToolDefinition[]
  signal: AbortSignal
}

/** What arrives while a reply streams: what it says, what it thinks, and what it asks the app to do. */
export type ReplyChunk =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'toolCall'; call: ToolCall }
  | { kind: 'usage'; input?: number; output?: number }

/**
 * Yields reply text, thinking and finished tool calls, in the order they arrive.
 * Returns 'length' when the model ran out of output tokens.
 */
export async function* streamReply(
  provider: ProviderDefinition,
  credentials: Credentials,
  input: StreamRequest,
  fetcher: Fetch,
): AsyncGenerator<ReplyChunk, 'length' | undefined> {
  const anthropic = provider.protocol === 'anthropic'
  const response = await request(
    provider,
    credentials,
    anthropic ? '/messages' : '/chat/completions',
    {
      method: 'POST',
      signal: input.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(anthropic ? anthropicBody(input) : openAiBody(input)),
    },
    fetcher,
  )
  if (!response.body) throw new ChatError(`${provider.name} sent an empty reply.`)

  let cutOff: 'length' | undefined
  // Tool arguments arrive in pieces, and only make sense once the block is done.
  const partial = new Map<number, { id: string; name: string; args: string }>()
  let openBlock: { id: string; name: string; args: string } | null = null

  for await (const data of sseData(response.body)) {
    if (data === '[DONE]') break
    let event: any
    try {
      event = JSON.parse(data)
    } catch {
      continue
    }

    if (event.error) {
      const message = typeof event.error === 'string' ? event.error : event.error.message
      throw new ChatError(`${provider.name} stopped partway.\n${message ?? ''}`.trim())
    }

    if (anthropic) {
      if (event.type === 'message_start' && typeof event.message?.usage?.input_tokens === 'number') {
        yield { kind: 'usage', input: event.message.usage.input_tokens }
      }
      if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
        openBlock = { id: event.content_block.id, name: event.content_block.name, args: '' }
      }
      if (event.type === 'content_block_delta') {
        const delta = event.delta
        if (delta?.type === 'text_delta' && delta.text) yield { kind: 'text', text: delta.text }
        if (delta?.type === 'thinking_delta' && delta.thinking) yield { kind: 'thinking', text: delta.thinking }
        if (delta?.type === 'input_json_delta' && openBlock) openBlock.args += delta.partial_json ?? ''
      }
      if (event.type === 'content_block_stop' && openBlock) {
        yield { kind: 'toolCall', call: toCall(openBlock.id, openBlock.name, openBlock.args) }
        openBlock = null
      }
      if (event.type === 'message_delta') {
        if (typeof event.usage?.output_tokens === 'number') yield { kind: 'usage', output: event.usage.output_tokens }
        if (event.delta?.stop_reason === 'max_tokens') cutOff = 'length'
        if (event.delta?.stop_reason === 'refusal') throw new ChatError('The model declined to answer this.')
      }
    } else {
      if (event.usage?.prompt_tokens != null || event.usage?.completion_tokens != null) {
        yield { kind: 'usage', input: event.usage?.prompt_tokens, output: event.usage?.completion_tokens }
      }
      const choice = event.choices?.[0]
      const delta = choice?.delta
      if (delta?.content) yield { kind: 'text', text: delta.content }
      // Providers disagree on what to call a model's reasoning, so take any of them.
      const thought =
        delta?.reasoning_content ??
        (typeof delta?.reasoning === 'string' ? delta.reasoning : undefined) ??
        (Array.isArray(delta?.reasoning_details)
          ? delta.reasoning_details.map((part: any) => part?.text).filter(Boolean).join('')
          : undefined)
      if (thought) yield { kind: 'thinking', text: thought }
      for (const call of delta?.tool_calls ?? []) {
        const index = call.index ?? 0
        const entry = partial.get(index) ?? { id: '', name: '', args: '' }
        if (call.id) entry.id = call.id
        if (call.function?.name) entry.name = call.function.name
        if (call.function?.arguments) entry.args += call.function.arguments
        partial.set(index, entry)
      }
      if (choice?.finish_reason === 'length') cutOff = 'length'
      if (choice?.finish_reason === 'content_filter') {
        throw new ChatError(`${provider.name}’s content filter stopped this reply.`)
      }
    }
  }

  // OpenAI-style streams never say a call is finished, so they're all handed over at the end.
  for (const [, entry] of [...partial.entries()].sort(([a], [b]) => a - b)) {
    yield { kind: 'toolCall', call: toCall(entry.id || `call_${entry.name}`, entry.name, entry.args) }
  }
  return cutOff
}

function toCall(id: string, name: string, args: string): ToolCall {
  const text = args.trim()
  if (!text) return { id, name, input: {} }
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { id, name, input: parsed }
    return { id, name, input: {}, error: `The arguments for ${name} weren’t a set of named values.` }
  } catch {
    return { id, name, input: {}, error: `The arguments for ${name} weren’t valid JSON.` }
  }
}

function openAiBody(input: StreamRequest): Record<string, unknown> {
  return {
    model: input.model,
    messages: [
      { role: 'system', content: input.system },
      ...input.messages.map((message) => {
        if (message.role === 'tool')
          return { role: 'tool', tool_call_id: message.toolCallId, content: openAiContent(message.content) }
        if (message.role === 'assistant' && message.toolCalls?.length) {
          return {
            role: 'assistant',
            content: message.content || null,
            tool_calls: message.toolCalls.map((call) => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: JSON.stringify(call.input) },
            })),
          }
        }
        return { role: message.role, content: openAiContent(message.content) }
      }),
    ],
    stream: true,
    stream_options: { include_usage: true },
    ...(input.tools?.length && {
      tools: input.tools.map(({ name, description, parameters }) => ({
        type: 'function',
        function: { name, description, parameters },
      })),
    }),
  }
}

function anthropicBody(input: StreamRequest): Record<string, unknown> {
  const messages: { role: 'user' | 'assistant'; content: unknown }[] = []
  for (const message of input.messages) {
    if (message.role === 'tool') {
      // Results for one turn go back together, in a single user message.
      const result = {
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content: typeof message.content === 'string' ? message.content : anthropicContent(message.content),
      }
      const last = messages.at(-1)
      if (last?.role === 'user' && Array.isArray(last.content) && (last.content as any[])[0]?.type === 'tool_result') {
        ;(last.content as unknown[]).push(result)
      } else messages.push({ role: 'user', content: [result] })
    } else if (message.role === 'assistant' && message.toolCalls?.length) {
      messages.push({
        role: 'assistant',
        content: [
          ...(message.content ? [{ type: 'text', text: message.content }] : []),
          ...message.toolCalls.map((call) => ({ type: 'tool_use', id: call.id, name: call.name, input: call.input })),
        ],
      })
    } else {
      messages.push({ role: message.role, content: anthropicContent(message.content) })
    }
  }
  return {
    model: input.model,
    max_tokens: Math.min(input.maxOutput ?? 8192, 32_000),
    system: input.system,
    messages,
    stream: true,
    ...(input.tools?.length && {
      tools: input.tools.map(({ name, description, parameters }) => ({
        name,
        description,
        input_schema: parameters,
      })),
    }),
  }
}

/** Reads the `data:` payloads out of a server-sent event stream. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (line.startsWith('data:')) yield line.slice(5).trim()
    }
  }
  if (buffer.startsWith('data:')) yield buffer.slice(5).trim()
}

/** Neutral parts become each provider's image shape. */
function openAiContent(content: string | WirePart[]): unknown {
  if (typeof content === 'string') return content
  return content.map((part) =>
    part.type === 'text'
      ? { type: 'text', text: part.text }
      : { type: 'image_url', image_url: { url: `data:${part.mediaType};base64,${part.data}` } },
  )
}

function anthropicContent(content: string | WirePart[]): unknown {
  if (typeof content === 'string') return content
  return content.map((part) =>
    part.type === 'text'
      ? { type: 'text', text: part.text }
      : { type: 'image', source: { type: 'base64', media_type: part.mediaType, data: part.data } },
  )
}
