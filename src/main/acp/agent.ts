import crypto from 'node:crypto'
import type { AppEvent, ChatMode, ChatMessage, Conversation, ModelRef, SendInput, ToolStep } from '../../shared/types.js'
import type { ChatService } from '../chat/service.js'
import type { ChatStore } from '../chat/store.js'
import { ACP_PROTOCOL_VERSION, RPC_ERRORS, RpcError, type RpcConnection } from './protocol.js'

/** Why a turn ended, in the protocol's words. */
export type AcpStopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled'

/** The two answers the phone is offered for a waiting change. */
const ALLOW = 'allow-once'
const REJECT = 'reject-once'

interface WaitingTurn {
  resolve: (stop: AcpStopReason) => void
  cancelled: boolean
}

interface AcpSession {
  /** The same id as the conversation, so history and replay stay one thing. */
  id: string
  /** Folder on this PC the session works in. */
  cwd: string
  model?: ModelRef
  mode: ChatMode
  /** Steps already announced, and how they looked last time. */
  steps: Map<string, ToolStep['status']>
  /** Steps whose permission has already been asked for. */
  asked: Set<string>
  turn?: WaitingTurn
}

export interface AcpAgentOptions {
  store: ChatStore
  version: string
  /** The pipe to the client. */
  connection: RpcConnection
}

/**
 * The ACP side of Hermes: one session per folder, one prompt per turn, and the
 * user's permission asked over the wire instead of in a desktop dialog.
 *
 * A client launches `Hermes.exe acp`, says hello, opens a session in a project
 * folder, and types. Everything Hermes already does — the model, the tools, the
 * approvals, the checkpoints — happens exactly as it does in the window; only
 * the interface is somewhere else.
 */
export class AcpAgent {
  private readonly sessions = new Map<string, AcpSession>()
  private chat: ChatService | null = null

  constructor(private readonly options: AcpAgentOptions) {
    this.routes()
  }

  /** Called once the chat service exists, which needs this agent's event sink. */
  attach(chat: ChatService): void {
    this.chat = chat
  }

