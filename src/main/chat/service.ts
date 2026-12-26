import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type {
  AppEvent,
  Attachment,
  ArtifactFile,
  ChatApi,
  ChatMessage,
  Conversation,
  ModelInfo,
  McpServerConfig,
  ModelRef,
  ProviderId,
  ProviderState,
  ReplyOptions,
  SendInput,
  ToolStep,
  SkillInfo,
  Settings,
  UsageStats,
  FolderProfile,
  MemoryEntry,
  MessageSearchHit,
  Project,
  Chain,
  ChainRunState,
  GitStatus,
  GitFileChange,
  GitLogEntry,
  TerminalSessionInfo,
} from '../../shared/types.js'
import { openWorkspace, type Workspace } from '../agent/workspace.js'
import { CHANGES_FILES, NO_FOLDER_TOOLS, PERMISSION_TOOLS, READ_ONLY_TOOLS, TOOLS, runTool, targetPath } from '../agent/tools.js'
import type { CredentialStore } from './credentials.js'
import { systemPrompt } from './modes.js'
import type { BrowserDriver, ScreenDriver } from './browser.js'
import type { DesktopDriver } from './desktop.js'
import { McpClient, McpManager } from './mcp.js'
import type { Embedder } from '../agent/semantic.js'
import { estimateCost, formatCost, priceFor } from '../../shared/pricing.js'
import { redactSecrets, scanSecrets } from '../../shared/secrets.js'
import { rankBySimilarity } from '../../shared/memory-similarity.js'
import { conversationToMarkdown } from '../../shared/export-chat.js'
import { TerminalSessions } from './terminals.js'
import { AuditLog } from './audit.js'
import {
  commitDaemonWorktree,
  createDaemonWorktree,
  daemonWorktreeDiff as worktreeDiff,
  mergeDaemonWorktree as mergeWorktree,
  openDaemonPullRequest,
  pushDaemonBranch,
  removeDaemonWorktree,
} from './worktree.js'
import {
  ChatError,
  PROVIDERS,
  listModels,
  normalizeBaseUrl,
  providerById,
  streamReply,
  type Fetch,
  type ToolCall,
  type WireMessage,
  type WirePart,
} from './providers.js'
import type { ChatStore } from './store.js'

/** How often streamed text is passed on. Models send far more chunks than a screen can show. */
const FLUSH_MS = 40
/** How a daemon round's model says the goal is finished. Stripped from the shown reply. */
const DAEMON_DONE = 'HERMES_DAEMON_DONE'
/** How a fix-loop round's model says the command passes. Stripped from the shown reply. */
const FIX_PASSED = 'HERMES_FIX_PASSED'
/** How many times a model may use its tools before it has to answer. */
const MAX_ROUNDS = 12
/** Roughly 30k tokens of uncovered history triggers an automatic compaction. */
const COMPACT_CHARS = 120_000
const KEEP_TAIL = 4
const execFileAsync = promisify(execFile)
/** A helper's rounds and report size, so a delegate call stays a side errand, not a second chat. */
const SUBAGENT_ROUNDS = 6
const SUBAGENT_REPORT_CHARS = 8_000

/** Phones may chat, but they may never touch the files on this PC. */
export type Surface = 'desktop' | 'phone'

interface ProviderCache {
  models: ModelInfo[]
  error?: string
}

/** What the user decided for a waiting step; `content` carries a per-hunk-edited file body. */
interface ApprovalDecision {
  approved: boolean
  /** When set, write exactly this content instead of the model's proposed change. */
  content?: string
}

export class ChatService implements Omit<ChatApi, 'getState' | 'searchConversations'> {
  private readonly running = new Map<string, AbortController>()
  private readonly cache = new Map<ProviderId, ProviderCache>()
  /** Changes waiting for the user to say yes or no, by step id. */
  private readonly approvals = new Map<string, (decision: ApprovalDecision) => void>()
  /** Set by the app shell: ping the user when a step starts waiting, and when a reply lands. */
  onNeedsYou?: (kind: 'approval' | 'finished', conversation: Conversation) => void

  constructor(
    private readonly store: ChatStore,
    private readonly credentials: CredentialStore,
    private readonly emit: (event: AppEvent) => void,
    private readonly fetcher: Fetch = fetch,
    /** Drives the Hermes browser window for browser_* tools. Absent in tests that don't exercise it. */
    private readonly browser: BrowserDriver | null = null,
    /** Sees the user's own windows/screens for app_screenshot. Same absent-in-tests rule. */
    private readonly screen: ScreenDriver | null = null,
    /** Controls the user's own apps natively for desktop_* tools. Same absent-in-tests rule. */
    private readonly desktop: DesktopDriver | null = null,
    /** Append-only record of tool calls and daemon events. Absent in tests that don't read it. */
    private readonly audit: AuditLog | null = null,
    /** Called when estimated spend crosses a monthly alert level. Absent in tests. */
    private readonly onSpendAlert: ((message: string) => void) | null = null,
  ) {}

  /** Configured MCP tool servers, started lazily on the first reply that can use them. */
  private readonly mcp = new McpManager(() => this.store.settings.mcpServers ?? [])

  /** Named live shells behind the terminal_* tools. */
  private readonly terminals = new TerminalSessions()

  get busy(): boolean {
    return this.running.size > 0
  }

  // --- Providers -----------------------------------------------------------

  providers(): ProviderState[] {
    return PROVIDERS.map((definition) => this.providerState(definition.id))
  }

