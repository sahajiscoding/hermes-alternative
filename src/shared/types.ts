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

/** The tools a model may use while it answers a chat that has a folder. */
export type ToolName =
  | 'list_files'
  | 'glob_files'
  | 'read_file'
  | 'search_files'
  | 'update_todos'
  | 'run_command'
  | 'write_file'
  | 'edit_file'
  | 'save_memory'
  | 'create_skill'

/** One tool the model used, and what came of it. */
export interface ToolStep {
  id: string
  name: ToolName | string
  input: Record<string, unknown>
  /** How far into `content` the reply had got when the model asked for this. */
  at: number
  status: 'waiting' | 'running' | 'done' | 'rejected' | 'failed'
  /** What was sent back to the model. */
  result?: string
  /** The file this step read or wrote, relative to the chat's folder. */
  path?: string
  /** What the file held before this step changed it. Absent for reads. */
  before?: string
  /** True when the step created the file rather than changing it. */
  created?: boolean
  /** Set once the user has put the file back the way it was. */
  undone?: boolean
  /** True when the user edited the proposed change (per-hunk approval) before it ran. */
  edited?: boolean
  /** True when this step ran without asking, because auto-approve is on. */
  auto?: boolean
  /** A browser screenshot this step captured, as a data URL. Sent back to the model as an image. */
  image?: string
  /**
   * Set when the step waited (or would wait) for the user's approval. File
   * tools are recognized by name in the renderer; MCP tools are dynamic, so
   * the main process flags them here.
   */
  needsApproval?: boolean
}

/** A tool server the user configured under Settings → Tools. Runs as a local process. */
export interface McpServerConfig {
  id: string
  name: string
  command: string
  args: string[]
  env?: Record<string, string>
  enabled: boolean
}

/** Where web_search looks things up. The key itself lives in the encrypted credential store. */
export type SearchProvider = 'brave' | 'tavily'

/** What a model charges per million tokens, in USD. Estimates only. */
export interface PricePer1M {
  input: number
  output: number
}

/** A prompt Hermes runs by itself on a timer (Settings → Tasks). */
export interface ScheduledTask {
  id: string
  prompt: string
  everyMinutes: number
  /** Five-field cron expression ("0 9 * * 1-5"). When set, it replaces everyMinutes. */
  cron?: string
  folder: string | null
  model: ModelRef
  mode: ChatMode
  enabled: boolean
  createdAt: number
  /** Epoch ms of the next run. */
  nextRunAt: number
  lastRunAt?: number
  /** Folder whose changes fire this task (debounced). */
  watchPath?: string
  /** Secret that lets a local webhook (POST /triggers/<token>) fire this task. */
  webhookToken?: string
}

/** One scheduled-task firing, kept so the user can see what ran and open it. */
export interface TaskRun {
  taskId: string
  /** The prompt as it was when this run started. */
  prompt: string
  at: number
  conversationId: string | null
  error?: string
}

export interface ArtifactFile {
  /** Where the file goes, relative to the folder the user picks. */
  path: string
  content: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  model?: ModelRef
  /** Files and images the user attached to this message. */
  attachments?: Attachment[]
  /** Token usage the provider reported for this reply, when it shares it. */
  usage?: { inputTokens?: number; outputTokens?: number }
  /** Set when the reply failed. `content` still holds whatever arrived first. */
  error?: string
  /** Why the reply ended early, if it did. */
  cutOff?: 'stopped' | 'length'
  /** What the model thought before it answered, when the provider shares it. */
  thinking?: string
  /** Files it read and changed while writing this reply, in order. */
  steps?: ToolStep[]
}

export interface SkillInfo {
  name: string
  description: string
  /** Path inside the folder, e.g. `.hermes/skills/cut-a-release/SKILL.md`. */
  path: string
}

export interface UsageModelRow {
  modelId: string
  provider: string
  replies: number
  inputTokens: number
  outputTokens: number
  /** Undefined when the model has no known price. */
  costUsd?: number
}

