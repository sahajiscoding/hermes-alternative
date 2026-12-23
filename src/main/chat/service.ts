import crypto from 'node:crypto'
import type {
  AppEvent,
  ChatApi,
  ChatMessage,
  Conversation,
  ModelInfo,
  ModelRef,
  ProviderId,
  ProviderState,
  ReplyOptions,
  SendInput,
} from '../../shared/types.js'
import type { CredentialStore } from './credentials.js'
import { systemPrompt } from './modes.js'
import {
  ChatError,
  PROVIDERS,
  listModels,
  normalizeBaseUrl,
  providerById,
  streamReply,
  type Fetch,
  type WireMessage,
} from './providers.js'
import type { ChatStore } from './store.js'

/** How often streamed text is passed on. Models send far more chunks than a screen can show. */
const FLUSH_MS = 40

interface ProviderCache {
  models: ModelInfo[]
  error?: string
}

export class ChatService implements Omit<ChatApi, 'getState' | 'searchConversations'> {
  private readonly running = new Map<string, AbortController>()
  private readonly cache = new Map<ProviderId, ProviderCache>()

  constructor(
    private readonly store: ChatStore,
    private readonly credentials: CredentialStore,
    private readonly emit: (event: AppEvent) => void,
    private readonly fetcher: Fetch = fetch,
  ) {}

  get busy(): boolean {
    return this.running.size > 0
  }

  // --- Providers -----------------------------------------------------------

  providers(): ProviderState[] {
    return PROVIDERS.map((definition) => this.providerState(definition.id))
  }

  private providerState(id: ProviderId): ProviderState {
    const { name, needs, keyUrl } = providerById(id)
    const saved = this.credentials.get(id)
    const cached = this.cache.get(id)
    return {
      id,
      name,
      needs,
      keyUrl,
      connected: saved !== null,
      keyHint: saved?.key?.slice(-4),
      baseUrl: saved?.baseUrl,
      models: (saved && cached?.models) || [],
      error: saved ? cached?.error : undefined,
    }
  }

  /** Checks the credentials against the provider before saving them. */
  async saveCredentials(id: ProviderId, input: { key?: string; baseUrl?: string }): Promise<ProviderState> {
    const definition = providerById(id)
    const key = input.key?.trim() || undefined
    if (definition.needs === 'key' && !key) throw new ChatError('Paste an API key first.')
    if (definition.needs === 'url-and-key' && !input.baseUrl?.trim()) {
      throw new ChatError('Enter the server address first.')
    }
    const baseUrl =
      definition.needs === 'key'
        ? undefined
        : normalizeBaseUrl(input.baseUrl?.trim() || definition.defaultBaseUrl)

    const models = await listModels(definition, { key, baseUrl }, this.fetcher)
    if (models.length === 0) {
      throw new ChatError(
        id === 'ollama'
          ? 'Ollama is running but has no models yet. Download one with “ollama pull”, then connect again.'
          : `${definition.name} accepted this, but offers no chat models to it.`,
      )
    }
    this.credentials.set(id, { key, baseUrl })
    this.cache.set(id, { models })

    if (!this.store.settings.model) {
      this.updateModel({ provider: id, id: models[0].id })
    }
    this.emit({ type: 'providers', providers: this.providers() })
    return this.providerState(id)
  }

  removeCredentials(id: ProviderId): void {
    this.credentials.remove(id)
    this.cache.delete(id)
    if (this.store.settings.model?.provider === id) {
      const next = this.providers().find((provider) => provider.models.length > 0)
      this.updateModel(next ? { provider: next.id, id: next.models[0].id } : null)
    }
    this.emit({ type: 'providers', providers: this.providers() })
  }

  async refreshModels(id: ProviderId): Promise<ProviderState> {
    const saved = this.credentials.get(id)
    if (saved) {
      try {
        this.cache.set(id, { models: await listModels(providerById(id), saved, this.fetcher) })
      } catch (error) {
        this.cache.set(id, { models: this.cache.get(id)?.models ?? [], error: messageOf(error) })
      }
      this.emit({ type: 'providers', providers: this.providers() })
    }
    return this.providerState(id)
  }