  /**
   * The cheapest priced model among connected providers, when the user has
   * turned on auto-route — for background chores (compaction, helpers,
   * scheduled tasks) where the flagship model is overkill. Off, or when
   * nothing is priced, the current model stands.
   */
  routedModel(current: ModelRef): ModelRef {
    if (!this.store.settings.autoRoute) return current
    const overrides = this.store.settings.modelPricing
    let best: { ref: ModelRef; score: number } | null = null
    for (const provider of this.providers()) {
      if (!provider.connected) continue
      for (const model of provider.models) {
        const price = priceFor(model.id, overrides)
        if (!price) continue
        const score = price.input + price.output
        if (!best || score < best.score) best = { ref: { provider: provider.id, id: model.id }, score }
      }
    }
    return best?.ref ?? current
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

  /** Current settings, for window-lifecycle decisions in the main process. */
  settings(): Settings {
    return this.store.settings
  }

  async getConversation(id: string): Promise<Conversation | null> {
    return this.store.get(id) ?? null
  }

  async send(input: SendInput, surface: Surface = 'desktop'): Promise<string> {
    const text = input.text.trim()
    const attachments = sanitizeAttachments(input.attachments)
    if (!text && attachments.length === 0) throw new ChatError('Write a message first.')

    let conversation: Conversation
    if (input.conversationId) {
      conversation = this.idle(input.conversationId)
    } else {
      // An ACP session names its conversation up front, so the phone and the
      // chat here stay the same thing across turns.
      const existing = input.id ? this.store.get(input.id) : undefined
      if (existing) {
        if (existing.busy) throw new ChatError('Hermes is still answering that chat. Stop it, or wait for it to finish.')
        conversation = existing
      } else {
        const now = Date.now()
        conversation = {
          id: input.id ?? crypto.randomUUID(),
          title: titleFrom(text),
          pinned: false,
          createdAt: now,
          updatedAt: now,
          mode: input.mode,
          messages: [],
          busy: false,
          workspace:
            surface === 'desktop'
              ? (input.workspace ?? this.projectById(input.projectId)?.folder ?? null)
              : null,
          projectId: input.projectId,
          plan: Boolean(input.plan),
        }
        this.store.add(conversation)
      }
    }
    // Per-chat budget: once a chat has spent its cap, new replies stop until it is raised.
    if (conversation.budgetUsd && conversation.budgetUsd > 0) {
      const spent = this.chatSpendUsd(conversation)
      if (spent >= conversation.budgetUsd) {
        throw new ChatError(
          `This chat reached its ${formatCost(conversation.budgetUsd)} budget (${formatCost(spent)} spent). Raise or remove the cap from the chat menu to keep going.`,
        )
      }
    }
    // Attachments the model will read get the same secret redaction as tool results.
    if (this.store.settings.redactSecrets !== false) {
      for (const att of attachments) {
        if (att.kind === 'text' && att.content) {
          const hits = scanSecrets(att.content)
          if (hits.length) {
            att.content = redactSecrets(att.content)
            this.audit?.record({
              type: 'secret_redacted',
              conversationId: conversation.id,
              detail: hits.map((hit) => `${hit.type}×${hit.count}`).join(', '),
            })
          }
        }
      }
    }
    conversation.mode = input.mode
    const user = message('user', text)
    if (attachments.length) user.attachments = attachments
    conversation.messages.push(user)
    this.store.saveSettings({ model: input.model, mode: input.mode })
    this.emit({ type: 'settings', settings: this.store.settings })
    this.reply(conversation, input.model, surface)
    return conversation.id
  }

  async editMessage(
    conversationId: string,
    messageId: string,
    text: string,
    options: ReplyOptions,
    surface: Surface = 'desktop',
  ): Promise<void> {
    const conversation = this.idle(conversationId)
    const index = conversation.messages.findIndex((entry) => entry.id === messageId && entry.role === 'user')
    if (index < 0) throw new ChatError('That message no longer exists.')
    if (!text.trim()) throw new ChatError('Write a message first.')
    conversation.messages.splice(index, Infinity, message('user', text.trim()))
    if (index === 0) conversation.title = titleFrom(text)
    conversation.mode = options.mode
    this.reply(conversation, options.model, surface)
  }

  async regenerate(conversationId: string, options: ReplyOptions, surface: Surface = 'desktop'): Promise<void> {
    const conversation = this.idle(conversationId)
    if (conversation.messages.at(-1)?.role === 'assistant') conversation.messages.pop()
    if (conversation.messages.at(-1)?.role !== 'user') throw new ChatError('There is nothing to answer yet.')
    conversation.mode = options.mode
    this.reply(conversation, options.model, surface)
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

  /** Plan mode is read-only: the model may explore and propose, never write or run. */
  async setPlan(conversationId: string, plan: boolean): Promise<void> {
    const conversation = this.idle(conversationId)
    conversation.plan = Boolean(plan)
    this.changed(conversation)
  }

  /**
   * A copy of a chat up to and including one message, so the original can
   * carry on (or be edited) without taking the copy's future down with it.
   */
  /**
   * Starts or stops the background daemon agent on a chat. A daemon works
   * the goal round by round after each reply (see the reply completion
   * path); approvals still apply, so fully hands-off runs pair with
   * auto-approve. Stopping is graceful: the current reply finishes, then
   * no new round starts.
   */
  async setDaemon(
    id: string,
    goal: string | null,
    useWorktree = false,
    surface: Surface = 'desktop',
  ): Promise<void> {
    const conversation = this.store.get(id)
    if (!conversation) throw new ChatError('That chat could not be found.')
    if (!goal) {
      if (conversation.daemon?.active) {
        conversation.daemon = { ...conversation.daemon, active: false }
        this.audit?.record({ type: 'daemon_stop', conversationId: id, detail: conversation.daemon.goal })
        this.changed(conversation)
      }
      return
    }
    const trimmed = goal.trim()
    if (!trimmed) throw new ChatError('Daemon mode needs a goal — write what Hermes should keep working on.')
    let worktree = conversation.daemon?.worktree
    if (useWorktree && conversation.workspace && !worktree) {
      // Isolated checkout on its own branch: the real folder is untouched until the user merges.
      worktree = await createDaemonWorktree(conversation.workspace, conversation.id)
      conversation.workspace = worktree.path
      this.audit?.record({ type: 'worktree_create', conversationId: id, detail: worktree.branch })
    }
    conversation.daemon = { goal: trimmed, rounds: 0, maxRounds: 20, active: true, worktree }
    this.audit?.record({ type: 'daemon_start', conversationId: id, detail: trimmed })
    this.changed(conversation)
    // Idle chats start now; busy ones are picked up when the reply lands.
    if (!conversation.busy) {
      const model =
        [...conversation.messages].reverse().find((entry) => entry.model)?.model ?? this.store.settings.model
      if (model) this.daemonContinue(conversation, model, surface)
    }
  }

  /** Appends the next daemon round's goad and starts its reply. False when out of rounds. */
  private daemonContinue(conversation: Conversation, model: ModelRef, surface: Surface): boolean {
    const daemon = conversation.daemon
    if (!daemon?.active || daemon.rounds >= daemon.maxRounds) return false
    daemon.rounds++
    conversation.messages.push(
      message(
        'user',
        `[Daemon round ${daemon.rounds} of ${daemon.maxRounds}] Goal: ${daemon.goal}\n\nKeep working toward this goal on your own, using your tools. Keep the todo list current. When the goal is completely finished, say so plainly and end your reply with the line ${DAEMON_DONE}. If you are blocked and need the user, say exactly what you need and also end with ${DAEMON_DONE}.${daemon.worktree ? ` You are working in an isolated git worktree (${daemon.worktree.path}) on branch ${daemon.worktree.branch}; the user will review and merge it, so commit whenever it helps you keep track.` : ''}`,
      ),
    )
    this.changed(conversation)
    this.reply(conversation, model, surface)
    return true
  }

  async forkConversation(conversationId: string, messageId: string): Promise<string> {
    const source = this.idle(conversationId)
    const index = source.messages.findIndex((entry) => entry.id === messageId)
    if (index < 0) throw new ChatError('That message is not in this chat.')
    const now = Date.now()
    const keepSummary = (source.compactedCount ?? 0) <= index + 1
    const fork: Conversation = {
      ...structuredClone(source),
      id: crypto.randomUUID(),
      pinned: false,
      createdAt: now,
      updatedAt: now,
      busy: false,
      messages: structuredClone(source.messages.slice(0, index + 1)),
      summary: keepSummary ? source.summary : undefined,
      compactedCount: keepSummary ? source.compactedCount : 0,
    }
    this.store.add(fork)
    this.announce(fork)
    return fork.id
  }

  /** Every chat as one JSON backup, for Settings → General → Export. */
  async exportAllChats(): Promise<string> {
    const conversations = this.store
      .summaries()
      .map((summary) => this.store.get(summary.id))
      .filter((conversation): conversation is Conversation => Boolean(conversation))
    return JSON.stringify(
      { app: 'hermes-alternative', version: 1, exportedAt: new Date().toISOString(), conversations },
      null,
      2,
    )
  }

  /** Brings chats back from a backup made by exportAllChats. Returns how many landed. */
  async importChatsFrom(text: string): Promise<number> {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new ChatError('That file is not a Hermes chat backup (it isn’t JSON).')
    }
    let list = (parsed as { conversations?: unknown })?.conversations
    if (!Array.isArray(list) && Array.isArray(parsed)) {
      // ChatGPT and Claude exports are bare arrays with their own shapes.
      const converted = foreignChats(parsed)
      if (!converted.length) throw new ChatError('That file doesn’t look like a Hermes chat backup.')
      list = converted
    }
    if (!Array.isArray(list)) throw new ChatError('That file doesn’t look like a Hermes chat backup.')
    const items = list as unknown[]
    let count = 0
    for (const raw of items.slice(0, 500)) {
      const conv = raw as Partial<Conversation> | null
      if (!conv || typeof conv !== 'object' || !Array.isArray(conv.messages)) continue
      const messages = conv.messages.filter(
        (entry) =>
          entry && typeof entry.content === 'string' && (entry.role === 'user' || entry.role === 'assistant'),
      )
      if (!messages.length) continue
      const copy: Conversation = {
        id: crypto.randomUUID(),
        title: typeof conv.title === 'string' && conv.title ? conv.title : 'Imported chat',
        pinned: false,
        createdAt: typeof conv.createdAt === 'number' ? conv.createdAt : Date.now(),
        updatedAt: typeof conv.updatedAt === 'number' ? conv.updatedAt : Date.now(),
        busy: false,
        mode: conv.mode ?? 'standard',
        messages: messages.map((entry) => ({
          ...entry,
          id: typeof entry.id === 'string' && entry.id ? entry.id : crypto.randomUUID(),
          createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : Date.now(),
          attachments: sanitizeAttachments(entry.attachments),
        })),
        plan: conv.plan || undefined,
        summary: typeof conv.summary === 'string' ? conv.summary : undefined,
        compactedCount:
          typeof conv.compactedCount === 'number' ? Math.min(conv.compactedCount, messages.length) : 0,
        workspace: typeof conv.workspace === 'string' ? conv.workspace : null,
      }
      this.store.add(copy)
      count++
    }
    if (count) this.emit({ type: 'conversations', conversations: this.store.summaries() })
    return count
  }

  /** Saves or clears the web search key. The key itself never appears in Settings. */
  async setWebSearchKey(key: string): Promise<void> {
    const trimmed = key.trim()
    this.credentials.setSecret('websearch', trimmed || null)
    this.store.saveSettings({ webSearchKeyReady: Boolean(trimmed) })
    this.emit({ type: 'settings', settings: this.store.settings })
  }

  /** What web_search should use right now, when the user has set a key up. */
  private searchSetup(): { provider: 'brave' | 'tavily'; key: string } | undefined {
    const key = this.credentials.getSecret('websearch')
    if (!key) return undefined
    return { provider: this.store.settings.webSearchProvider ?? 'brave', key }
  }

  /** Labels for finding a chat again. Cleaned up here so the UI stays forgiving. */
  async setConversationTags(id: string, tags: string[]): Promise<void> {
    const conversation = this.idle(id)
    const seen = new Set<string>()
    const cleaned: string[] = []
    for (const raw of tags) {
      const tag = raw.trim().slice(0, 30)
      if (tag && !seen.has(tag.toLowerCase())) {
        seen.add(tag.toLowerCase())
        cleaned.push(tag)
      }
      if (cleaned.length >= 8) break
    }
    conversation.tags = cleaned.length ? cleaned : undefined
    this.changed(conversation)
  }

  /** One screen/window snapshot as a data URL, for the composer's screen-watch toggle. Null when unavailable. */
  async captureScreen(target?: string): Promise<string | null> {
    if (!this.screen) return null
    try {
      const shot = await this.screen.screenshot(target?.trim() ? target.trim() : undefined)
      return shot.image
    } catch {
      return null
    }
  }

  /** Starts a tool server once and lists its tools — the Settings → Tools test button. */
  async testMcpServer(server: McpServerConfig): Promise<string[]> {
    const client = new McpClient(server)
    try {
      await client.start()
      return client.tools.map((tool) => tool.name)
    } finally {
      client.stop()
    }
  }

  /** Embeddings through the connected OpenAI-compatible provider, for semantic_search. */
  private embedderFor(model: ModelRef | null | undefined): Embedder | undefined {
    if (!model) return undefined
    const provider = providerById(model.provider)
    if (provider.protocol === 'anthropic') return undefined
    const credentials = this.credentials.get(model.provider)
    if (!credentials?.key) return undefined
    const key = credentials.key
    const base = credentials.baseUrl || provider.defaultBaseUrl
    const root = (provider.apiRoot?.(base) ?? base).replace(/\/+$/, '')
    const embedModel =
      this.store.settings.embeddingModel?.trim() ||
      (model.provider.startsWith('openrouter') ? 'openai/text-embedding-3-small' : 'text-embedding-3-small')
    return async (texts: string[]) => {
      let response: Response
      try {
        response = await this.fetcher(`${root}/embeddings`, {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model: embedModel, input: texts }),
        })
      } catch (error) {
        throw new ChatError(`Semantic search could not reach the embeddings endpoint: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).slice(0, 200)
        throw new ChatError(`Embeddings answered ${response.status}. ${detail}`.trim())
      }
      const data = (await response.json().catch(() => null)) as { data?: { embedding?: number[] }[] } | null
      return (data?.data ?? []).map((entry) => entry.embedding ?? [])
    }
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
    this.mcp.stopAll()
    this.terminals.killAll()
  }

  // --- The folder a chat works in ------------------------------------------

  /** Gives a chat a folder, or takes it away. A null id sets the one new chats start with. */
  async setWorkspace(conversationId: string | null, folder: string | null): Promise<void> {
    const chosen = folder?.trim() || null
    // Opening it is the check: it throws a message worth showing if it isn't a folder.
    if (chosen) openWorkspace(chosen)

    if (!conversationId) {
      this.emit({ type: 'settings', settings: this.store.saveSettings({ workspace: chosen }) })
      return
    }
    const conversation = this.idle(conversationId)
    conversation.workspace = chosen
    this.changed(conversation)
  }

  /** Lets a change the model asked for go ahead, or refuses it. */
  async approveStep(
    conversationId: string,
    stepId: string,
    approve: boolean,
    content?: string,
  ): Promise<void> {
    const conversation = this.require(conversationId)
    const step = findStep(conversation, stepId)
    if (!step) throw new ChatError('That step is no longer part of this chat.')
    const answer = this.approvals.get(stepId)
    if (!answer) throw new ChatError('That change isn’t waiting for an answer any more.')
    answer({ approved: approve, content: approve ? content : undefined })
  }

  /** Paths inside a folder, for @-mentions. Refuses folders that can't be opened. */
  listWorkspaceFiles(folder: string): string[] {
    return openWorkspace(folder).glob('**/*')
  }

  /** The folder's skills for `/` commands. Refuses folders that can't be opened. */
  listWorkspaceSkills(folder: string): SkillInfo[] {
    return openWorkspace(folder).skills()
  }

  /** The folder's uncommitted git changes, for `/diff`. Friendly text when there is no repo. */
  async folderDiff(folder: string): Promise<string> {
    openWorkspace(folder)
    const git = (args: string[]) =>
      execFileAsync('git', ['-C', folder, ...args], { maxBuffer: 512 * 1024, timeout: 15_000 })
    try {
      await git(['rev-parse', '--is-inside-work-tree'])
    } catch {
      return `“${folder}” is not a git repository (or git is not installed), so there is no diff to show.`
    }
    const parts: string[] = []
    try {
      const { stdout } = await git(['status', '--short'])
      parts.push(stdout.trim() ? `Status:\n${stdout.trim()}` : 'Nothing uncommitted.')
    } catch {
      // Status is a courtesy next to the diff itself.
    }
    try {
      const { stdout } = await git(['diff', 'HEAD'])
      const diff = stdout.trim()
      parts.push(diff ? `Changes:\n${diff.slice(0, 60_000)}${diff.length > 60_000 ? '\n… (cut off)' : ''}` : '')
    } catch (error) {
      parts.push(`git diff failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    return parts.filter(Boolean).join('\n\n')
  }

  // ---- Git panel ----

  private async gitRun(folder: string, args: string[], timeout = 30_000): Promise<string> {
    openWorkspace(folder)
    const { stdout } = await execFileAsync('git', ['-c', 'safe.directory=*', '-C', folder, ...args], {
      maxBuffer: 1024 * 1024,
      timeout,
    })
    return stdout
  }

  private gitError(error: unknown): ChatError {
    const err = error as { stderr?: string; message?: string }
    const detail = (err.stderr ?? err.message ?? String(error))
      .trim()
      .split('\n')
      .filter(Boolean)
      .slice(-3)
      .join(' ')
    return new ChatError(detail ? `git: ${detail}` : 'git failed.')
  }

  async gitStatus(folder: string): Promise<GitStatus> {
    try {
      await this.gitRun(folder, ['rev-parse', '--is-inside-work-tree'])
    } catch {
      return { isRepo: false, files: [], ahead: 0, behind: 0 }
    }
    let branch: string | undefined
    try {
      branch = (await this.gitRun(folder, ['branch', '--show-current'])).trim() || undefined
    } catch {
      // Detached HEAD and friends: the branch name is a courtesy.
    }
    const files = new Map<string, GitFileChange>()
    try {
      const out = await this.gitRun(folder, ['status', '--porcelain=v1', '--untracked-files=normal'])
      for (const line of out.split('\n')) {
        if (line.length < 4) continue
        let path = line.slice(3).trim()
        if (path.includes(' -> ')) path = path.split(' -> ').pop() ?? path
        if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1)
        const entry = files.get(path) ?? { path, staged: false, unstaged: false }
        if (line[0] !== ' ' && line[0] !== '?') entry.staged = true
        if (line[1] !== ' ') entry.unstaged = true
        files.set(path, entry)
      }
    } catch {
      // Status lines are a courtesy next to the commands that act on them.
    }
    let ahead = 0
    let behind = 0
    try {
      const out = (await this.gitRun(folder, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'])).trim()
      const [b, a] = out.split(/\s+/).map((n) => Number.parseInt(n, 10) || 0)
      behind = b ?? 0
      ahead = a ?? 0
    } catch {
      // No upstream configured.
    }
    return { isRepo: true, branch, files: [...files.values()], ahead, behind }
  }

  async gitDiff(folder: string, path: string, staged: boolean): Promise<string> {
    if (!path.trim()) throw new ChatError('Which file?')
    try {
      const out = await this.gitRun(folder, ['diff', '--no-color', ...(staged ? ['--cached'] : []), '--', path])
      if (out.trim()) return out.slice(0, 100_000)
    } catch (error) {
      throw this.gitError(error)
    }
    if (!staged) {
      // Untracked files have no diff against HEAD; show them against /dev/null.
      try {
        const out = await this.gitRun(folder, ['diff', '--no-color', '--no-index', '--', '/dev/null', path], 15_000)
        if (out.trim()) return out.slice(0, 100_000)
      } catch (error) {
        const stdout = (error as { stdout?: string }).stdout
        if (stdout) return stdout.slice(0, 100_000)
      }
    }
    return '(no diff)'
  }

  async gitLog(folder: string): Promise<GitLogEntry[]> {
    try {
      const out = await this.gitRun(folder, ['log', '-20', '--format=%h%x1f%s'])
      return out
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [hash, subject] = line.split('\x1f')
          return { hash: hash ?? '', subject: subject ?? '' }
        })
    } catch {
      return []
    }
  }

  async gitStage(folder: string, paths: string[], staged: boolean): Promise<void> {
    const clean = [...new Set(paths.map((entry) => entry.trim()).filter(Boolean))].slice(0, 500)
    if (!clean.length) throw new ChatError('Which files?')
    try {
      await this.gitRun(folder, staged ? ['add', '--', ...clean] : ['reset', '-q', '--', ...clean])
    } catch (error) {
      throw this.gitError(error)
    }
  }

  async gitCommit(folder: string, message: string): Promise<void> {
    const clean = message.trim().slice(0, 500)
    if (!clean) throw new ChatError('Write a commit message first.')
    try {
      await this.gitRun(folder, ['-c', 'commit.gpgsign=false', 'commit', '-m', clean])
    } catch (error) {
      const err = error as { stderr?: string; message?: string }
      const detail = `${err.stderr ?? ''} ${err.message ?? ''}`
      if (!/empty ident|Please tell me who you are|user\.name|user\.email/i.test(detail)) throw this.gitError(error)
      // No git identity on this machine: commit under a throwaway Hermes
      // identity instead of failing. Setting a real one later is the user's call.
      try {
        await this.gitRun(folder, [
          '-c',
          'commit.gpgsign=false',
          '-c',
          'user.name=Hermes',
          '-c',
          'user.email=hermes@localhost',
          'commit',
          '-m',
          clean,
        ])
      } catch (retryError) {
        throw this.gitError(retryError)
      }
    }
  }

  async gitPush(folder: string): Promise<void> {
    try {
      await this.gitRun(folder, ['push'], 120_000)
    } catch (error) {
      throw this.gitError(error)
    }
  }

  // ---- Terminal drawer (the same live sessions the agent tools drive) ----

  terminalList(): TerminalSessionInfo[] {
    return this.terminals
      .list()
      .map((info) => ({ name: info.name, running: info.running, exitCode: this.terminals.peek(info.name).exitCode }))
  }

  terminalStart(cwd: string | null): TerminalSessionInfo {
    const dir = (cwd ?? '').trim() || this.store.settings.workspace || os.homedir()
    const info = this.terminals.start(undefined, dir)
    return { name: info.name, running: info.running, exitCode: null }
  }

  terminalRead(name: string): { output: string; running: boolean; exitCode: number | null } {
    return this.terminals.peek(name)
  }

  terminalWrite(name: string, data: string): void {
    this.terminals.write(name, data)
  }

  terminalKill(name: string): void {
    this.terminals.kill(name)
  }

  /** Shows or hides the agent's browser window so the user can watch it browse. */
  setBrowserVisible(show: boolean): void {
    this.browser?.setVisible(show)
  }

  // ---- Prompt chains ----

  async startChain(conversationId: string, chainId: string, input: string, surface: Surface = 'desktop'): Promise<void> {
    const chain = (this.store.settings.chains ?? []).find((entry) => entry.id === chainId)
    if (!chain) throw new ChatError('That chain no longer exists. It may have been deleted in Settings.')
    if (!chain.steps.length) throw new ChatError('That chain has no steps yet.')
    const model = this.store.settings.model
    if (!model) throw new ChatError('Choose a model first (Settings → Models).')
    const conversation = this.idle(conversationId)
    conversation.chain = { chainId, stepIndex: 0, input: input.slice(0, 8000), outputs: [] }
    this.changed(conversation)
    this.chainAdvance(conversation, chain, model, surface)
  }

  async stopChain(conversationId: string): Promise<void> {
    const conversation = this.store.get(conversationId)
    if (!conversation?.chain) return
    conversation.chain = undefined
    conversation.messages.push(message('assistant', 'Chain stopped.'))
    this.changed(conversation)
  }

  private chainStepText(chain: Chain, run: ChainRunState): string {
    const step = chain.steps[run.stepIndex]!
    const value = run.stepIndex === 0 ? run.input : (run.outputs[run.stepIndex - 1] ?? '')
    return `[Chain “${chain.name}” · ${step.label || `step ${run.stepIndex + 1}`}] ${step.prompt.replaceAll('{{input}}', value)}`
  }

  private chainAdvance(conversation: Conversation, chain: Chain, model: ModelRef, surface: Surface): boolean {
    const run = conversation.chain
    if (!run) return false
    if (run.stepIndex >= chain.steps.length) {
      conversation.chain = undefined
      conversation.messages.push(
        message(
          'assistant',
          `Chain “${chain.name}” finished — ${run.outputs.length} step${run.outputs.length === 1 ? '' : 's'} done.`,
        ),
      )
      this.audit?.record({ type: 'chain_done', conversationId: conversation.id, detail: chain.name })
      this.changed(conversation)
      return false
    }
    conversation.messages.push(message('user', this.chainStepText(chain, run)))
    this.changed(conversation)
    this.reply(conversation, model, surface)
    return true
  }

  private chainAfterReply(conversation: Conversation, model: ModelRef, surface: Surface): boolean {
    const run = conversation.chain
    if (!run) return false
    const chain = (this.store.settings.chains ?? []).find((entry) => entry.id === run.chainId)
    const lastAssistant = [...conversation.messages].reverse().find((entry) => entry.role === 'assistant')
    if (!chain || lastAssistant?.error) {
      conversation.chain = undefined
      conversation.messages.push(
        message(
          'assistant',
          !chain
            ? 'Chain stopped — the chain was deleted in Settings.'
            : 'Chain stopped — a step failed. Fix the error, then start the chain again.',
        ),
      )
      this.changed(conversation)
      return false
    }
    run.outputs[run.stepIndex] = (lastAssistant?.content ?? '').trim().slice(0, 6000)
    run.stepIndex++
    if (
      conversation.budgetUsd != null &&
      conversation.budgetUsd > 0 &&
      this.chatSpendUsd(conversation) >= conversation.budgetUsd
    ) {
      conversation.chain = undefined
      conversation.messages.push(
        message(
          'assistant',
          `Chain stopped — this chat reached its ${formatCost(conversation.budgetUsd)} budget (${formatCost(this.chatSpendUsd(conversation))} spent). Raise or remove the cap to resume.`,
        ),
      )
      this.audit?.record({ type: 'chain_budget_stop', conversationId: conversation.id, detail: chain.name })
      this.changed(conversation)
      return false
    }
    this.changed(conversation)
    return this.chainAdvance(conversation, chain, model, surface)
  }

  // ---- Sharing and applying code ----

  /** Publishes a chat as a private GitHub Gist through the `gh` CLI, and resolves with its URL. */
  async shareConversationGist(conversationId: string): Promise<string> {
    const conversation = this.store.get(conversationId)
    if (!conversation) throw new ChatError('That chat no longer exists.')
    const markdown = conversationToMarkdown(conversation, this.store.settings.redactSecrets !== false)
    const slug = conversation.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'chat'
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hermes-gist-'))
    const file = path.join(dir, `${slug}.md`)
    try {
      await fs.promises.writeFile(file, markdown)
      const { stdout } = await execFileAsync('gh', ['gist', 'create', file, '--desc', `Hermes chat: ${conversation.title}`], {
        timeout: 60_000,
        maxBuffer: 64 * 1024,
      })
      const url = stdout.match(/https:\/\/gist\.github\.com\/\S+/)?.[0]
      if (!url) throw new ChatError('GitHub didn’t return a link for the gist.')
      this.audit?.record({ type: 'gist_share', conversationId, detail: url })
      return url
    } catch (error) {
      if (error instanceof ChatError) throw error
      const err = error as { code?: string; stderr?: string; message?: string }
      const detail = (err.stderr ?? err.message ?? '').trim().split('\n').filter(Boolean).pop() ?? ''
      if (err.code === 'ENOENT') throw new ChatError('The GitHub CLI (gh) isn’t installed. Install it from cli.github.com, run `gh auth login`, then share again.')
      if (/auth|login|credential|token/i.test(detail)) throw new ChatError('GitHub needs you to sign in first: run `gh auth login` in a terminal, then share again.')
      throw new ChatError(detail ? `Sharing failed: ${detail}` : 'Sharing failed.')
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }

  /** Writes one code block from a reply into the chat's folder. Paths outside the folder are refused. */
  async applyCodeBlock(conversationId: string, relPath: string, content: string): Promise<string> {
    const conversation = this.store.get(conversationId)
    if (!conversation) throw new ChatError('That chat no longer exists.')
    const folder = conversation.workspace ?? this.store.settings.workspace
    if (!folder) throw new ChatError('This chat has no folder. Pick one with the folder button, then apply the code.')
    if (typeof content !== 'string' || !content) throw new ChatError('There’s no code to apply.')
    const written = openWorkspace(folder).write(relPath, content)
    this.audit?.record({ type: 'apply_code', conversationId, detail: written.path })
    return written.path
  }

  /** One file's contents for an @-mention, capped. Paths outside the folder are refused. */
  readWorkspaceFile(folder: string, path: string): string {
    return openWorkspace(folder).read(path).slice(0, 30_000)
  }

  /** Folds the older turns into a summary, on demand from the chat menu. */
  async compactConversation(id: string): Promise<void> {
    const conversation = this.idle(id)
    const model = [...conversation.messages].reverse().find((entry) => entry.model)?.model ?? this.store.settings.model
    if (!model) throw new ChatError('Choose a model first — compaction needs one to do the summarising.')
    const controller = new AbortController()
    this.running.set(id, controller)
    conversation.busy = true
    this.store.save(conversation)
    this.announce(conversation)
    try {
      const folded = await this.foldIntoSummary(conversation, model, controller.signal, KEEP_TAIL)
      if (!folded) throw new ChatError('There isn’t enough earlier conversation to compact yet.')
    } finally {
      this.running.delete(id)
      conversation.busy = false
      conversation.updatedAt = Date.now()
      this.changed(conversation)
    }
  }

  /** Auto-compaction before a reply: fold old turns away once they pass the threshold. */
  private async maybeCompact(conversation: Conversation, model: ModelRef, signal: AbortSignal): Promise<void> {
    const from = conversation.compactedCount ?? 0
    const pending = conversation.messages.slice(from, -1)
    const chars =
      pending.reduce(
        (total, entry) =>
          total + entry.content.length + (entry.attachments?.reduce((sum, att) => sum + (att.content?.length ?? 0), 0) ?? 0),
        conversation.summary?.length ?? 0,
      )
    if (chars < COMPACT_CHARS) return
    try {
      await this.foldIntoSummary(conversation, model, signal, KEEP_TAIL + 1)
    } catch {
      // Compaction is a courtesy. If it fails, carry on uncompacted.
    }
  }

  /**
   * Summarises everything before the kept tail into `conversation.summary`.
   * The summary rides in the system prompt; covered messages leave the wire.
   */
  private async foldIntoSummary(
    conversation: Conversation,
    model: ModelRef,
    signal: AbortSignal,
    keepTail: number,
  ): Promise<boolean> {
    model = this.routedModel(model)
    const from = conversation.compactedCount ?? 0
    const end = conversation.messages.length - keepTail
    if (end <= from) return false
    const transcript = transcriptOf(conversation.messages.slice(from, end), conversation.summary)
    if (!transcript.trim()) return false
    const provider = providerById(model.provider)
    const credentials = this.credentials.get(model.provider)
    if (!credentials) throw new ChatError(`Connect ${provider.name} in Settings to use this model.`)
    let summary = ''
    const stream = streamReply(
      provider,
      credentials,
      {
        model: model.id,
        system: 'You write a compact summary of a conversation so the work can continue from the summary alone. Keep decisions, current state, file paths, names, preferences and open threads. Skip greetings, false starts and anything since superseded. Write in plain prose with short headings, no preamble.',
        messages: [{ role: 'user', content: transcript }],
        signal,
      },
      this.fetcher,
    )
    for await (const chunk of stream) {
      if (signal.aborted) throw new Error('stopped')
      if (chunk.kind === 'text') summary += chunk.text
    }
    summary = summary.trim().slice(0, 8000)
    if (!summary) return false
    conversation.summary = summary
    conversation.compactedCount = end
    conversation.updatedAt = Date.now()
    this.store.save(conversation)
    this.announce(conversation)
    return true
  }

  /** Puts a file back the way it was before the model changed it. */
  /**
   * Saves the files out of a plain reply into a folder the user has just picked.
   * This is the no-folder path: a chat can build something first and only
   * choose where it belongs afterwards. Writes go through the same
   * escape-proof Workspace as the agent's own changes.
   */
  saveFiles(folder: string, files: ArtifactFile[]): string[] {
    if (typeof folder !== 'string' || !folder.trim()) throw new ChatError('Choose a folder to save into first.')
    if (!Array.isArray(files) || files.length === 0) throw new ChatError('There’s nothing to save.')
    const workspace = openWorkspace(folder)
    const saved: string[] = []
    for (const file of files) {
      const path = String(file?.path ?? '').trim().replace(/\\/g, '/')
      if (!path) throw new ChatError('One of the files has no name yet.')
      if (typeof file.content !== 'string') throw new ChatError(`“${path}” has no contents to save.`)
      saved.push(workspace.write(path, file.content).path)
    }
    return saved
  }

  async undoStep(conversationId: string, stepId: string): Promise<void> {
    const conversation = this.idle(conversationId)
    const step = findStep(conversation, stepId)
    if (!step?.path) throw new ChatError('That step didn’t change a file.')
    if (step.status !== 'done') throw new ChatError('That change was never made.')
    if (step.undone) throw new ChatError('That change has already been undone.')
    if (step.before === undefined && !step.created) throw new ChatError('That step didn’t change a file.')
    const workspace = this.workspaceFor(conversation, 'desktop')
    if (!workspace) throw new ChatError('This chat has no folder any more.')

    workspace.undo(step.path, step.created ? null : (step.before ?? ''))
    step.undone = true
    // The model has to be told, or it will carry on believing its change is there.
    step.result = `${step.result ?? ''}\nThe user put ${step.path} back the way it was.`.trim()
    this.audit?.record({ type: 'undo_step', conversationId: conversation.id, tool: step.name, path: step.path })
    this.changed(conversation)
  }

  /**
   * Puts back every file one reply changed — the turn checkpoint. Steps are
   * undone newest-first so a file edited twice lands back where it started.
   */
  async undoTurn(conversationId: string, messageId: string): Promise<void> {
    const conversation = this.idle(conversationId)
    const target = conversation.messages.find((entry) => entry.id === messageId)
    if (!target) throw new ChatError('That reply is no longer part of this chat.')
    const workspace = this.workspaceFor(conversation, 'desktop')
    if (!workspace) throw new ChatError('This chat has no folder any more.')
    let undone = 0
    for (const step of [...(target.steps ?? [])].reverse()) {
      if (!step.path || step.status !== 'done' || step.undone) continue
      if (step.before === undefined && !step.created) continue
      workspace.undo(step.path, step.created ? null : (step.before ?? ''))
      step.undone = true
      step.result = `${step.result ?? ''}\nThe user put ${step.path} back the way it was.`.trim()
      undone++
    }
    if (!undone) throw new ChatError('That reply didn’t change any files (or they were already undone).')
    this.audit?.record({ type: 'undo_turn', conversationId: conversation.id, detail: `${undone} file(s)` })
    this.changed(conversation)
  }

  /** Lifetime usage and estimated spend across every chat, for the Usage dashboard. */
  async getUsageStats(): Promise<UsageStats> {
    const overrides = this.store.settings.modelPricing
    const dayKey = (at: number) => {
      const date = new Date(at)
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    }
    const byDay = new Map<string, { replies: number; costUsd: number }>()
    for (let i = 29; i >= 0; i--) byDay.set(dayKey(Date.now() - i * 86_400_000), { replies: 0, costUsd: 0 })
    const byModel = new Map<string, UsageStats['byModel'][number]>()
    const perChat = new Map<string, { title: string; costUsd: number; replies: number }>()
    let totalCostUsd = 0
    let unpricedReplies = 0
    let totalInputTokens = 0
    let totalOutputTokens = 0
    let replies = 0
    for (const id of this.store.ids()) {
      const conversation = this.store.get(id)
      if (!conversation) continue
      for (const entry of conversation.messages) {
        if (entry.role !== 'assistant' || !entry.usage || !entry.model) continue
        replies++
        totalInputTokens += entry.usage.inputTokens ?? 0
        totalOutputTokens += entry.usage.outputTokens ?? 0
        const cost = estimateCost(entry.model, entry.usage, overrides)
        if (cost === undefined) unpricedReplies++
        else totalCostUsd += cost
        const key = `${entry.model.provider}:${entry.model.id}`
        const row = byModel.get(key) ?? {
          modelId: entry.model.id,
          provider: entry.model.provider,
          replies: 0,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: undefined,
        }
        row.replies++
        row.inputTokens += entry.usage.inputTokens ?? 0
        row.outputTokens += entry.usage.outputTokens ?? 0
        if (cost !== undefined) row.costUsd = (row.costUsd ?? 0) + cost
        byModel.set(key, row)
        const day = dayKey(entry.createdAt)
        const bucket = byDay.get(day)
        if (bucket) {
          bucket.replies++
          bucket.costUsd += cost ?? 0
        }
        const chatRow = perChat.get(id) ?? { title: conversation.title, costUsd: 0, replies: 0 }
        chatRow.replies++
        chatRow.costUsd += cost ?? 0
        perChat.set(id, chatRow)
      }
    }
    return {
      totalCostUsd,
      unpricedReplies,
      totalInputTokens,
      totalOutputTokens,
      replies,
      byModel: [...byModel.values()].sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0)),
      byDay: [...byDay.entries()].map(([day, row]) => ({ day, ...row })),
      topConversations: [...perChat.entries()]
        .map(([id, row]) => ({ id, ...row }))
        .sort((a, b) => b.costUsd - a.costUsd)
        .slice(0, 8),
    }
  }