export interface UsageDayRow {
  /** YYYY-MM-DD, local time. */
  day: string
  replies: number
  costUsd: number
}

export interface UsageStats {
  totalCostUsd: number
  /** Replies whose model has no price, so their cost is missing from the total. */
  unpricedReplies: number
  totalInputTokens: number
  totalOutputTokens: number
  replies: number
  byModel: UsageModelRow[]
  /** Last 30 days, oldest first, including quiet days. */
  byDay: UsageDayRow[]
  topConversations: { id: string; title: string; costUsd: number; replies: number }[]
}

/** A background daemon agent working this conversation toward a goal, round by round. */
export interface DaemonWorktree {
  /** The folder the chat started in (where merges land). */
  root: string
  /** The git worktree the daemon works in. */
  path: string
  branch: string
  /** Commit the branch forked from. */
  base: string
}

export interface DaemonState {
  goal: string
  /** Continuation rounds started so far. */
  rounds: number
  maxRounds: number
  active: boolean
  /** Estimated USD spent on daemon rounds so far (drives the budget cap). */
  spentUsd?: number
  /** Set while this daemon works in an isolated git worktree. */
  worktree?: DaemonWorktree
}

/** The test-and-fix loop: run a command, fix the failures, repeat until it passes. */
export interface FixLoopState {
  command: string
  /** Continuation rounds started so far. */
  rounds: number
  maxRounds: number
  active: boolean
  /** Estimated USD spent on fix-loop rounds so far. */
  spentUsd?: number
}

/** One durable fact Hermes has learned about the user (long-term memory). */
export interface MemoryEntry {
  id: string
  text: string
  createdAt: number
  /** Embedding vector for semantic recall, when the provider offers embeddings. */
  embedding?: number[]
}

/** One step of a chain: a prompt where {{input}} is filled with the previous step's reply. */
export interface ChainStep {
  id: string
  label: string
  prompt: string
}

/** A named sequence of prompts that run back to back in one chat. */
export interface Chain {
  id: string
  name: string
  steps: ChainStep[]
}

/** A chain run in progress on a conversation. */
export interface ChainRunState {
  chainId: string
  /** Index of the step currently awaiting (or about to get) its reply. */
  stepIndex: number
  /** What the user typed when starting the run; feeds step one. */
  input: string
  /** Trimmed replies of finished steps, feeding the next step's {{input}}. */
  outputs: string[]
}

/** One changed file in a workspace repo, from `git status`. */
export interface GitFileChange {
  path: string
  staged: boolean
  unstaged: boolean
}

/** The state of a git repo the Git panel shows. `isRepo: false` when the folder is not one. */
export interface GitStatus {
  isRepo: boolean
  branch?: string
  files: GitFileChange[]
  ahead: number
  behind: number
}

export interface GitLogEntry {
  hash: string
  subject: string
}

/** A live shell the terminal drawer can show. */
export interface TerminalSessionInfo {
  name: string
  running: boolean
  exitCode: number | null
}

/** A named bundle of defaults (folder, model, instructions) chats can belong to. */
export interface Project {
  id: string
  name: string
  folder: string | null
  model: ModelRef | null
  instructions: string
  createdAt: number
}

/** A reusable prompt with {{slots}} the user fills in when launching it. */
export interface PromptTemplate {
  id: string
  name: string
  prompt: string
}

/** How much an agent may do inside one folder. */
export type FolderProfile = 'readonly' | 'normal' | 'full'

/** One full-text hit across every chat's messages. */
export interface MessageSearchHit {
  conversationId: string
  title: string
  messageId: string
  role: 'user' | 'assistant'
  snippet: string
  at: number
}

export interface ConversationSummary {
  id: string
  title: string
  pinned: boolean
  daemon?: DaemonState
  /** User labels for finding chats again ("work", "trips"). */
  tags?: string[]
  /** Project this chat is grouped under, when any. */
  projectId?: string
  createdAt: number
  updatedAt: number
  /** True while a reply is streaming. */
  busy: boolean
}