  async refreshAllModels(): Promise<void> {
    await Promise.all(PROVIDERS.map((definition) => this.refreshModels(definition.id)))
  }

  private updateModel(model: ModelRef | null): void {
    this.emit({ type: 'settings', settings: this.store.saveSettings({ model }) })
  }

  // --- Conversations -------------------------------------------------------

  async getConversation(id: string): Promise<Conversation | null> {
    return this.store.get(id) ?? null
  }

  async send(input: SendInput): Promise<string> {
    const text = input.text.trim()
    if (!text) throw new ChatError('Write a message first.')

    let conversation: Conversation
    if (input.conversationId) {
      conversation = this.idle(input.conversationId)
    } else {
      const now = Date.now()
      conversation = {
        id: crypto.randomUUID(),
        title: titleFrom(text),
        pinned: false,
        createdAt: now,
        updatedAt: now,
        mode: input.mode,
        messages: [],
        busy: false,
      }
      this.store.add(conversation)
    }
    conversation.mode = input.mode
    conversation.messages.push(message('user', text))
    this.store.saveSettings({ model: input.model, mode: input.mode })
    this.emit({ type: 'settings', settings: this.store.settings })
    this.reply(conversation, input.model)
    return conversation.id
  }

  async editMessage(conversationId: string, messageId: string, text: string, options: ReplyOptions): Promise<void> {
    const conversation = this.idle(conversationId)
    const index = conversation.messages.findIndex((entry) => entry.id === messageId && entry.role === 'user')
    if (index < 0) throw new ChatError('That message no longer exists.')
    if (!text.trim()) throw new ChatError('Write a message first.')
    conversation.messages.splice(index, Infinity, message('user', text.trim()))
    if (index === 0) conversation.title = titleFrom(text)
    conversation.mode = options.mode
    this.reply(conversation, options.model)
  }

  async regenerate(conversationId: string, options: ReplyOptions): Promise<void> {
    const conversation = this.idle(conversationId)
    if (conversation.messages.at(-1)?.role === 'assistant') conversation.messages.pop()
    if (conversation.messages.at(-1)?.role !== 'user') throw new ChatError('There is nothing to answer yet.')
    conversation.mode = options.mode
    this.reply(conversation, options.model)
  }

  async stop(conversationId: string): Promise<void> {
    this.running.get(conversationId)?.abort()
  }

  async renameConversation(id: string, title: string): Promise<void> {
    const conversation = this.require(id)
    conversation.title = title.trim().slice(0, 120) || conversation.title
    this.changed(conversation)
  }

  async setPinned(id: string, pinned: boolean): Promise<void> {
    const conversation = this.require(id)
    conversation.pinned = pinned
    this.changed(conversation)
  }

  async deleteConversation(id: string): Promise<void> {
    this.running.get(id)?.abort()
    this.store.delete(id)
    this.emit({ type: 'conversations', conversations: this.store.summaries() })
  }

  async deleteAllConversations(): Promise<void> {
    for (const id of this.store.ids()) {
      this.running.get(id)?.abort()
      this.store.delete(id)
    }
    this.emit({ type: 'conversations', conversations: [] })
  }

  /** Keeps whatever has streamed so far. Called when the app is quitting. */
  shutdown(): void {
    for (const id of this.running.keys()) {
      const conversation = this.store.get(id)
      const last = conversation?.messages.at(-1)
      if (!conversation || last?.role !== 'assistant') continue
      last.cutOff = 'stopped'
      this.store.save(conversation)
    }
    for (const controller of this.running.values()) controller.abort()
  }

  // --- Replies -------------------------------------------------------------