  /** Collects the last 24 hours (task runs, daemons, spend) into a fresh chat. */
  async createMorningBrief(): Promise<string> {
    const since = Date.now() - 24 * 60 * 60_000
    const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    const runs = (this.store.settings.taskRuns ?? []).filter((run) => run.at >= since)
    const lines: string[] = ['# Morning brief', '']
    lines.push(`## Scheduled tasks (${runs.length} run${runs.length === 1 ? '' : 's'})`, '')
    if (!runs.length) lines.push('_Nothing ran in the last 24 hours._', '')
    for (const run of runs) {
      lines.push(`- ${time(run.at)} — “${run.prompt.slice(0, 80)}”${run.error ? ` — failed: ${run.error}` : ''}`)
    }
    if (runs.length) lines.push('')

    const daemons: string[] = []
    let spend = 0
    for (const id of this.store.ids()) {
      const conversation = this.store.get(id)
      if (!conversation) continue
      for (const entry of conversation.messages) {
        if (entry.role === 'assistant' && entry.createdAt >= since && entry.model && entry.usage) {
          spend += estimateCost(entry.model, entry.usage, this.store.settings.modelPricing) ?? 0
        }
      }
      const daemon = conversation.daemon
      if (daemon && conversation.updatedAt >= since && (daemon.active || daemon.rounds > 0)) {
        daemons.push(
          `- “${conversation.title}” — ${daemon.active ? `still running (round ${daemon.rounds})` : `finished after ${daemon.rounds} round(s)`}: ${daemon.goal}`,
        )
      }
    }
    lines.push(`## Daemon agents (${daemons.length})`, '')
    if (!daemons.length) lines.push('_No daemon worked in the last 24 hours._', '')
    lines.push(...daemons, '')
    lines.push('## Estimated spend (24h)', '', spend ? formatCost(spend) : 'Nothing priced was used.')

    const now = Date.now()
    const conversation: Conversation = {
      id: crypto.randomUUID(),
      title: `Morning brief — ${new Date(now).toLocaleDateString()}`,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      mode: this.store.settings.mode,
      messages: [message('user', 'Morning brief'), message('assistant', lines.join('\n'))],
      busy: false,
      workspace: null,
      plan: false,
      tags: ['brief'],
    }
    this.store.add(conversation)
    this.store.save(conversation)
    this.emit({ type: 'conversations', conversations: this.store.summaries() })
    this.audit?.record({ type: 'morning_brief', conversationId: conversation.id })
    return conversation.id
  }