  /** Every event the chat service emits passes through here on its way to the client. */
  handleEvent(event: AppEvent): void {
    if (event.type === 'delta') {
      const session = this.sessions.get(event.conversationId)
      if (!session) return
      this.update(session, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: event.text } })
      return
    }
    if (event.type === 'thinking') {
      const session = this.sessions.get(event.conversationId)
      if (!session) return
      this.update(session, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: event.text } })
      return
    }
    if (event.type === 'conversation') this.readConversation(event.conversation)
  }

  /** Stops every turn in flight, for when the client disappears. */
  shutdown(): void {
    for (const session of this.sessions.values()) {
      void this.chat?.stop(session.id).catch(() => {})
      session.turn?.resolve('cancelled')
      session.turn = undefined
    }
  }

  private routes(): void {
    const { connection } = this.options
    connection.onRequest('initialize', () => ({
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: {
        // `session/load` replays a session the phone already knows about.
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: false },
      },
      // The app already holds the user's keys; nothing to sign in to over here.
      authMethods: [],
      agentInfo: { name: 'Hermes Alternative', version: this.options.version },
    }))

    connection.onRequest('authenticate', () => ({}))

    connection.onRequest('session/new', (params) => this.newSession(params))
    connection.onRequest('session/load', (params) => this.loadSession(params))
    connection.onRequest('session/prompt', (params) => this.prompt(params))
    connection.onRequest('session/set_mode', (params) => this.setMode(params))

    connection.onNotification('session/cancel', (params) => this.cancel(params))
    connection.onNotification('$/cancel_request', (params) => this.cancel(params))
  }

  private newSession(params: Record<string, unknown>): unknown {
    const cwd = folderFrom(params.cwd) ?? this.options.store.settings.workspace
    if (!cwd) {
      throw new RpcError(
        RPC_ERRORS.invalidParams,
        'No folder for this session. Send one as “cwd”, or pick a folder in Hermes first.',
      )
    }
    const session: AcpSession = {
      id: crypto.randomUUID(),
      cwd,
      model: this.options.store.settings.model ?? undefined,
      mode: this.options.store.settings.mode,
      steps: new Map(),
      asked: new Set(),
    }
    this.sessions.set(session.id, session)
    return { sessionId: session.id }
  }

  /** Replays a session's history, so a reconnected phone sees what happened. */
  private loadSession(params: Record<string, unknown>): unknown {
    const id = text(params.sessionId)
    if (!id) throw new RpcError(RPC_ERRORS.invalidParams, 'session/load needs a “sessionId”.')
    const conversation = this.options.store.get(id)
    if (!conversation) throw new RpcError(RPC_ERRORS.invalidParams, 'That session isn’t on this PC any more.')

    const session: AcpSession = {
      id,
      cwd: folderFrom(params.cwd) ?? conversation.workspace ?? process.cwd(),
      model: [...conversation.messages].reverse().find((entry) => entry.model)?.model ?? this.options.store.settings.model ?? undefined,
      mode: conversation.mode,
      steps: new Map(),
      asked: new Set(),
    }
    this.sessions.set(id, session)

    for (const message of conversation.messages) {
      if (message.role === 'user') {
        if (message.content) this.update(session, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: message.content } })
        continue
      }
      if (message.thinking) {
        this.update(session, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: message.thinking } })
      }
      if (message.content) {
        this.update(session, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message.content } })
      }
      for (const step of message.steps ?? []) {
        session.steps.set(step.id, step.status)
        this.update(session, { sessionUpdate: 'tool_call', ...this.toolCall(step) })
      }
    }
    return { sessionId: id }
  }

  /** Runs one turn and answers when the reply (and its tools) are finished. */
  private async prompt(params: Record<string, unknown>): Promise<unknown> {
    const chat = this.requireChat()
    const session = this.requireSession(params)
    if (session.turn) {
      throw new RpcError(RPC_ERRORS.internal, 'Hermes is still answering the last thing you sent in this session.')
    }
    const { text: said, attachments } = this.readPrompt(params.prompt)
    if (!said && attachments.length === 0) throw new RpcError(RPC_ERRORS.invalidParams, 'Send something to say.')

    const model = session.model ?? this.options.store.settings.model
    if (!model) {
      throw new RpcError(
        RPC_ERRORS.internal,
        'No model is chosen on the PC yet. Pick one in Hermes under Settings → Models, then send again.',
      )
    }

    const finished = new Promise<AcpStopReason>((resolve) => {
      session.turn = { resolve, cancelled: false }
    })

    const input: SendInput = {
      id: session.id,
      conversationId: this.options.store.get(session.id) ? session.id : undefined,
      text: said,
      model,
      mode: session.mode,
      attachments: attachments.length ? attachments : undefined,
      workspace: session.cwd,
    }

    try {
      await chat.send(input, 'desktop')
    } catch (error) {
      session.turn = undefined
      return Promise.reject(error instanceof RpcError ? error : new RpcError(RPC_ERRORS.internal, (error as Error).message))
    }
    session.model = model
    return { stopReason: await finished }
  }

  private setMode(params: Record<string, unknown>): unknown {
    const session = this.requireSession(params)
    const mode = text(params.modeId)
    if (mode && (['standard', 'larp', '67', 'crash-out'] as string[]).includes(mode)) session.mode = mode as ChatMode
    return null
  }

  private cancel(params: Record<string, unknown>): void {
    const id = text(params.sessionId)
    if (!id) return
    const session = this.sessions.get(id)
    if (!session) return
    if (session.turn) {
      session.turn.cancelled = true
      void this.chat?.stop(id).catch(() => {})
    }
  }

  /** Turns a chat's state into call updates, permission requests and turn endings. */
  private readConversation(conversation: Conversation): void {
    const session = this.sessions.get(conversation.id)
    if (!session) return

    for (const message of conversation.messages) {
      for (const step of message.steps ?? []) {
        const before = session.steps.get(step.id)
        if (before === undefined) {
          session.steps.set(step.id, step.status)
          this.update(session, { sessionUpdate: 'tool_call', ...this.toolCall(step) })
        } else if (before !== step.status) {
          session.steps.set(step.id, step.status)
          this.update(session, {
            sessionUpdate: 'tool_call_update',
            toolCallId: step.id,
            status: acpStatus(step.status),
            content: this.toolContent(step),
          })
        }
        if (step.status === 'waiting' && !session.asked.has(step.id)) this.ask(session, step)
      }
    }

    if (!session.turn || conversation.busy) return
    const turn = session.turn
    session.turn = undefined
    const answer = [...conversation.messages].reverse().find((entry) => entry.role === 'assistant')
    if (turn.cancelled || answer?.cutOff === 'stopped') return turn.resolve('cancelled')
    if (answer?.error) {
      // The words the model provider gave are shown, then the turn ends as a refusal.
      this.update(session, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer.error } })
      return turn.resolve('refusal')
    }
    if (answer?.cutOff === 'length') return turn.resolve('max_tokens')
    turn.resolve('end_turn')
  }

  /** Asks the client — a phone, usually — to allow a change or a command. */
  private ask(session: AcpSession, step: ToolStep): void {
    const chat = this.chat
    if (!chat) return
    const { connection } = this.options
    session.asked.add(step.id)
    connection
      .request('session/request_permission', {
        sessionId: session.id,
        toolCall: { toolCallId: step.id, status: 'pending', ...this.toolCall(step) },
        options: [
          { optionId: ALLOW, name: 'Allow once', kind: 'allow_once' },
          { optionId: REJECT, name: 'Reject', kind: 'reject_once' },
        ],
      })
      .then((result) => chat.approveStep(session.id, step.id, selectedOption(result) === ALLOW))
      // No answer means no. Nothing runs while nobody is looking.
      .catch(() => chat.approveStep(session.id, step.id, false).catch(() => {}))
  }

  /** What a tool call looks like on the phone: its name, its target and its change. */
  private toolCall(step: ToolStep): Record<string, unknown> {
    return {
      toolCallId: step.id,
      title: title(step),
      kind: kind(step),
      status: acpStatus(step.status),
      content: this.toolContent(step),
      rawInput: step.input,
      locations: step.path ? [{ path: step.path }] : undefined,
    }
  }

  private toolContent(step: ToolStep): Record<string, unknown>[] {
    const path = step.path ?? text(step.input.path)
    const items: Record<string, unknown>[] = []
    if (path && (step.name === 'write_file' || step.name === 'edit_file')) {
      const before = step.created ? '' : (step.before ?? '')
      const find = text(step.input.find)
      const after = text(step.name === 'write_file' ? step.input.content : step.input.replace)
      if (after !== undefined) {
        // A whole-file write is one diff; an edit is the file it produces, or
        // the piece being swapped when the old text isn't where it was promised.
        const wholeFile = step.name === 'write_file' || !find || before.includes(find)
        items.push({ type: 'diff', path, oldText: wholeFile ? before : find, newText: after })
      }
    }
    const summary = step.result ?? (typeof step.input.command === 'string' ? `$ ${step.input.command}` : '')
    if (summary) items.push({ type: 'content', content: { type: 'text', text: summary.slice(0, 4000) } })
    return items
  }

  private update(session: AcpSession, update: Record<string, unknown>): void {
    this.options.connection.notify('session/update', { sessionId: session.id, update })
  }

  private readPrompt(raw: unknown): { text: string; attachments: NonNullable<SendInput['attachments']> } {
    const parts = Array.isArray(raw) ? raw : []
    const said: string[] = []
    const attachments: NonNullable<SendInput['attachments']> = []
    for (const part of parts) {
      const block = (part ?? {}) as Record<string, unknown>
      if (block.type === 'text' && typeof block.text === 'string') said.push(block.text)
      else if (block.type === 'resource_link' && typeof block.uri === 'string') said.push(block.uri)
      else if (block.type === 'image' && typeof block.data === 'string') {
        attachments.push({
          name: typeof block.uri === 'string' ? block.uri : 'image',
          kind: 'image',
          size: Math.ceil((block.data.length * 3) / 4),
          dataUrl: `data:${typeof block.mimeType === 'string' ? block.mimeType : 'image/png'};base64,${block.data}`,
        })
      }
    }
    return { text: said.join('\n').trim(), attachments }
  }

  private requireSession(params: Record<string, unknown>): AcpSession {
    const id = text(params.sessionId)
    const session = id ? this.sessions.get(id) : undefined
    if (!session) throw new RpcError(RPC_ERRORS.invalidParams, 'Start a session with session/new first.')
    return session
  }

  private requireChat(): ChatService {
    if (!this.chat) throw new RpcError(RPC_ERRORS.internal, 'Hermes is still starting. Try again in a moment.')
    return this.chat
  }
}