export interface Attachment {
  name: string
  kind: 'image' | 'text'
  /** Size in bytes (or characters, for text read on the device). */
  size: number
  /** Text content for files. Capped before it is stored. */
  content?: string
  /** Full data: URL for images the model can be shown. */
  dataUrl?: string
}

export interface Conversation extends ConversationSummary {
  mode: ChatMode
  messages: ChatMessage[]
  /** Plan mode: read-only. The model explores and proposes, but never writes or runs. */
  plan?: boolean
  /** Summary standing in for the compacted-away early turns. */
  summary?: string
  /** How many leading messages `summary` covers. */
  compactedCount?: number
  /** Folder on this PC the model may read and change. Null when it’s a plain chat. */
  workspace?: string | null
  /** The test-and-fix loop, while it is running. */
  fixLoop?: FixLoopState
  /** A chain run in progress on this chat, when one is running. */
  chain?: ChainRunState
  /** Estimated USD ceiling for this chat. New replies stop once it is spent. */
  budgetUsd?: number
}

export interface Settings {
  theme: Theme
  instructions: string
  model: ModelRef | null
  mode: ChatMode
  autoCheckUpdates: boolean
  phoneAccess: boolean
  /**
   * Let a paired phone (or a Wi-Fi API token) answer permission prompts —
   * approve or refuse a change or command waiting on this PC. Off by default.
   */
  phoneApprovals: boolean
  /** Show what a model thought before it answered, when the provider shares it. */
  showThinking: boolean
  /** Folder newly started chats work in. Remembered from the last one picked. */
  workspace: string | null
  /**
   * Let a folder chat write files and run commands — including installs —
   * without asking each time. Off by default; phones never get tools at all.
   */
  autoApprove: boolean
  /** Prompts that run themselves on a timer. */
  tasks?: ScheduledTask[]
  /** Per-model price overrides (USD per 1M tokens), keyed by model id, over the built-in estimates. */
  modelPricing?: Record<string, PricePer1M>
  /** Recent scheduled-task firings, newest first. */
  taskRuns?: TaskRun[]
  /** Let Hermes pick the cheapest connected model for compaction, helpers and scheduled tasks. */
  autoRoute?: boolean
  /** Closing the window hides Hermes to the tray; tasks, phone access and daemon agents keep running. */
  backgroundMode?: boolean
  /** Ordered fallback models: when a reply cannot even start on the chosen model, the next in line takes over. */
  fallbackModels?: ModelRef[]
  /** Stop a daemon once its estimated spend reaches this many USD. Unset means no cap. */
  daemonBudgetUsd?: number
  /** Saved daemon goals, offered as one-tap templates in the daemon prompt. */
  daemonGoals?: string[]
  /** Default for the daemon prompt's “work in a git worktree” checkbox. */
  daemonWorktree?: boolean
  /** Global hotkey that summons the quick-prompt window. Electron accelerator syntax. */
  quickHotkey?: string
  /** Tool servers (MCP) the user configured. Their tools join folder chats by name. */
  mcpServers?: McpServerConfig[]
  /** Which web search service `web_search` uses, when a key has been saved for it. */
  webSearchProvider?: SearchProvider
  /** True when a web search key is saved. The key itself is never in Settings. */
  webSearchKeyReady?: boolean
  /** Durable facts about the user, carried into every chat's system prompt. */
  memory?: MemoryEntry[]
  /** Learn memory automatically after replies. On unless turned off. */
  memoryAutoLearn?: boolean
  /** Named projects chats can belong to. */
  projects?: Project[]
  /** Reusable prompts with {{slots}}, offered in the composer. */
  promptTemplates?: PromptTemplate[]
  /** Per-folder agent permission presets, keyed by absolute folder path. */
  folderProfiles?: Record<string, FolderProfile>
  /** Redact likely secrets (keys, tokens, passwords) from tool results and exports. On unless turned off. */
  redactSecrets?: boolean
  /** Estimated USD over the last 30 days that triggers spend alerts, when set. */
  monthlyBudgetUsd?: number
  /** Spend-alert levels already fired this month ("2026-12:80"), so each fires once. */
  spendAlertsFired?: string[]
  /** Global hotkey that starts a screen snip. Electron accelerator syntax. */
  snipHotkey?: string
  /** Saved prompt chains (multi-step pipelines), run from the composer. */
  chains?: Chain[]
  /** Interface scale factor (0.8–1.4); 1 is the default size. */
  uiScale?: number
  /** Recall memory facts by meaning (embeddings) instead of recency. Off falls back to the newest facts. */
  memorySemantic?: boolean
  /** Embedding model override for semantic memory/search; unset uses the provider default. */
  embeddingModel?: string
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
  /** The same, for what the model is thinking rather than saying. */
  | { type: 'thinking'; conversationId: string; messageId: string; at: number; text: string }
  | { type: 'conversation'; conversation: Conversation }
  | { type: 'conversations'; conversations: ConversationSummary[] }
  | { type: 'providers'; providers: ProviderState[] }
  | { type: 'settings'; settings: Settings }
  | { type: 'update'; update: UpdateState }
  | { type: 'phone'; phone: PhoneState }
  /** A snip finished: open this chat (the screenshot is already inside). */
  | { type: 'openConversation'; id: string }

/** How the next reply should be written. */
export interface ReplyOptions {
  model: ModelRef
  mode: ChatMode
}

export interface SendInput extends ReplyOptions {
  conversationId?: string
  /**
   * The id to give a *new* chat, when the caller already picked one — an ACP
   * session names its conversation before the first message so a phone can keep
   * the same id across turns. Ignored when `conversationId` is set.
   */
  id?: string
  text: string
  /** Files/images going with this message. Text is capped; images ride as data URLs. */
  attachments?: Attachment[]
  /** Plan mode for a newly started chat. */
  plan?: boolean
  /** Folder a newly started chat may work in. Ignored when replying to an existing one. */
  workspace?: string | null
  /** Project a newly started chat belongs to. Ignored when replying to an existing one. */
  projectId?: string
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
  /** Lets a change or command that is waiting go ahead, or refuses it. Phones only when the user allows it. */
  approveStep(conversationId: string, stepId: string, approve: boolean, content?: string): Promise<void>
  /** Turns plan (read-only) mode on or off for a chat. */
  setPlan(conversationId: string, plan: boolean): Promise<void>
  /** Copies a chat up to and including one message, and opens the copy. Resolves with its id. */
  forkConversation(conversationId: string, messageId: string): Promise<string>
  /** Starts (or stops, with null) the background daemon agent on a chat. */
  setDaemon(conversationId: string, goal: string | null, useWorktree?: boolean): Promise<void>
  /** Full-text search across every chat's messages, with snippets. */
  searchAllMessages(query: string): Promise<MessageSearchHit[]>
  /** Moves a chat into a project (or out, with null), applying the project's folder. */
  setProject(conversationId: string, projectId: string | null): Promise<void>
  /** Caps this chat's estimated spend; null removes the cap. */
  setChatBudget(conversationId: string, usd: number | null): Promise<void>
  setConversationTags(conversationId: string, tags: string[]): Promise<void>
  /** Starts a saved chain on a chat: each step's reply feeds the next step's {{input}}. */
  startChain(conversationId: string, chainId: string, input: string): Promise<void>
  /** Stops a running chain after the current reply. */
  stopChain(conversationId: string): Promise<void>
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
  /** Opens Windows’ folder picker. Resolves with null when it was cancelled. */
  pickFolder(): Promise<string | null>
  /** Gives a chat a folder to work in, or takes it away. A null id sets it for new chats. */
  setWorkspace(conversationId: string | null, path: string | null): Promise<void>
  /** Lets a change the model asked for go ahead, or refuses it. */
  approveStep(conversationId: string, stepId: string, approve: boolean, content?: string): Promise<void>
  /** Puts a file back the way it was before a step changed it. */
  undoStep(conversationId: string, stepId: string): Promise<void>
  /** Puts back every file this reply changed, newest first. */
  undoTurn(conversationId: string, messageId: string): Promise<void>
  /** Lifetime token usage and estimated spend, for the Usage dashboard. */
  getUsageStats(): Promise<UsageStats>
  /** Opens a fresh chat holding an overnight digest (task runs, daemons, spend). */
  createMorningBrief(): Promise<string>
  /** The whole profile (chats + settings, never API keys) as one JSON document. */
  exportProfile(): Promise<string>
  /** Replaces all chats and settings from an exportProfile document. Resolves with the chat count. */
  importProfile(json: string): Promise<number>
  /** The audit log (tool calls, approvals, daemon events) as text. */
  getAuditLog(): Promise<string>
  /** What the daemon changed in its worktree, against where it forked. */
  daemonWorktreeDiff(conversationId: string): Promise<string>
  /** Merges the daemon's worktree branch into the original folder, then cleans up. */
  mergeDaemonWorktree(conversationId: string): Promise<void>
  /** Throws the daemon's worktree changes away and cleans up. */
  discardDaemonWorktree(conversationId: string): Promise<void>
  /** Adds one memory fact by hand. */
  addMemory(text: string): Promise<void>
  /** Forgets one memory fact. */
  deleteMemory(id: string): Promise<void>
  /** Forgets everything Hermes remembers. */
  clearMemory(): Promise<void>
  /** Creates or updates a project. Resolves with the full list. */
  saveProject(project: Project): Promise<Project[]>
  /** Deletes a project; its chats stay, ungrouped. Resolves with the full list. */
  deleteProject(id: string): Promise<Project[]>
  /** Starts the test-and-fix loop on a chat: run a command, fix failures, repeat until it passes. */
  startFixLoop(conversationId: string, command: string): Promise<void>
  /** Stops the test-and-fix loop after the current reply. */
  stopFixLoop(conversationId: string): Promise<void>
  /** Pushes the daemon branch and opens a GitHub pull request. Resolves with the PR URL. */
  openDaemonPr(conversationId: string): Promise<string>
  /** Crops the primary screen to `rect` (CSS pixels) and returns the image as a data URL for markup. The snip window stays open. */
  prepareSnip(rect: { x: number; y: number; width: number; height: number }): Promise<string | null>
  /**
   * Starts a chat with a finished snip image (a data URL) attached and resolves
   * with its id. A null image just closes the snip window.
   */
  finishSnip(dataUrl: string | null): Promise<string | null>
  /**
   * Saves files out of a plain reply into a folder the user just picked —
   * the no-folder path: the chat builds, then asks where it belongs.
   */
  saveFiles(folder: string, files: ArtifactFile[]): Promise<string[]>
  /** The git state of a workspace folder: branch, changed files, ahead/behind. */
  gitStatus(folder: string): Promise<GitStatus>
  /** One file's diff (staged or working tree) as text. */
  gitDiff(folder: string, path: string, staged: boolean): Promise<string>
  /** Recent commits, newest first. */
  gitLog(folder: string): Promise<GitLogEntry[]>
  /** Stages (or unstages, with false) files in a repo. */
  gitStage(folder: string, paths: string[], staged: boolean): Promise<void>
  /** Commits everything staged with a message. */
  gitCommit(folder: string, message: string): Promise<void>
  /** Pushes the current branch to its upstream. */
  gitPush(folder: string): Promise<void>
  /** The live terminal sessions (the agent's and the drawer's). */
  terminalList(): Promise<TerminalSessionInfo[]>
  /** Opens a shell in `cwd` (or the workspace default) and resolves with its info. */
  terminalStart(cwd: string | null): Promise<TerminalSessionInfo>
  /** Everything a session has printed so far. */
  terminalRead(name: string): Promise<{ output: string; running: boolean; exitCode: number | null }>
  /** Types into a live session. */
  terminalWrite(name: string, data: string): Promise<void>
  /** Ends a live session. */
  terminalKill(name: string): Promise<void>
  /** Shows (or hides) the agent's browser window so the user can watch it work. */
  setBrowserVisible(show: boolean): Promise<void>
  /** Opens a conversation in its own detached window (or focuses the existing one). */
  openChatWindow(conversationId: string): Promise<void>
  /** Publishes a chat as a private GitHub Gist (secrets redacted per settings) and resolves with its URL. */
  shareConversationAsGist(conversationId: string): Promise<string>
  /** Writes a code block from a reply into the chat's folder. Resolves with the written path. */
  applyCodeBlock(conversationId: string, path: string, content: string): Promise<string>
  /** Folds the older turns of a long chat into a summary the model keeps working from. */
  compactConversation(conversationId: string): Promise<void>
  /** Paths inside a folder, for @-mentions in the composer. */
  listWorkspaceFiles(folder: string): Promise<string[]>
  /** One file's contents for an @-mention. Capped; refuses paths outside the folder. */
  readWorkspaceFile(folder: string, path: string): Promise<string>
  /** The folder's skills, for `/` commands in the composer. */
  listWorkspaceSkills(folder: string): Promise<SkillInfo[]>
  /** The folder's uncommitted git changes, for `/diff`. Friendly text when it isn't a repo. */
  folderDiff(folder: string): Promise<string>
  /** Asks where to save a text file, then writes it. Resolves false when cancelled. */
  saveTextFile(name: string, content: string): Promise<boolean>
  /** Snapshots a window (or the screen) as a JPEG data URL, for the screen-watch toggle. Desktop only. */
  captureScreen(target?: string): Promise<string | null>
  /** Starts a configured MCP server once and lists its tools, for the Settings test button. Desktop only. */
  testMcpServer(server: McpServerConfig): Promise<string[]>
  /** Renders HTML to a real PDF and asks where to save it. Desktop only. */
  saveChatPdf(name: string, html: string): Promise<boolean>
  /** Every chat as one JSON backup string, for saveTextFile. */
  exportAllChats(): Promise<string>
  /** Asks for a backup file and brings its chats back. Resolves with how many were imported. */
  importChats(): Promise<number>
  /** Saves (or clears, with an empty string) the web search API key. */
  setWebSearchKey(key: string): Promise<void>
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
  'approveStep',
  'setPlan',
  'forkConversation',
  'setConversationTags',
  'setDaemon',
  'searchAllMessages',
  'setProject',
  'setChatBudget',
  'startChain',
  'stopChain',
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
  'pickFolder',
  'setWorkspace',
  'undoStep',
  'saveFiles',
  'compactConversation',
  'listWorkspaceFiles',
  'readWorkspaceFile',
  'listWorkspaceSkills',
  'folderDiff',
  'saveTextFile',
  'captureScreen',
  'testMcpServer',
  'saveChatPdf',
  'exportAllChats',
  'importChats',
  'setWebSearchKey',
  'undoTurn',
  'getUsageStats',
  'createMorningBrief',
  'exportProfile',
  'importProfile',
  'getAuditLog',
  'daemonWorktreeDiff',
  'mergeDaemonWorktree',
  'discardDaemonWorktree',
  'addMemory',
  'deleteMemory',
  'clearMemory',
  'saveProject',
  'deleteProject',
  'startFixLoop',
  'stopFixLoop',
  'openDaemonPr',
  'finishSnip',
  'prepareSnip',
  'gitStatus',
  'gitDiff',
  'gitLog',
  'gitStage',
  'gitCommit',
  'gitPush',
  'terminalList',
  'terminalStart',
  'terminalRead',
  'terminalWrite',
  'terminalKill',
  'setBrowserVisible',
  'openChatWindow',
  'shareConversationAsGist',
  'applyCodeBlock',
] as const satisfies readonly (keyof DesktopApi)[]

export type Subscribe = (listener: (event: AppEvent) => void) => () => void

/** What the preload script puts on `window.hermes`. */
export type DesktopBridge = ChatApi & DesktopApi & { subscribe: Subscribe }