  /** The entire profile — chats and settings, never API keys — as one JSON document. */
  async exportProfile(): Promise<string> {
    const conversations = this.store
      .ids()
      .map((id) => this.store.get(id))
      .filter((entry): entry is Conversation => Boolean(entry))
      .map(({ busy: _busy, ...rest }) => rest)
    return JSON.stringify(
      { app: 'hermes-alternative', version: 1, exportedAt: Date.now(), settings: this.store.settings, conversations },
      null,
      2,
    )
  }

  /** Replaces every chat and setting from an export. API keys live elsewhere and are untouched. */
  async importProfile(json: string): Promise<number> {
    if (this.busy) throw new ChatError('Stop any running replies before importing a profile.')
    let parsed: { app?: string; version?: number; settings?: Settings; conversations?: Conversation[] }
    try {
      parsed = JSON.parse(json)
    } catch {
      throw new ChatError('That file is not a Hermes profile export (it did not parse as JSON).')
    }
    if (parsed.app !== 'hermes-alternative' || !Array.isArray(parsed.conversations)) {
      throw new ChatError('That file is not a Hermes profile export.')
    }
    for (const id of this.store.ids()) this.store.delete(id)
    if (parsed.settings && typeof parsed.settings === 'object') this.store.saveSettings(parsed.settings)
    let count = 0
    for (const raw of parsed.conversations) {
      if (!raw?.id || !Array.isArray(raw.messages)) continue
      const conversation: Conversation = { ...raw, busy: false }
      this.store.add(conversation)
      this.store.save(conversation)
      count++
    }
    this.emit({ type: 'conversations', conversations: this.store.summaries() })
    this.emit({ type: 'settings', settings: this.store.settings })
    this.audit?.record({ type: 'profile_import', detail: `${count} chat(s)` })
    return count
  }

  /** The audit log as plain text (one JSON entry per line). */
  async getAuditLog(): Promise<string> {
    return this.audit?.read() ?? ''
  }

  // --- Memory, projects, search, budgets, fix loop (v2.1) -------------------

  /** Adds one durable fact to long-term memory (deduplicated, capped). */
  async addMemory(text: string): Promise<void> {
    const clean = text.trim().replace(/\s+/g, ' ').slice(0, 300)
    if (!clean) return
    const entries = [...(this.store.settings.memory ?? [])]
    if (entries.some((entry) => entry.text.toLowerCase() === clean.toLowerCase())) return
    entries.push({ id: crypto.randomUUID(), text: clean, createdAt: Date.now() })
    this.store.saveSettings({ memory: entries.slice(-300) })
    this.emit({ type: 'settings', settings: this.store.settings })
  }

  /** Forgets one memory fact. */
  async deleteMemory(id: string): Promise<void> {
    const entries = (this.store.settings.memory ?? []).filter((entry) => entry.id !== id)
    this.store.saveSettings({ memory: entries })
    this.emit({ type: 'settings', settings: this.store.settings })
  }

  /** Forgets everything Hermes remembers. */
  async clearMemory(): Promise<void> {
    this.store.saveSettings({ memory: [] })
    this.emit({ type: 'settings', settings: this.store.settings })
  }

  /** The memory block for system prompts: capped by count and characters. With many facts and semantic recall on, the closest matches for this message win. */
  private async memoryPrompt(query: string): Promise<string | undefined> {
    const entries = this.store.settings.memory ?? []
    if (!entries.length) return undefined
    if (this.store.settings.memorySemantic !== false && entries.length > 30) {
      try {
        const semantic = await this.semanticMemory(query, entries)
        if (semantic) return semantic
      } catch {
        // Embeddings unreachable: the newest-facts block below still works.
      }
    }
    const lines: string[] = []
    let chars = 0
    for (const entry of entries.slice(-120)) {
      const line = `- ${entry.text}`
      chars += line.length
      if (chars > 6000) break
      lines.push(line)
    }
    return lines.length ? lines.join('\n') : undefined
  }

  /** Embeds any facts missing vectors (persisting them), then picks the closest matches for `query` plus the freshest few. */
  private async semanticMemory(query: string, entries: MemoryEntry[]): Promise<string | undefined> {
    const embed = this.embedderFor(this.store.settings.model)
    if (!embed || !query.trim()) return undefined
    const missing = entries.filter((entry) => !entry.embedding?.length)
    if (missing.length) {
      const vectors = await embed(missing.map((entry) => entry.text))
      missing.forEach((entry, index) => {
        const vector = vectors[index]
        if (vector?.length) entry.embedding = vector.map((n) => Math.round(n * 1e5) / 1e5)
      })
      this.store.saveSettings({ memory: entries })
      this.emit({ type: 'settings', settings: this.store.settings })
    }
    const [queryVector] = await embed([query.slice(0, 2000)])
    if (!queryVector?.length) return undefined
    const picked: MemoryEntry[] = []
    const seen = new Set<string>()
    for (const entry of [...rankBySimilarity(entries, queryVector, (e) => e.embedding).slice(0, 20), ...entries.slice(-5)]) {
      if (!seen.has(entry.id)) {
        seen.add(entry.id)
        picked.push(entry)
      }
    }
    const lines = picked.map((entry) => `- ${entry.text}`)
    return lines.length ? lines.join('\n') : undefined
  }

  /**
   * After an ordinary reply, ask the (possibly routed) model for up to three
   * durable facts worth remembering about the user. Best-effort and silent
   * on any failure; loop rounds never reach this.
   */
  private async learnFromReply(conversation: Conversation, answer: ChatMessage): Promise<void> {
    if (this.store.settings.memoryAutoLearn === false) return
    const model0 = answer.model ?? this.store.settings.model
    if (!model0) return
    const model = this.routedModel(model0)
    const provider = providerById(model.provider)
    const credentials = this.credentials.get(model.provider)
    if (!credentials) return
    const userText = [...conversation.messages].reverse().find((entry) => entry.role === 'user')?.content ?? ''
    const exchange = `User: ${userText.slice(0, 2500)}\n\nAssistant: ${answer.content.slice(0, 2500)}`
    if (exchange.length < 60) return
    const stream = streamReply(
      provider,
      credentials,
      {
        model: model.id,
        system:
          'You extract durable facts about the user from one exchange: preferences, projects, tools, names, working style — things worth remembering next month, not facts about the task itself. Reply with ONLY a JSON array of up to 3 short strings (each under 120 characters). If nothing is worth remembering, reply with [].',
        messages: [{ role: 'user', content: exchange }],
        signal: new AbortController().signal,
      },
      this.fetcher,
    )
    let text = ''
    for await (const chunk of stream) {
      if (chunk.kind === 'text') text += chunk.text
      if (text.length > 4000) break
    }
    const facts = parseFactList(text)
    for (const fact of facts) await this.addMemory(fact)
    if (facts.length) {
      this.audit?.record({
        type: 'memory_added',
        conversationId: conversation.id,
        detail: facts.join(' | ').slice(0, 200),
      })
    }
  }

  private projectById(id: string | undefined): Project | undefined {
    if (!id) return undefined
    return (this.store.settings.projects ?? []).find((project) => project.id === id)
  }

  /** Creates or updates a project. Resolves with the full list. */
  async saveProject(project: Project): Promise<Project[]> {
    const name = project.name.trim()
    if (!name) throw new ChatError('A project needs a name.')
    const clean: Project = {
      id: project.id || crypto.randomUUID(),
      name: name.slice(0, 60),
      folder: project.folder?.trim() ? project.folder : null,
      model: project.model ?? null,
      instructions: (project.instructions ?? '').slice(0, 4000),
      createdAt: project.createdAt || Date.now(),
    }
    const projects = [...(this.store.settings.projects ?? [])]
    const at = projects.findIndex((entry) => entry.id === clean.id)
    if (at >= 0) projects[at] = clean
    else projects.push(clean)
    this.store.saveSettings({ projects })
    this.emit({ type: 'settings', settings: this.store.settings })
    return projects
  }

  /** Deletes a project; its chats stay, just ungrouped. Resolves with the full list. */
  async deleteProject(id: string): Promise<Project[]> {
    const projects = (this.store.settings.projects ?? []).filter((project) => project.id !== id)
    this.store.saveSettings({ projects })
    for (const convId of this.store.ids()) {
      const conv = this.store.get(convId)
      if (conv && conv.projectId === id) {
        conv.projectId = undefined
        this.changed(conv)
      }
    }
    this.emit({ type: 'settings', settings: this.store.settings })
    return projects
  }

  /** Moves a chat into a project (or out, with null), giving it the project's folder. */
  async setProject(conversationId: string, projectId: string | null): Promise<void> {
    const conversation = this.require(conversationId)
    const project = projectId ? this.projectById(projectId) : undefined
    if (projectId && !project) throw new ChatError('That project no longer exists.')
    conversation.projectId = project?.id
    // Joining a project hands the chat its folder — unless a daemon worktree is using it.
    if (project?.folder && !conversation.daemon?.worktree) conversation.workspace = project.folder
    this.changed(conversation)
  }

  /** Global instructions plus the chat's project instructions, for the system prompt. */
  private withProjectInstructions(conversation: Conversation): string {
    const base = this.store.settings.instructions
    const project = this.projectById(conversation.projectId)
    if (!project?.instructions.trim()) return base
    return `${base}\n\nInstructions for the project “${project.name}”:\n${project.instructions.trim()}`
  }

  /** Full-text search across every chat's messages, newest hits first. */
  async searchAllMessages(query: string): Promise<MessageSearchHit[]> {
    const needle = query.trim().toLowerCase()
    if (needle.length < 2) return []
    const hits: MessageSearchHit[] = []
    for (const id of this.store.ids()) {
      const conversation = this.store.get(id)
      if (!conversation) continue
      for (const entry of conversation.messages) {
        if (!entry.content) continue
        const at = entry.content.toLowerCase().indexOf(needle)
        if (at < 0) continue
        const start = Math.max(0, at - 70)
        const end = Math.min(entry.content.length, at + needle.length + 90)
        hits.push({
          conversationId: conversation.id,
          title: conversation.title,
          messageId: entry.id,
          role: entry.role === 'user' ? 'user' : 'assistant',
          snippet: `${start > 0 ? '…' : ''}${entry.content.slice(start, end).replace(/\s+/g, ' ')}${end < entry.content.length ? '…' : ''}`,
          at: entry.createdAt ?? conversation.updatedAt,
        })
      }
    }
    return hits.sort((a, b) => b.at - a.at).slice(0, 60)
  }