/** The option the client chose, whichever way it said so. */
function selectedOption(result: unknown): string | undefined {
  const outcome = (result as { outcome?: { outcome?: string; optionId?: string } } | null)?.outcome
  return outcome?.outcome === 'selected' ? outcome.optionId : undefined
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined)

const folderFrom = (value: unknown): string | undefined => text(value)

const acpStatus = (status: ToolStep['status']): 'pending' | 'in_progress' | 'completed' | 'failed' =>
  status === 'waiting'
    ? 'pending'
    : status === 'running'
      ? 'in_progress'
      : status === 'done'
        ? 'completed'
        : status === 'rejected'
          ? 'failed'
          : 'failed'

/** How the phone should label this call. */
function title(step: ToolStep): string {
  const path = step.path ?? text(step.input.path)
  const command = text(step.input.command)
  if (command) return `$ ${command}`
  return path ? `${step.name.replace(/_/g, ' ')} — ${path}` : step.name.replace(/_/g, ' ')
}

/** ACP's own word for what kind of thing this call is. */
function kind(step: ToolStep): 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'other' {
  switch (step.name) {
    case 'read_file':
    case 'glob_files':
    case 'list_files':
      return 'read'
    case 'search_files':
    case 'semantic_search':
      return 'search'
    case 'write_file':
    case 'edit_file':
    case 'save_memory':
    case 'create_skill':
    case 'edit_image':
      return 'edit'
    case 'run_command':
    case 'terminal_start':
    case 'terminal_write':
      return 'execute'
    case 'web_fetch':
    case 'browser_open':
    case 'browser_snapshot':
    case 'app_screenshot':
      return 'fetch'
    case 'update_todos':
      return 'think'
    default:
      return 'other'
  }
}