  /** Runs in the background. Every outcome ends up in the conversation itself. */
  private reply(conversation: Conversation, model: ModelRef): void {
    const messages = toWire(conversation.messages)
    const answer: ChatMessage = { ...message('assistant', ''), model }
    const controller = new AbortController()
    this.running.set(conversation.id, controller)
    conversation.busy = true
    conversation.updatedAt = Date.now()
    this.store.save(conversation)
    conversation.messages.push(answer)
    this.announce(conversation)

    let pending = ''
    let timer: NodeJS.Timeout | undefined
    const flush = () => {
      clearTimeout(timer)
      timer = undefined
      if (!pending) return
      const text = pending
      pending = ''
      const at = answer.content.length - text.length
      this.emit({ type: 'delta', conversationId: conversation.id, messageId: answer.id, at, text })
    }

    // Stopping mustn't depend on how quickly the connection notices.
    const stopped = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
    })
    stopped.catch(() => {})

    const run = async () => {
      const provider = providerById(model.provider)
      const credentials = this.credentials.get(model.provider)
      if (!credentials) throw new ChatError(`Connect ${provider.name} in Settings to use this model.`)
      const stream = streamReply(
        provider,
        credentials,
        {
          model: model.id,
          maxOutput: this.cache.get(model.provider)?.models.find((entry) => entry.id === model.id)?.maxOutput,
          system: systemPrompt(conversation.mode, this.store.settings.instructions),
          messages,
          signal: controller.signal,
        },
        this.fetcher,
      )
      for (;;) {
        const step = await Promise.race([stream.next(), stopped])
        if (step.done) {
          if (step.value) answer.cutOff = step.value
          break
        }
        answer.content += step.value
        pending += step.value
        timer ??= setTimeout(flush, FLUSH_MS)
      }
      if (!answer.content) throw new ChatError(`${provider.name} sent an empty reply. Try again.`)
    }

    void run()
      .catch((error) => {
        if (controller.signal.aborted) answer.cutOff = 'stopped'
        else {
          if (!(error instanceof ChatError)) console.error('[chat] Reply failed:', error)
          answer.error = messageOf(error)
        }
      })
      .then(() => {
        flush()
        this.running.delete(conversation.id)
        conversation.busy = false
        conversation.updatedAt = Date.now()
        if (this.store.get(conversation.id)) this.changed(conversation)
        else this.emit({ type: 'conversations', conversations: this.store.summaries() })
      })
  }

  private require(id: string): Conversation {
    const conversation = this.store.get(id)
    if (!conversation) throw new ChatError('That conversation no longer exists.')
    return conversation
  }

  private idle(id: string): Conversation {
    const conversation = this.require(id)
    if (conversation.busy) throw new ChatError('Wait for the current reply to finish, or stop it.')
    return conversation
  }

  private changed(conversation: Conversation): void {
    this.store.save(conversation)
    this.announce(conversation)
  }

  private announce(conversation: Conversation): void {
    this.emit({ type: 'conversation', conversation })
    this.emit({ type: 'conversations', conversations: this.store.summaries() })
  }
}

function message(role: ChatMessage['role'], content: string): ChatMessage {
  return { id: crypto.randomUUID(), role, content, createdAt: Date.now() }
}

export function titleFrom(text: string): string {
  const line = text.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/\s+/g, ' ').trim() || 'Code'
  if (line.length <= 48) return line
  return `${line.slice(0, 48).replace(/\s+\S*$/, '')}…`
}

/** Failed replies leave gaps, and some models insist on strictly alternating roles. */
export function toWire(messages: ChatMessage[]): WireMessage[] {
  const wire: WireMessage[] = []
  for (const { role, content } of messages) {
    if (!content) continue
    const previous = wire.at(-1)
    if (previous?.role === role) previous.content += `\n\n${content}`
    else wire.push({ role, content })
  }
  return wire
}

function messageOf(error: unknown): string {
  if (error instanceof ChatError) return error.message
  return error instanceof Error && /terminated|socket|ECONN|network|net::ERR/i.test(`${error.message} ${error.cause ?? ''}`)
    ? 'The connection dropped before the reply finished.'
    : 'Something went wrong while getting the reply.'
}