  /** Caps (or uncaps, with null) this chat's estimated spend. */
  async setChatBudget(conversationId: string, usd: number | null): Promise<void> {
    const conversation = this.require(conversationId)
    conversation.budgetUsd = usd && usd > 0 ? usd : undefined
    this.changed(conversation)
  }

  /** Estimated spend of one chat, from the token counts its replies reported. */
  private chatSpendUsd(conversation: Conversation): number {
    let total = 0
    for (const entry of conversation.messages) {
      if (entry.role !== 'assistant' || !entry.model) continue
      total += estimateCost(entry.model, entry.usage, this.store.settings.modelPricing) ?? 0
    }
    return total
  }

  /** Estimated spend over the last 30 days, all chats. Drives the monthly alerts. */
  private spendLast30dUsd(): number {
    const since = Date.now() - 30 * 24 * 3600_000
    let total = 0
    for (const id of this.store.ids()) {
      const conversation = this.store.get(id)
      if (!conversation) continue
      for (const entry of conversation.messages) {
        if (entry.role !== 'assistant' || !entry.model || (entry.createdAt ?? 0) < since) continue
        total += estimateCost(entry.model, entry.usage, this.store.settings.modelPricing) ?? 0
      }
    }
    return total
  }

  /** Fires each monthly-budget level (50/80/100%) once per month when crossed. */
  private checkSpendAlerts(): void {
    const cap = this.store.settings.monthlyBudgetUsd
    if (!cap || cap <= 0) return
    const spent = this.spendLast30dUsd()
    const now = new Date()
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    const fired = new Set(this.store.settings.spendAlertsFired ?? [])
    const before = fired.size
    for (const level of [0.5, 0.8, 1]) {
      const key = `${month}:${Math.round(level * 100)}`
      if (spent >= cap * level && !fired.has(key)) {
        fired.add(key)
        const label = level === 1 ? '100%' : `${Math.round(level * 100)}%`
        const message = `Hermes estimated spend reached ${label} of your ${formatCost(cap)} monthly budget (${formatCost(spent)} in the last 30 days).`
        this.audit?.record({ type: 'spend_alert', detail: message })
        this.onSpendAlert?.(message)
      }
    }
    if (fired.size !== before) {
      this.store.saveSettings({ spendAlertsFired: [...fired].slice(-24) })
    }
  }

  /** The permission preset for a folder: read-only, normal, or full-auto. */
  private folderProfileFor(folder: string): FolderProfile {
    const profiles = this.store.settings.folderProfiles
    if (!profiles) return 'normal'
    const key = profileKey(folder)
    for (const [candidate, preset] of Object.entries(profiles)) {
      if (profileKey(candidate) === key) return preset
    }
    return 'normal'
  }

  /**
   * Starts the test-and-fix loop: the model runs the command, fixes what
   * fails, and says when it passes — round by round, like a daemon scoped
   * to one command. Approvals still apply to every command it runs.
   */
  async startFixLoop(id: string, command: string): Promise<void> {
    const conversation = this.store.get(id)
    if (!conversation) throw new ChatError('That chat could not be found.')
    const trimmed = command.trim()
    if (!trimmed) throw new ChatError('The fix loop needs a command — for example “npm test”.')
    if (!conversation.workspace) {
      throw new ChatError('Pick a folder for this chat first — the loop runs its command there.')
    }
    if (conversation.busy) throw new ChatError('Wait for the current reply to finish, then start the fix loop.')
    conversation.fixLoop = { command: trimmed, rounds: 0, maxRounds: 10, active: true }
    this.audit?.record({ type: 'fixloop_start', conversationId: id, detail: trimmed })
    this.changed(conversation)
    const model =
      [...conversation.messages].reverse().find((entry) => entry.model)?.model ?? this.store.settings.model
    if (model) this.fixContinue(conversation, model, 'desktop')
  }

  /** Stops the test-and-fix loop after the current reply. */
  async stopFixLoop(id: string): Promise<void> {
    const conversation = this.store.get(id)
    if (!conversation?.fixLoop?.active) return
    conversation.fixLoop = { ...conversation.fixLoop, active: false }
    this.audit?.record({ type: 'fixloop_stop', conversationId: id, detail: conversation.fixLoop.command })
    this.changed(conversation)
  }

  /** Appends the next fix-loop round's instruction and starts its reply. False when out of rounds. */
  private fixContinue(conversation: Conversation, model: ModelRef, surface: Surface): boolean {
    const loop = conversation.fixLoop
    if (!loop?.active || loop.rounds >= loop.maxRounds) return false
    loop.rounds++
    conversation.messages.push(
      message(
        'user',
        `[Fix loop round ${loop.rounds} of ${loop.maxRounds}] Run \`${loop.command}\` now. If everything passes, say so plainly and end your reply with the line ${FIX_PASSED}. If anything fails, fix the cause, run it again if you can, and briefly say what was wrong. Do not declare success unless the command actually passed.`,
      ),
    )
    this.changed(conversation)
    this.reply(conversation, model, surface)
    return true
  }

  /** Commits any uncommitted daemon work, pushes the branch, and opens a GitHub PR. */
  async openDaemonPr(conversationId: string): Promise<string> {
    const conversation = this.store.get(conversationId)
    if (!conversation) throw new ChatError('That chat could not be found.')
    const worktree = conversation.daemon?.worktree
    if (!worktree) throw new ChatError('This chat has no daemon worktree to open a pull request from.')
    await commitDaemonWorktree(worktree)
    await pushDaemonBranch(worktree)
    const url = await openDaemonPullRequest(worktree, conversation.daemon?.goal ?? 'Hermes daemon work')
    this.audit?.record({ type: 'pr_opened', conversationId, detail: url })
    return url
  }

  /** A fresh chat holding a screenshot (from the snip hotkey), waiting for the user's first words. */
  createChatWithAttachment(dataUrl: string, name: string): string {
    const now = Date.now()
    const conversation: Conversation = {
      id: crypto.randomUUID(),
      title: 'Screenshot',
      pinned: false,
      createdAt: now,
      updatedAt: now,
      mode: this.store.settings.mode,
      messages: [],
      busy: false,
      workspace: null,
    }
    const entry = message('user', '')
    entry.attachments = [{ name, kind: 'image', size: dataUrl.length, dataUrl }]
    conversation.messages.push(entry)
    this.store.add(conversation)
    this.announce(conversation)
    return conversation.id
  }

  /** What a daemon changed in its worktree, against the commit it forked from. */
  async daemonWorktreeDiff(conversationId: string): Promise<string> {
    const conversation = this.require(conversationId)
    const worktree = conversation.daemon?.worktree
    if (!worktree) throw new ChatError('This chat has no daemon worktree to review.')
    return worktreeDiff(worktree)
  }

  /** Merges the daemon branch into the original folder, restores the chat's folder, cleans up. */
  async mergeDaemonWorktree(conversationId: string): Promise<void> {
    const conversation = this.idle(conversationId)
    const worktree = conversation.daemon?.worktree
    if (!worktree) throw new ChatError('This chat has no daemon worktree to merge.')
    const summary = await mergeWorktree(worktree)
    conversation.workspace = worktree.root
    conversation.daemon = { ...conversation.daemon!, worktree: undefined }
    this.audit?.record({ type: 'worktree_merge', conversationId, detail: summary.split('\n')[0] })
    this.changed(conversation)
  }

  /** Throws the daemon's worktree away (checkout + branch) and restores the chat's folder. */
  async discardDaemonWorktree(conversationId: string): Promise<void> {
    const conversation = this.idle(conversationId)
    const worktree = conversation.daemon?.worktree
    if (!worktree) throw new ChatError('This chat has no daemon worktree to discard.')
    await removeDaemonWorktree(worktree)
    conversation.workspace = worktree.root
    conversation.daemon = { ...conversation.daemon!, worktree: undefined }
    this.audit?.record({ type: 'worktree_discard', conversationId, detail: worktree.branch })
    this.changed(conversation)
  }

  /** Null unless this is the desktop and the chat has a folder. */
  private workspaceFor(conversation: Conversation, surface: Surface): Workspace | null {
    if (surface !== 'desktop' || !conversation.workspace) return null
    try {
      return openWorkspace(conversation.workspace)
    } catch (error) {
      // The folder was moved, renamed or deleted since it was picked.
      console.error('[workspace] Can’t open the folder for this chat:', error)
      return null
    }
  }

  // --- Replies -------------------------------------------------------------

