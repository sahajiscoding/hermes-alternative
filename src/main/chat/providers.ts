import type { ModelInfo, ProviderId } from '../../shared/types.js'

export interface Credentials {
  key?: string
  baseUrl?: string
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

export interface WireMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface StreamRequest {
  model: string
  maxOutput?: number
  system: string
  messages: WireMessage[]
  signal: AbortSignal
}

/** Yields reply text. Returns 'length' when the model ran out of output tokens. */
export async function* streamReply(
  provider: ProviderDefinition,
  credentials: Credentials,
  input: StreamRequest,
  fetcher: Fetch,
): AsyncGenerator<string, 'length' | undefined> {
  const anthropic = provider.protocol === 'anthropic'
  const response = await request(
    provider,
    credentials,
    anthropic ? '/messages' : '/chat/completions',
    {
      method: 'POST',
      signal: input.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        anthropic
          ? {
              model: input.model,
              max_tokens: Math.min(input.maxOutput ?? 8192, 32_000),
              system: input.system,
              messages: input.messages,
              stream: true,
            }
          : {
              model: input.model,
              messages: [{ role: 'system', content: input.system }, ...input.messages],
              stream: true,
            },
      ),
    },
    fetcher,
  )
  if (!response.body) throw new ChatError(`${provider.name} sent an empty reply.`)

  let cutOff: 'length' | undefined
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
      if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') yield event.delta.text
      if (event.type === 'message_delta') {
        if (event.delta?.stop_reason === 'max_tokens') cutOff = 'length'
        if (event.delta?.stop_reason === 'refusal') throw new ChatError('The model declined to answer this.')
      }
    } else {
      const choice = event.choices?.[0]
      if (choice?.delta?.content) yield choice.delta.content
      if (choice?.finish_reason === 'length') cutOff = 'length'
      if (choice?.finish_reason === 'content_filter') {
        throw new ChatError(`${provider.name}’s content filter stopped this reply.`)
      }
    }
  }
  return cutOff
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
