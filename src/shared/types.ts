/** Contract between the main process, the desktop window and paired phones. */

export type ProviderId =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'groq'
  | 'openrouter'
  | 'deepseek'
  | 'mistral'
  | 'xai'
  | 'cerebras'
  | 'moonshot'
  | 'ollama'
  | 'custom'

export type ChatMode = 'standard' | 'larp' | '67' | 'crash-out'

export type Theme = 'dark' | 'light' | 'system'

export interface ModelInfo {
  id: string
  name: string
  /** Largest reply the model allows, when the provider reports it. */
  maxOutput?: number
}

export interface ModelRef {
  provider: ProviderId
  id: string
}

export interface ProviderState {
  id: ProviderId
  name: string
  /** What the user has to supply for this provider. */
  needs: 'key' | 'url' | 'url-and-key'
  keyUrl?: string
  connected: boolean
  /** Last four characters of the saved key. The key itself never leaves the main process. */
  keyHint?: string
  baseUrl?: string
  models: ModelInfo[]
  error?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  model?: ModelRef
  /** Set when the reply failed. `content` still holds whatever arrived first. */
  error?: string
  /** Why the reply ended early, if it did. */
  cutOff?: 'stopped' | 'length'
}

export interface ConversationSummary {
  id: string
  title: string
  pinned: boolean
  createdAt: number
  updatedAt: number
  /** True while a reply is streaming. */
  busy: boolean
}

export interface Conversation extends ConversationSummary {
  mode: ChatMode
  messages: ChatMessage[]
}

export interface Settings {
  theme: Theme
  instructions: string
  model: ModelRef | null
  mode: ChatMode
  autoCheckUpdates: boolean
  phoneAccess: boolean
}

export interface UpdateState {
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'error'
  currentVersion: string
  version?: string
  /** Release notes as Markdown. */
  notes?: string
  releaseUrl: string
  /** False for the portable build and dev runs, which have to be updated by hand. */
  canInstall: boolean
  percent?: number
  error?: string
  checkedAt?: number
}

export interface PhoneDevice {
  id: string
  name: string
  pairedAt: number
  lastSeen: number
}

export interface PhoneState {
  running: boolean
  error?: string
  pin?: string
  addresses: string[]
  port?: number
  devices: PhoneDevice[]
}

export interface AppState {
  /** `phone` clients get a reduced surface: no keys, no updates, no device list. */
  surface: 'desktop' | 'phone'
  conversations: ConversationSummary[]
  providers: ProviderState[]
  settings: Settings
  update?: UpdateState
  phone?: PhoneState
}

export type AppEvent =
  /** `at` is where `text` starts in the message, so a client can tell what it already has. */
  | { type: 'delta'; conversationId: string; messageId: string; at: number; text: string }
  | { type: 'conversation'; conversation: Conversation }
  | { type: 'conversations'; conversations: ConversationSummary[] }
  | { type: 'providers'; providers: ProviderState[] }
  | { type: 'settings'; settings: Settings }
  | { type: 'update'; update: UpdateState }
  | { type: 'phone'; phone: PhoneState }

/** How the next reply should be written. */
export interface ReplyOptions {
  model: ModelRef
  mode: ChatMode
}

export interface SendInput extends ReplyOptions {
  conversationId?: string
  text: string
}

/** Calls available to both the desktop window and paired phones. */
export interface ChatApi {
  getState(): Promise<AppState>
  getConversation(id: string): Promise<Conversation | null>
  /** Finds conversations by title or message text. */
  searchConversations(query: string): Promise<ConversationSummary[]>
  /** Starts a reply and resolves with the conversation id. Text arrives as `delta` events. */
  send(input: SendInput): Promise<string>
  /** Replaces an earlier user message, drops everything after it and replies again. */
  editMessage(conversationId: string, messageId: string, text: string, options: ReplyOptions): Promise<void>
  /** Drops the last reply and asks again. */
  regenerate(conversationId: string, options: ReplyOptions): Promise<void>
  stop(conversationId: string): Promise<void>
  renameConversation(id: string, title: string): Promise<void>
  setPinned(id: string, pinned: boolean): Promise<void>
  deleteConversation(id: string): Promise<void>
}

/** Calls only the desktop window may make. */
export interface DesktopApi {
  saveCredentials(provider: ProviderId, input: { key?: string; baseUrl?: string }): Promise<ProviderState>
  removeCredentials(provider: ProviderId): Promise<void>
  refreshModels(provider: ProviderId): Promise<ProviderState>
  updateSettings(patch: Partial<Settings>): Promise<void>
  deleteAllConversations(): Promise<void>
  checkForUpdates(): Promise<void>
  downloadUpdate(): Promise<void>
  installUpdate(): Promise<void>
  newPin(): Promise<void>
  removeDevice(id: string): Promise<void>
}

export const CHAT_METHODS = [
  'getState',
  'getConversation',
  'searchConversations',
  'send',
  'editMessage',
  'regenerate',
  'stop',
  'renameConversation',
  'setPinned',
  'deleteConversation',
] as const satisfies readonly (keyof ChatApi)[]

export const DESKTOP_METHODS = [
  'saveCredentials',
  'removeCredentials',
  'refreshModels',
  'updateSettings',
  'deleteAllConversations',
  'checkForUpdates',
  'downloadUpdate',
  'installUpdate',
  'newPin',
  'removeDevice',
] as const satisfies readonly (keyof DesktopApi)[]

export type Subscribe = (listener: (event: AppEvent) => void) => () => void

/** What the preload script puts on `window.hermes`. */
export type DesktopBridge = ChatApi & DesktopApi & { subscribe: Subscribe }