  /** Runs in the background. Every outcome ends up in the conversation itself. */
  private reply(conversation: Conversation, model: ModelRef, surface: Surface): void {
    const answer: ChatMessage = { ...message('assistant', ''), model }
    const controller = new AbortController()
    this.running.set(conversation.id, controller)
    conversation.busy = true
    conversation.updatedAt = Date.now()
    this.store.save(conversation)
    conversation.messages.push(answer)
    this.announce(conversation)

    const workspace = this.workspaceFor(conversation, surface)

    let said = ''
    let thought = ''
    let timer: NodeJS.Timeout | undefined
    const flush = () => {
      clearTimeout(timer)
      timer = undefined
      if (said) {
        const text = said
        said = ''
        this.emit({
          type: 'delta',
          conversationId: conversation.id,
          messageId: answer.id,
          at: answer.content.length - text.length,
          text,
        })
      }
      if (thought) {
        const text = thought
        thought = ''
        this.emit({
          type: 'thinking',
          conversationId: conversation.id,
          messageId: answer.id,
          at: (answer.thinking ?? '').length - text.length,
          text,
        })
      }
    }
    const later = () => {
      timer ??= setTimeout(flush, FLUSH_MS)
    }

    // Stopping mustn't depend on how quickly the connection notices.
    const stopped = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
    })
    stopped.catch(() => {})

    const run = async () => {
      // Fallback chain: if the chosen model cannot even start (provider down,
      // rate-limited, key missing), the next model in Settings takes over —
      // but only while this reply has produced nothing yet, so work already
      // done is never repeated or doubled.
      const chain = [model, ...(this.store.settings.fallbackModels ?? [])].filter(
        (entry, i, all) => all.findIndex((e) => e.provider === entry.provider && e.id === entry.id) === i,
      )
      let chainAt = 0
      let current = model
      const advanceChain = (): boolean => {
        if (chainAt >= chain.length - 1) return false
        chainAt++
        current = chain[chainAt]
        answer.model = current
        return true
      }

      // Long chats fold their early turns into a summary before they crowd the model out.
      await this.maybeCompact(conversation, model, controller.signal)

      // Not every model will take tools. If one refuses them, carry on as a plain chat.
      // A folder chat gets the full toolbox; a folder-less desktop chat still gets
      // the web tools, which need no folder. Phones get nothing at all.
      const folderTools = workspace !== null
      let offerTools = folderTools || surface === 'desktop'
      const profile = workspace ? this.folderProfileFor(workspace.root) : 'normal'
      const readOnlyMode = conversation.plan || profile === 'readonly'
      const mcpTools = folderTools && !readOnlyMode ? await this.mcp.definitions() : []
      const offeredTools = folderTools
        ? readOnlyMode
          ? TOOLS.filter((tool) => READ_ONLY_TOOLS.has(tool.name))
          : TOOLS
        : TOOLS.filter(
            (tool) => NO_FOLDER_TOOLS.has(tool.name) && (!readOnlyMode || READ_ONLY_TOOLS.has(tool.name)),
          )

      // Each round is one request. It ends when the model answers instead of asking for a tool.
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const provider = providerById(current.provider)
        const credentials = this.credentials.get(current.provider)
        if (!credentials) {
          if (advanceChain()) {
            round--
            continue
          }
          throw new ChatError(`Connect ${provider.name} in Settings to use this model.`)
        }
        // The answer so far is part of the history, so the model sees its own earlier turns.
        const history = conversation.messages.filter((entry) => entry !== answer).slice(conversation.compactedCount ?? 0)
        const stream = streamReply(
          provider,
          credentials,
          {
            model: current.id,
            maxOutput: this.cache.get(current.provider)?.models.find((entry) => entry.id === current.id)?.maxOutput,
            system: systemPrompt(
              conversation.mode,
              this.withProjectInstructions(conversation),
              workspace?.name,
              agentContextOf(workspace, this.store.settings.autoApprove, conversation, await this.memoryPrompt([...history].reverse().find((m) => m.role === 'user')?.content ?? '')),
            ),
            messages: toWire([...history, answer]),
            tools: offerTools ? [...offeredTools, ...mcpTools] : undefined,
            signal: controller.signal,
          },
          this.fetcher,
        )

        const calls: ToolCall[] = []
        let heard = false
        try {
          for (;;) {
            const step = await Promise.race([stream.next(), stopped])
            if (step.done) {
              if (step.value) answer.cutOff = step.value
              break
            }
            const chunk = step.value
            heard = true
            if (chunk.kind === 'text') {
              answer.content += chunk.text
              said += chunk.text
              later()
            } else if (chunk.kind === 'thinking') {
              answer.thinking = (answer.thinking ?? '') + chunk.text
              thought += chunk.text
              later()
            } else if (chunk.kind === 'usage') {
              const usage = (answer.usage ??= {})
              if (chunk.input != null) usage.inputTokens = chunk.input
              if (chunk.output != null) usage.outputTokens = chunk.output
            } else {
              // Hand over what has arrived, then start a fresh line for when the reply carries on.
              flush()
              if (answer.content && !/\s$/.test(answer.content)) answer.content += '\n\n'
              calls.push(chunk.call)
            }
          }
        } catch (error) {
          // The model was refused before it said anything, because it can't do tools.
          // Ask again without them: the system prompt has already told it to say so.
          if (round === 0 && offerTools && !heard && !controller.signal.aborted && refusesTools(error)) {
            offerTools = false
            continue
          }
          if (!answer.content.trim() && !answer.steps?.length && !controller.signal.aborted && advanceChain()) {
            this.audit?.record({
              type: 'model_fallback',
              conversationId: conversation.id,
              detail: `${current.provider}/${current.id}`,
            })
            round = -1
            continue
          }
          throw error
        }
        flush()

        if (!offerTools || calls.length === 0) break
        for (const call of calls) await this.useTool(workspace, conversation, answer, call, controller.signal)
      }
      // Twelve rounds of tools and still nothing to read is a failure, not an answer.
      if (!answer.content.trim() && !answer.steps?.length) {
        throw new ChatError(`${providerById(current.provider).name} sent an empty reply. Try again.`)
      }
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
        // A daemon agent says when it is done; the marker is machinery, not prose.
        const daemon = conversation.daemon
        const daemonDone = Boolean(daemon?.active && answer.content.includes(DAEMON_DONE))
        const fixLoop = conversation.fixLoop
        const fixPassed = Boolean(fixLoop?.active && answer.content.includes(FIX_PASSED))
        if (fixPassed) {
          answer.content = answer.content.replace(new RegExp(`\n?${FIX_PASSED}\s*$`), '').trimEnd()
        }
        if (daemonDone) {
          answer.content = answer.content.replace(new RegExp(`\\n?${DAEMON_DONE}\\s*$`), '').trimEnd()
        }
        if (this.store.get(conversation.id)) this.changed(conversation)
        else this.emit({ type: 'conversations', conversations: this.store.summaries() })
        // Daemon: keep working toward the goal, round by round, until the
        // model says done, the user stops it, or the rounds run out.
        // Track what the daemon's rounds cost, so a budget cap can stop it.
        if (daemon?.active && !answer.error) {
          const cost = estimateCost(answer.model ?? model, answer.usage, this.store.settings.modelPricing)
          if (cost !== undefined) daemon.spentUsd = (daemon.spentUsd ?? 0) + cost
        }
        if (daemon?.active && !daemonDone && !answer.error && !controller.signal.aborted) {
          const cap = this.store.settings.daemonBudgetUsd
          if (cap && cap > 0 && (daemon.spentUsd ?? 0) >= cap) {
            conversation.messages.push(
              message(
                'assistant',
                `Daemon stopped — it reached its $${cap} budget cap (${formatCost(daemon.spentUsd ?? 0)} spent over ${daemon.rounds} round${daemon.rounds === 1 ? '' : 's'}). Raise or remove the cap in Settings → General to resume.`,
              ),
            )
            this.audit?.record({
              type: 'daemon_budget_stop',
              conversationId: conversation.id,
              detail: formatCost(daemon.spentUsd ?? 0),
            })
            this.changed(conversation)
          } else if (this.daemonContinue(conversation, model, surface)) return
        }
        if (daemon?.active) {
          conversation.daemon = { ...daemon, active: false }
          this.changed(conversation)
        }
        // Test-and-fix loop: the model reports the command green (marker), the
        // chat budget runs out, or the rounds do — otherwise another round.
        if (fixLoop?.active && !answer.error && !controller.signal.aborted) {
          const cost = estimateCost(answer.model ?? model, answer.usage, this.store.settings.modelPricing)
          if (cost !== undefined) fixLoop.spentUsd = (fixLoop.spentUsd ?? 0) + cost
          const capped =
            conversation.budgetUsd != null &&
            conversation.budgetUsd > 0 &&
            this.chatSpendUsd(conversation) >= conversation.budgetUsd
          if (capped) {
            conversation.messages.push(
              message(
                'assistant',
                `Fix loop stopped — this chat reached its ${formatCost(conversation.budgetUsd ?? 0)} budget (${formatCost(this.chatSpendUsd(conversation))} spent). Raise or remove the cap to resume.`,
              ),
            )
            this.audit?.record({ type: 'fixloop_budget_stop', conversationId: conversation.id, detail: fixLoop.command })
            this.changed(conversation)
          } else if (fixPassed) {
            conversation.messages.push(
              message(
                'assistant',
                `\`${fixLoop.command}\` passes — fix loop finished after ${fixLoop.rounds} round${fixLoop.rounds === 1 ? '' : 's'} (${formatCost(fixLoop.spentUsd ?? 0)}).`,
              ),
            )
            this.audit?.record({ type: 'fixloop_done', conversationId: conversation.id, detail: fixLoop.command })
            this.changed(conversation)
          } else if (this.fixContinue(conversation, model, surface)) {
            return
          } else {
            conversation.messages.push(
              message(
                'assistant',
                `Fix loop stopped after ${fixLoop.maxRounds} rounds — \`${fixLoop.command}\` still is not green. Run it yourself to see the latest output, then start the loop again when ready.`,
              ),
            )
            this.changed(conversation)
          }
        }
        if (fixLoop?.active) {
          conversation.fixLoop = { ...fixLoop, active: false }
          this.changed(conversation)
        }
        // Prompt chains: record this step's reply, then run the next step.
        if (conversation.chain) {
          if (controller.signal.aborted) {
            conversation.chain = undefined
            this.changed(conversation)
          } else if (this.chainAfterReply(conversation, model, surface)) return
        }
        if (!answer.error && !controller.signal.aborted) {
          this.checkSpendAlerts()
          // Learn from ordinary exchanges only — loop goads would teach the wrong lessons.
          const prevUser = [...conversation.messages].slice(0, -1).reverse().find((entry) => entry.role === 'user')
          const loopRound =
            prevUser?.content.startsWith('[Daemon round') ||
            prevUser?.content.startsWith('[Fix loop round') ||
            prevUser?.content.startsWith('[Chain ')
          if (!loopRound) void this.learnFromReply(conversation, answer).catch(() => {})
        }
        if (!answer.error && !controller.signal.aborted) this.onNeedsYou?.('finished', conversation)
      })
  }

  /** Runs one tool the model asked for. A change to a file waits for the user first. */
  private async useTool(
    workspace: Workspace | null,
    conversation: Conversation,
    answer: ChatMessage,
    call: ToolCall,
    signal: AbortSignal,
  ): Promise<void> {
    const step: ToolStep = {
      id: call.id || crypto.randomUUID(),
      name: call.name,
      input: call.input,
      at: answer.content.length,
      status: 'waiting',
    }
    step.needsApproval = PERMISSION_TOOLS.has(call.name) || this.mcp.has(call.name)
    ;(answer.steps ??= []).push(step)
    // Plan mode is enforced here, not just by what's offered: a call the
    // model invents anyway still doesn't touch anything.
    if (conversation.plan && !READ_ONLY_TOOLS.has(call.name)) {
      step.status = 'failed'
      step.result = 'Plan mode is read-only, so this was not done. Turn plan mode off to let the agent make changes.'
      this.announce(conversation)
      return
    }
    // A chat with no folder can read the web, but a tool that needs the
    // folder's boundaries is still refused — even if the model invents it.
    if (!workspace && !NO_FOLDER_TOOLS.has(call.name)) {
      step.status = 'failed'
      step.result = 'That needs a folder — pick one with the folder button, and this chat can do it.'
      this.announce(conversation)
      return
    }
    // A read-only folder profile (Settings → General) refuses writes and commands the same way.
    const profile = workspace ? this.folderProfileFor(workspace.root) : 'normal'
    if (profile === 'readonly' && !READ_ONLY_TOOLS.has(call.name)) {
      step.status = 'failed'
      step.result =
        'This folder is set to read-only (Settings → General → Folder profiles), so changes and commands are refused here. Change the profile to allow them.'
      this.announce(conversation)
      return
    }
    if (workspace && CHANGES_FILES.has(call.name)) this.lookBefore(workspace, step, call)
    this.announce(conversation)

    try {
      if (call.error) throw new ChatError(call.error)
      // Auto-approve trusts the agent outright; otherwise anything that touches
      // the PC waits here, and stopping counts as a refusal.
      const needsPermission = PERMISSION_TOOLS.has(call.name) || this.mcp.has(call.name)
      const auto = needsPermission && (this.store.settings.autoApprove || profile === 'full')
      const decision: ApprovalDecision =
        needsPermission && !auto ? await this.waitForUser(step, conversation, signal) : { approved: true }
      if (!decision.approved) {
        step.status = 'rejected'
        step.result =
          call.name === 'run_command'
            ? 'The user did not allow this command. Do not run it; ask what they would prefer instead.'
            : call.name === 'delegate'
              ? 'The user did not allow a helper to be sent. Do the looking yourself, or ask what they would prefer.'
            : call.name === 'orchestrate'
              ? 'The user did not allow the orchestrated run. Do the work yourself in steps, or ask what they would prefer.'
              : call.name.startsWith('browser_')
                ? 'The user did not allow this browser action. Ask what they would prefer, or carry on without the browser.'
                : call.name === 'web_fetch'
                  ? 'The user did not allow this page to be fetched. Answer from what you already have.'
                  : call.name.startsWith('mcp_')
                    ? 'The user did not allow this tool-server call. Carry on without it, or ask what they would prefer.'
                  : 'The user did not allow this change. Ask what they would prefer, or answer without touching the file.'
        this.announce(conversation)
        return
      }
      // Per-hunk approval: the user picked which hunks to keep, so write exactly that.
      if (
        decision.content !== undefined &&
        (call.name === 'write_file' || call.name === 'edit_file') &&
        typeof call.input.path === 'string'
      ) {
        if (decision.content.length > 2_000_000) throw new ChatError('That edited change was too large to apply.')
        call = { ...call, name: 'write_file', input: { path: call.input.path, content: decision.content } }
        step.edited = true
      }
      if (auto) step.auto = true
      if (call.name === 'run_command') {
        // Named as running, with output streamed in, rather than a bare wait.
        step.status = 'running'
        this.announce(conversation)
      }
      if (call.name === 'delegate') {
        step.status = 'running'
        this.announce(conversation)
        const task = String(call.input.task ?? '').trim()
        if (!task) throw new ChatError('delegate needs a “task” describing what the helper should look into.')
        const model = answer.model ?? this.store.settings.model
        if (!model) throw new ChatError('Choose a model first — the helper needs one.')
        if (!workspace) throw new ChatError('delegate needs a folder — pick one with the folder button, and the helper can look there.')
        const lines: string[] = [`Helper: ${task}`]
        step.result = lines.join('\n')
        const summary = await this.runSubagent(workspace, model, task, signal, (line) => {
          lines.push(line)
          if (lines.length > 9) lines.splice(1, lines.length - 9)
          step.result = lines.join('\n')
          this.announce(conversation)
        })
        step.status = 'done'
        step.result = summary
        this.announce(conversation)
        return
      }
      if (call.name === 'orchestrate') {
        step.status = 'running'
        this.announce(conversation)
        const goal = String(call.input.goal ?? '').trim()
        if (!goal) throw new ChatError('orchestrate needs a “goal” describing what the workers should achieve together.')
        const model = answer.model ?? this.store.settings.model
        if (!model) throw new ChatError('Choose a model first — the workers need one.')
        if (!workspace) throw new ChatError('orchestrate needs a folder — pick one with the folder button, and the workers can work there.')
        const given = Array.isArray(call.input.tasks)
          ? call.input.tasks.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim()).slice(0, 6)
          : []
        const plan = given.length
          ? given
          : await this.planSubtasks(workspace, model, goal, signal)
        if (!plan.length) throw new ChatError('The planner could not break that goal into subtasks.')
        const parallel = call.input.parallel !== false
        const lines: string[] = [
          `Orchestrating “${goal}” — ${plan.length} worker${plan.length === 1 ? '' : 's'}${parallel ? ' in parallel' : ' one by one'}.`,
          ...plan.map((t, i) => `  ${i + 1}. ${t}`),
        ]
        step.result = lines.join('\n')
        const findings = await this.runWorkers(workspace, model, plan, goal, parallel, signal, (line) => {
          lines.push(line)
          if (lines.length > 12) lines.splice(1, lines.length - 12)
          step.result = lines.join('\n')
          this.announce(conversation)
        })
        const ok = findings.filter((f) => !f.startsWith('Worker failed'))
        const failed = findings.length - ok.length
        step.status = 'done'
        step.result =
          `Orchestration complete: ${ok.length} of ${findings.length} workers reported back` +
          (failed ? ` (${failed} failed)` : '') +
          '. Synthesis:\n\n' +
          (await this.synthesize(workspace, model, goal, plan, findings, signal))
        this.announce(conversation)
        return
      }
      if (call.name.startsWith('browser_')) {
        step.status = 'running'
        this.announce(conversation)
        const outcome = await this.browserTool(call, workspace)
        step.status = 'done'
        step.result = outcome.text
        if (outcome.image) step.image = outcome.image
        this.announce(conversation)
        return
      }
      if (this.mcp.has(call.name)) {
        step.status = 'running'
        this.announce(conversation)
        const outcome = await this.mcp.call(call.name, call.input)
        step.status = 'done'
        step.result = outcome.text
        if (outcome.image) step.image = outcome.image
        this.announce(conversation)
        return
      }
      if (call.name === 'app_screenshot') {
        if (!this.screen) throw new ChatError('Looking at the screen is not available in this build.')
        step.status = 'running'
        this.announce(conversation)
        const shot = await this.screen.screenshot(
          typeof call.input.target === 'string' && call.input.target.trim() ? call.input.target : undefined,
        )
        step.status = 'done'
        step.result = `A screenshot of “${shot.label}” is attached for you to look at.`
        step.image = shot.image
        this.announce(conversation)
        return
      }
      if (call.name === 'create_image') {
        step.status = 'running'
        this.announce(conversation)
        const model = answer.model ?? this.store.settings.model
        if (!model) throw new ChatError('Choose a model first — image generation needs a provider.')
        const outcome = await this.createImage(call, model)
        step.status = 'done'
        step.result = outcome.text
        step.image = outcome.image
        this.announce(conversation)
        return
      }
      if (call.name === 'edit_image') {
        step.status = 'running'
        this.announce(conversation)
        const model = answer.model ?? this.store.settings.model
        if (!model) throw new ChatError('Choose a model first — image editing needs a provider.')
        const outcome = await this.editImage(call, model, workspace, conversation)
        step.status = 'done'
        step.result = outcome.text
        step.image = outcome.image
        this.announce(conversation)
        return
      }
      if (call.name === 'transcribe_audio') {
        step.status = 'running'
        this.announce(conversation)
        const model = answer.model ?? this.store.settings.model
        if (!model) throw new ChatError('Choose a model first — transcription needs a provider.')
        step.result = await this.transcribeAudio(call, model, workspace)
        step.status = 'done'
        this.announce(conversation)
        return
      }
      let announced = 0
      const outcome = await runTool(workspace, call.name, call.input, signal, (output) => {
        const now = Date.now()
        if (now - announced < 80) return
        announced = now
        step.result = `$ ${String(call.input.command ?? '')}\n${output}`
        this.announce(conversation)
      }, {
        search: this.searchSetup(),
        fetchFn: this.fetcher,
        desktop: this.desktop ?? undefined,
        embed: this.embedderFor(answer.model ?? this.store.settings.model),
        terminals: this.terminals,
      })
      step.status = 'done'
      step.result = outcome.result
      if (outcome.path !== undefined) step.path = outcome.path
      if (outcome.before !== undefined) step.before = outcome.before
      if (outcome.created) step.created = true
    } catch (error) {
      step.status = signal.aborted ? 'rejected' : 'failed'
      step.result = signal.aborted ? 'The reply was stopped before this was done.' : messageOf(error)
    } finally {
      // Secrets never ride back to the model or linger readable in the transcript.
      if (this.store.settings.redactSecrets !== false && step.result) {
        const hits = scanSecrets(step.result)
        if (hits.length) {
          step.result = `${redactSecrets(step.result)}\n[${hits
            .map((hit) => `${hit.count}× ${hit.type}`)
            .join(', ')} redacted — Settings → General can turn this off.]`
          this.audit?.record({
            type: 'secret_redacted',
            conversationId: conversation.id,
            tool: step.name,
            path: step.path,
            detail: hits.map((hit) => `${hit.type}×${hit.count}`).join(', '),
          })
        }
      }
      this.audit?.record({
        type: 'tool',
        conversationId: conversation.id,
        tool: step.name,
        path: step.path,
        status: step.status,
        detail: step.auto ? 'auto-approved' : step.edited ? 'edited by user' : undefined,
      })
    }
    this.announce(conversation)
  }

  /** Generates one image through the connected OpenAI-compatible provider. */
  private async createImage(call: ToolCall, model: ModelRef): Promise<{ text: string; image: string }> {
    const prompt = needText(call, 'prompt')
    const provider = providerById(model.provider)
    const { root, key } = this.imageEndpoint(model, provider)
    const imageModel =
      String(call.input.model ?? '').trim() ||
      (model.provider.startsWith('openrouter') ? 'openai/gpt-image-1' : 'gpt-image-1')
    let response: Response
    try {
      response = await this.fetcher(`${root}/images/generations`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: imageModel, prompt, size: '1024x1024' }),
      })
    } catch (error) {
      throw new ChatError(`Image generation could not be reached: ${error instanceof Error ? error.message : String(error)}`)
    }
    const image = await this.imageFromResponse(response, 'Image generation')
    return { text: `Created an image (“${prompt.slice(0, 120)}”) with ${imageModel}.`, image }
  }

  /** The images endpoint for a model, or why it cannot be used. */
  private imageEndpoint(model: ModelRef, provider: ReturnType<typeof providerById>): { root: string; key: string } {
    if (provider.protocol === 'anthropic') {
      throw new ChatError(
        'Claude models cannot make images. Switch this chat to an OpenAI-compatible model (or name an image model from one) and try again.',
      )
    }
    const credentials = this.credentials.get(model.provider)
    if (!credentials?.key) throw new ChatError(`Connect ${provider.name} in Settings to work with images.`)
    const base = credentials.baseUrl || provider.defaultBaseUrl
    return { root: (provider.apiRoot?.(base) ?? base).replace(/\/+$/, ''), key: credentials.key }
  }

  /** The first image out of an images-endpoint answer, as a data URL. */
  private async imageFromResponse(response: Response, what: string): Promise<string> {
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 300)
      throw new ChatError(`${what} answered ${response.status}. ${detail}`.trim())
    }
    const data = (await response.json().catch(() => null)) as {
      data?: { b64_json?: string; url?: string }[]
    } | null
    const first = data?.data?.[0]
    let image: string | undefined
    if (first?.b64_json) {
      image = `data:image/png;base64,${first.b64_json}`
    } else if (first?.url) {
      const fetched = await this.fetcher(first.url).catch(() => null)
      if (fetched?.ok) {
        const bytes = Buffer.from(await fetched.arrayBuffer())
        image = `data:image/png;base64,${bytes.toString('base64')}`
      }
    }
    if (!image) throw new ChatError('The image provider answered, but sent no image back.')
    if (image.length > 3_200_000) throw new ChatError('The generated image was too large to attach to the chat.')
    return image
  }

  /** Edits a picture — a file in the folder, or the latest image in this chat — from a prompt. */
  private async editImage(
    call: ToolCall,
    model: ModelRef,
    workspace: Workspace | null,
    conversation: Conversation,
  ): Promise<{ text: string; image: string }> {
    const prompt = needText(call, 'prompt')
    const provider = providerById(model.provider)
    const { root, key } = this.imageEndpoint(model, provider)
    const imageModel =
      String(call.input.model ?? '').trim() ||
      (model.provider.startsWith('openrouter') ? 'openai/gpt-image-1' : 'gpt-image-1')
    let bytes: Buffer | undefined
    let filename = 'image.png'
    let mime = 'image/png'
    const pathInput = typeof call.input.path === 'string' ? call.input.path.trim() : ''
    if (pathInput) {
      if (!workspace) throw new ChatError('edit_image with a file path needs a folder chat — attach the picture to a message instead, or open a folder.')
      bytes = workspace.readBytes(pathInput)
      filename = pathInput.split(/[\\/]/).pop() || filename
      mime = mimeForName(filename, mime)
    } else {
      for (const message of [...conversation.messages].reverse()) {
        const step = [...(message.steps ?? [])].reverse().find((entry) => entry.image)
        const dataUrl = step?.image
        const parsed = dataUrl?.match(/^data:([^;,]+);base64,([\s\S]+)$/)
        if (parsed) {
          mime = parsed[1]
          bytes = Buffer.from(parsed[2], 'base64')
          filename = `chat-image.${mime.split('/')[1] ?? 'png'}`
          break
        }
      }
    }
    if (!bytes) {
      throw new ChatError('edit_image needs a picture to edit: give “path” (a file in this folder) or have an image earlier in this chat.')
    }
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(bytes)], { type: mime }), filename)
    form.append('prompt', prompt)
    form.append('model', imageModel)
    form.append('size', '1024x1024')
    let response: Response
    try {
      response = await this.fetcher(`${root}/images/edits`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}` },
        body: form,
      })
    } catch (error) {
      throw new ChatError(`Image editing could not be reached: ${error instanceof Error ? error.message : String(error)}`)
    }
    const image = await this.imageFromResponse(response, 'Image editing')
    return { text: `Edited the image (“${prompt.slice(0, 120)}”) with ${imageModel}.`, image }
  }

  /** Transcribes an audio file from the folder through the provider. */
  private async transcribeAudio(call: ToolCall, model: ModelRef, workspace: Workspace | null): Promise<string> {
    const provider = providerById(model.provider)
    if (provider.protocol === 'anthropic') {
      throw new ChatError(
        'Claude models cannot transcribe audio. Switch this chat to an OpenAI-compatible model with a speech-to-text model (whisper-1 by default) and try again.',
      )
    }
    const { root, key } = this.imageEndpoint(model, provider)
    const audioPath = typeof call.input.path === 'string' ? call.input.path.trim() : ''
    if (!audioPath) throw new ChatError('transcribe_audio needs “path” — an audio file in this folder.')
    if (!workspace) throw new ChatError('transcribe_audio needs a folder chat, so it can reach the audio file.')
    const bytes = workspace.readBytes(audioPath)
    if (bytes.length > 25_000_000) {
      throw new ChatError(`“${audioPath}” is ${Math.round(bytes.length / 1_000_000)} MB — providers cap transcription uploads at 25 MB. Split the recording first.`)
    }
    const filename = audioPath.split(/[\\/]/).pop() || 'audio.mp3'
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(bytes)], { type: mimeForName(filename, 'audio/mpeg') }), filename)
    form.append('model', String(call.input.model ?? '').trim() || 'whisper-1')
    let response: Response
    try {
      response = await this.fetcher(`${root}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}` },
        body: form,
      })
    } catch (error) {
      throw new ChatError(`Transcription could not be reached: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 300)
      throw new ChatError(`Transcription answered ${response.status}. ${detail}`.trim())
    }
    const data = (await response.json().catch(() => null)) as { text?: string } | null
    const text = data?.text?.trim()
    if (!text) throw new ChatError('The transcription came back empty — the audio may be silent or in a format the model rejects.')
    return `Transcription of ${audioPath}:\n\n${text.slice(0, 30_000)}`
  }

  /** Runs one browser_* tool against the Hermes browser window. Screenshots come back as images too. */
  private async browserTool(
    call: ToolCall,
    workspace: Workspace | null,
  ): Promise<{ text: string; image?: string }> {
    if (!this.browser) throw new ChatError('The Hermes browser is not available in this build.')
    // Downloads land in the chat's folder — never somewhere the user didn't pick.
    this.browser.setDownloadFolder(workspace ? path.join(workspace.root, '.hermes', 'downloads') : null)
    const input = call.input
    switch (call.name) {
      case 'browser_open':
        return { text: await this.browser.open(needText(call, 'url')) }
      case 'browser_snapshot':
        return { text: await this.browser.snapshot() }
      case 'browser_click':
        return { text: await this.browser.click(needText(call, 'target')) }
      case 'browser_type':
        return {
          text: await this.browser.type(needText(call, 'target'), String(input.text ?? ''), input.submit === true),
        }
      case 'browser_screenshot': {
        const image = await this.browser.screenshot()
        return { text: 'A screenshot of the Hermes browser window is attached for you to look at.', image }
      }
      case 'browser_close':
        return { text: await this.browser.close() }
      default:
        throw new ChatError(`“${call.name}” is not a browser tool.`)
    }
  }

  /**
   * A delegate helper: its own short tool loop over read-only tools, ending
   * in a report. It cannot write, run, delegate further, or use the browser —
   * the parent chat approved the handoff, and that approval is the whole
   * consent. Progress lines go to the delegate step as it works.
   */
  private async runSubagent(
    workspace: Workspace,
    model: ModelRef,
    task: string,
    signal: AbortSignal,
    progress: (line: string) => void,
  ): Promise<string> {
    model = this.routedModel(model)
    const provider = providerById(model.provider)
    const credentials = this.credentials.get(model.provider)
    if (!credentials) throw new ChatError(`Connect ${provider.name} in Settings to use this model.`)
    const context = agentContextOf(workspace, false, { plan: true } as unknown as Conversation)
    const system = [
      `You are a research helper inside the folder “${workspace.name}” in Hermes. You are read-only: list_files, glob_files, read_file and search_files are the only tools you have, and nothing you do can change a file or run a command.`,
      'Explore properly — find the relevant files, read them, search for the details — then finish with a concise report that answers the task: the facts, the file paths, and anything uncertain. The chat that sent you will act on your report, so be specific and quote the exact names, lines and values that matter.',
      context.files && `Project context and what this folder has learned:\n${context.files}`,
      context.skills?.length &&
        `Skills in this folder (read one when it fits):\n${context.skills.map((skill) => `- ${skill.name}: ${skill.description}`).join('\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n')
    let tools: typeof TOOLS | undefined = TOOLS.filter(
      (tool) =>
        READ_ONLY_TOOLS.has(tool.name) && tool.name !== 'update_todos' && tool.name !== 'orchestrate',
    )
    const messages: WireMessage[] = [{ role: 'user', content: task }]
    let answer = ''
    for (let round = 0; round < SUBAGENT_ROUNDS; round++) {
      if (signal.aborted) throw new Error('stopped')
      let text = ''
      const calls: ToolCall[] = []
      try {
        const stream = streamReply(
          provider,
          credentials,
          { model: model.id, system, messages, tools, signal },
          this.fetcher,
        )
        for await (const chunk of stream) {
          if (signal.aborted) throw new Error('stopped')
          if (chunk.kind === 'text') text += chunk.text
          else if (chunk.kind === 'toolCall') calls.push(chunk.call)
        }
      } catch (error) {
        // A model that refuses tools still owes the parent an answer.
        if (tools && refusesTools(error)) {
          tools = undefined
          continue
        }
        throw error
      }
      answer = text
      if (calls.length === 0) break
      messages.push({ role: 'assistant', content: text, toolCalls: calls })
      for (const call of calls) {
        if (signal.aborted) throw new Error('stopped')
        const label = call.input.path ?? call.input.pattern ?? call.input.query ?? ''
        progress(`· ${call.name}${label ? ` ${String(label)}` : ''}`)
        let result: string
        try {
          result = (await runTool(workspace, call.name, call.input, signal)).result
        } catch (error) {
          result = messageOf(error)
        }
        messages.push({ role: 'tool', toolCallId: call.id, content: result })
      }
    }
    const report = answer.trim()
    return report ? report.slice(0, SUBAGENT_REPORT_CHARS) : '(the helper came back with nothing)'
  }

  /** Asks the model to break a goal into a short numbered list of subtasks. */
  private async planSubtasks(
    workspace: Workspace,
    model: ModelRef,
    goal: string,
    signal: AbortSignal,
  ): Promise<string[]> {
    model = this.routedModel(model)
    const provider = providerById(model.provider)
    const credentials = this.credentials.get(model.provider)
    if (!credentials) throw new ChatError(`Connect ${provider.name} in Settings to use this model.`)
    const context = agentContextOf(workspace, false, { plan: true } as unknown as Conversation)
    const system = [
      `You plan research work inside the folder “${workspace.name}” in Hermes.`,
      'Break the goal into 2 to 6 independent, self-contained subtasks that parallel helper workers can explore at the same time. Each subtask must stand alone: name the files, areas or questions it covers, and assume the worker knows nothing else. Reply with ONLY a numbered list, one subtask per line, no introduction and no closing remarks.',
      context.files && `Project context:\n${context.files}`,
    ]
      .filter(Boolean)
      .join('\n\n')
    let text = ''
    const stream = streamReply(
      provider,
      credentials,
      { model: model.id, system, messages: [{ role: 'user', content: goal }], signal },
      this.fetcher,
    )
    for await (const chunk of stream) {
      if (signal.aborted) throw new Error('stopped')
      if (chunk.kind === 'text') text += chunk.text
    }
    return text
      .split(/\n+/)
      .map((line) => line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim())
      .filter((line) => line.length > 3)
      .slice(0, 6)
  }

  /**
   * Runs the subtasks through read-only workers — three at a time when
   * parallel, one by one otherwise. A worker that fails reports the failure
   * instead of sinking the whole run.
   */
  private async runWorkers(
    workspace: Workspace,
    model: ModelRef,
    tasks: string[],
    goal: string,
    parallel: boolean,
    signal: AbortSignal,
    progress: (line: string) => void,
  ): Promise<string[]> {
    const findings: string[] = new Array(tasks.length).fill('')
    const runOne = async (index: number): Promise<void> => {
      const task = tasks[index]
      progress(`Worker ${index + 1} started: ${task}`)
      try {
        const report = await this.runSubagent(
          workspace,
          model,
          `You are one of ${tasks.length} parallel workers serving this overall goal: ${goal}\n\nYour subtask: ${task}`,
          signal,
          (line) => progress(`Worker ${index + 1} ${line}`),
        )
        findings[index] = report
        progress(`Worker ${index + 1} reported back`)
      } catch (error) {
        if (signal.aborted) throw error
        findings[index] = `Worker failed: ${messageOf(error)}`
        progress(`Worker ${index + 1} failed: ${messageOf(error)}`)
      }
    }
    if (!parallel) {
      for (let i = 0; i < tasks.length; i++) {
        if (signal.aborted) throw new Error('stopped')
        await runOne(i)
      }
    } else {
      const WIDTH = 3
      for (let start = 0; start < tasks.length; start += WIDTH) {
        if (signal.aborted) throw new Error('stopped')
        await Promise.all(tasks.slice(start, start + WIDTH).map((_, i) => runOne(start + i)))
      }
    }
    return findings
  }

  /** Merges the workers' reports into one synthesized answer for the goal. */
  private async synthesize(
    workspace: Workspace,
    model: ModelRef,
    goal: string,
    tasks: string[],
    findings: string[],
    signal: AbortSignal,
  ): Promise<string> {
    model = this.routedModel(model)
    const provider = providerById(model.provider)
    const credentials = this.credentials.get(model.provider)
    if (!credentials) throw new ChatError(`Connect ${provider.name} in Settings to use this model.`)
    const context = agentContextOf(workspace, false, { plan: true } as unknown as Conversation)
    const system = [
      'You are the orchestrator in Hermes. Several read-only helper workers explored parts of a goal in parallel and reported back. Synthesize ONE clear answer to the goal from their reports: merge duplicates, keep the concrete facts, file paths and values, note anything a worker could not answer, and do not invent findings that no worker reported.',
      context.files && `Project context:\n${context.files}`,
    ]
      .filter(Boolean)
      .join('\n\n')
    const report = tasks
      .map((task, i) => `## Worker ${i + 1} — ${task}\n${findings[i] ?? '(no report)'}`)
      .join('\n\n')
    let text = ''
    const stream = streamReply(
      provider,
      credentials,
      {
        model: model.id,
        system,
        messages: [{ role: 'user', content: `Goal: ${goal}\n\n${report}` }],
        signal,
      },
      this.fetcher,
    )
    for await (const chunk of stream) {
      if (signal.aborted) throw new Error('stopped')
      if (chunk.kind === 'text') text += chunk.text
    }
    return text.trim() || findings.join('\n\n')
  }

  /**
   * Reads the file a change is about to touch, so the user can be shown the difference
   * before anything happens. A file that can't be read here will fail in a moment anyway,
   * with a message that says why.
   */
  private lookBefore(workspace: Workspace, step: ToolStep, call: ToolCall): void {
    const target = targetPath(call.name, call.input) ?? ''
    if (!target) return
    try {
      const current = workspace.readExisting(target)
      step.path = target
      if (current === null) step.created = true
      else step.before = current
    } catch {
      // Outside the folder, or not a file. The tool itself will explain.
    }
  }

  /** Resolves once the user has allowed or refused a change. Stopping counts as a refusal. */
  private waitForUser(step: ToolStep, conversation: Conversation, signal: AbortSignal): Promise<ApprovalDecision> {
    // A listener added to a signal that has already fired would never be called.
    if (signal.aborted) return Promise.resolve({ approved: false })
    return new Promise<ApprovalDecision>((resolve) => {
      const done = (decision: ApprovalDecision) => {
        this.approvals.delete(step.id)
        signal.removeEventListener('abort', onAbort)
        resolve(decision)
      }
      const onAbort = () => done({ approved: false })
      signal.addEventListener('abort', onAbort, { once: true })
      this.approvals.set(step.id, done)
      this.onNeedsYou?.('approval', conversation)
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

const findStep = (conversation: Conversation, stepId: string): ToolStep | undefined =>
  conversation.messages.flatMap((entry) => entry.steps ?? []).find((step) => step.id === stepId)

export function titleFrom(text: string): string {
  const line = text.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/\s+/g, ' ').trim() || 'Code'
  if (line.length <= 48) return line
  return `${line.slice(0, 48).replace(/\s+\S*$/, '')}…`
}

/**
 * Turns a chat into the turns a provider understands. A reply that used tools is
 * spread back out into what it was made of: what the model said, the calls it
 * made, and what came back. Thinking is left out on purpose — it is shown to the
 * reader but never sent back.
 *
 * Failed replies leave gaps, and some models insist on strictly alternating roles.
 */
export function toWire(messages: ChatMessage[]): WireMessage[] {
  const wire: WireMessage[] = []
  const addText = (role: 'user' | 'assistant', text: string | WirePart[]) => {
    if (!text || (typeof text === 'string' && !text)) return
    const previous = wire.at(-1)
    // Two messages in a row from the same side are joined, unless the first one asked for a tool.
    if (
      previous?.role === role &&
      typeof previous.content === 'string' &&
      typeof text === 'string' &&
      !(previous.role === 'assistant' && previous.toolCalls?.length)
    ) {
      previous.content += `\n\n${text}`
    } else wire.push({ role, content: text } as WireMessage)
  }

  for (const entry of messages) {
    if (entry.role === 'user') {
      addText('user', wireUserContent(entry))
      continue
    }
    const steps = entry.steps ?? []
    let cursor = 0
    for (let i = 0; i < steps.length; ) {
      // Calls asked for at the same point in the reply belong to the same turn.
      const here = steps[i].at
      const together = steps.filter((step) => step.at === here)
      i += together.length
      const stop = Math.min(Math.max(here, cursor), entry.content.length)
      const text = entry.content.slice(cursor, stop)
      cursor = Math.max(cursor, stop)
      wire.push({
        role: 'assistant',
        content: text,
        toolCalls: together.map((step) => ({ id: step.id, name: step.name, input: step.input })),
      })
      for (const step of together) {
        const image = step.image ? imagePartFrom(step.image) : undefined
        wire.push({
          role: 'tool',
          toolCallId: step.id,
          content: image
            ? [{ type: 'text', text: step.result ?? 'Screenshot.' }, image]
            : (step.result ?? 'Nothing came back.'),
        })
      }
    }
    addText('assistant', entry.content.slice(cursor))
  }
  return wire
}

/** Whether the reply failed because this model won't take tools, rather than for any other reason. */
function refusesTools(error: unknown): boolean {
  if (!(error instanceof ChatError)) return false
  return /refused the request \((?:400|404|422)\)|\btools?\b|\bfunction.?call/i.test(error.message)
}


/**
 * What a chat knows before it starts: its rules, memory and skills (folder
 * chats), whether plan mode and auto-approve apply, and the summary standing
 * in for compacted turns.
 */
function agentContextOf(
  workspace: Workspace | null,
  autoApprove: boolean,
  conversation: Conversation,
  memory?: string,
) {
  return {
    files: workspace?.contextFiles() || undefined,
    skills: workspace?.skillsIndex(),
    autoApprove,
    plan: conversation.plan || undefined,
    summary: conversation.summary,
    memory,
  }
}

/** Keeps attachments honest and bounded, whatever a client sends. */
function sanitizeAttachments(value: unknown): Attachment[] {
  if (!Array.isArray(value)) return []
  const out: Attachment[] = []
  for (const raw of value.slice(0, 10)) {
    const att = (raw ?? {}) as Partial<Attachment>
    const name = String(att.name ?? 'attachment').trim().slice(0, 200) || 'attachment'
    if (att.kind === 'image' && typeof att.dataUrl === 'string' && att.dataUrl.startsWith('data:image/') && att.dataUrl.length <= 2_500_000) {
      out.push({ name, kind: 'image', size: att.dataUrl.length, dataUrl: att.dataUrl })
    } else if (typeof att.content === 'string' && att.content) {
      out.push({ name, kind: 'text', size: att.content.length, content: att.content.slice(0, 30_000) })
    }
  }
  return out
}

/** What the model actually receives for a user turn: its words, its files, its images. */
function wireUserContent(entry: ChatMessage): string | WirePart[] {
  let text = entry.content
  const parts: WirePart[] = []
  for (const att of entry.attachments ?? []) {
    if (att.kind === 'text' && att.content) {
      text += `\n\n--- Attached file “${att.name}” ---\n${att.content}`
    } else if (att.kind === 'image' && att.dataUrl) {
      const part = imagePartFrom(att.dataUrl)
      if (part) parts.push(part)
      else text += `\n\n[Attached image: ${att.name}]`
    }
  }
  return parts.length ? [{ type: 'text', text }, ...parts] : text
}

/** A media type guess from a filename's ending, for uploads. */
function mimeForName(name: string, fallback: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  const known: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac', webm: 'audio/webm',
  }
  return known[ext] ?? fallback
}

function needText(call: ToolCall, field: string): string {
  const value = call.input[field]
  if (typeof value !== 'string' || !value.trim()) throw new ChatError(`${call.name} needs “${field}”.`)
  return value
}

/** A `data:` image URL as a wire part, when it parses as one. */
function imagePartFrom(dataUrl: string): WirePart | undefined {
  const match = dataUrl.match(/^data:([^;]+);base64,([\s\S]*)$/)
  return match ? { type: 'image', mediaType: match[1], data: match[2] } : undefined
}

/** The covered turns, flattened for the summariser. Tool results ride along, trimmed. */
function transcriptOf(messages: ChatMessage[], priorSummary?: string): string {
  const lines = messages.map((entry) => {
    const who = entry.role === 'user' ? 'User' : 'Assistant'
    const files = entry.attachments?.length ? ` [attachments: ${entry.attachments.map((att) => att.name).join(', ')}]` : ''
    const tools = entry.steps?.length
      ? entry.steps.map((step) => `  (${step.name}: ${(step.result ?? step.status).slice(0, 300)})`).join('\n')
      : ''
    return `${who}: ${entry.content}${files}${tools ? `\n${tools}` : ''}`
  })
  const body = [...(priorSummary ? [`Earlier summary:\n${priorSummary}`] : []), ...lines].join('\n\n')
  return body.length > 60_000 ? `${body.slice(0, 59_900)}…` : body
}

/** Parses the JSON fact list memory extraction asks for. Anything else is "nothing learned". */
function parseFactList(text: string): string[] {
  const match = text.match(/\[[\s\S]*\]/)
  if (match) {
    try {
      const parsed: unknown = JSON.parse(match[0])
      if (Array.isArray(parsed)) {
        return parsed
          .filter((value): value is string => typeof value === 'string')
          .map((value) => value.trim())
          .filter(Boolean)
          .slice(0, 3)
      }
    } catch {
      // Not JSON after all — falls through to nothing learned.
    }
  }
  return []
}

/** Folder-profile lookup key: resolved, and case-folded where paths do not care. */
function profileKey(folder: string): string {
  const resolved = path.resolve(folder)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function messageOf(error: unknown): string {
  if (error instanceof ChatError) return error.message
  return error instanceof Error && /terminated|socket|ECONN|network|net::ERR/i.test(`${error.message} ${error.cause ?? ''}`)
    ? 'The connection dropped before the reply finished.'
    : 'Something went wrong while getting the reply.'
}

/**
 * Normalizes a ChatGPT or Claude conversation export into the plain
 * { title, messages: [{ role, content }] } shape importChatsFrom already
 * sanitizes. Unrecognized items are dropped; an empty result means this
 * was not one of those exports.
 */
function foreignChats(parsed: unknown[]): { title?: unknown; messages: { role: string; content: string }[] }[] {
  const out: { title?: unknown; messages: { role: string; content: string }[] }[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    // Claude: { chat_messages: [{ sender: "human"|"assistant", text }] }
    if (Array.isArray(record.chat_messages)) {
      const messages = (record.chat_messages as Record<string, unknown>[])
        .map((entry) => ({
          role: entry?.sender === 'assistant' ? 'assistant' : entry?.sender === 'human' ? 'user' : '',
          content: typeof entry?.text === 'string' ? entry.text : '',
        }))
        .filter((entry) => entry.role && entry.content)
      if (messages.length) out.push({ title: record.name ?? record.title, messages })
      continue
    }
    // ChatGPT: { title, mapping: { id: { message: { author: { role }, content: { parts } } } } }
    if (record.mapping && typeof record.mapping === 'object') {
      const nodes = Object.values(record.mapping as Record<string, unknown>)
        .map((node) => (node as Record<string, unknown>)?.message as Record<string, unknown> | undefined)
        .filter(Boolean)
        .map((message) => {
          const author = message?.author as Record<string, unknown> | undefined
          const content = message?.content as Record<string, unknown> | undefined
          const parts = Array.isArray(content?.parts)
            ? (content.parts as unknown[]).filter((part): part is string => typeof part === 'string').join('')
            : ''
          return {
            role: author?.role === 'assistant' ? 'assistant' : author?.role === 'user' ? 'user' : '',
            content: parts,
            at: typeof message?.create_time === 'number' ? (message.create_time as number) : 0,
          }
        })
        .filter((entry) => entry.role && entry.content)
        .sort((a, b) => a.at - b.at)
      if (nodes.length) out.push({ title: record.title, messages: nodes })
    }
  }
  return out
}
