import fs from 'node:fs'
import path from 'node:path'
import type { Conversation, ConversationSummary, Settings } from '../../shared/types.js'
import { readJson, writeJson } from '../files.js'

const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  instructions: '',
  model: null,
  mode: 'standard',
  autoCheckUpdates: true,
  phoneAccess: false,
  phoneApprovals: false,
  showThinking: true,
  workspace: null,
  autoApprove: false,
}

/** Conversations (one file each) and settings, kept on this PC. */
export class ChatStore {
  private readonly conversations = new Map<string, Conversation>()
  private readonly folder: string
  private readonly settingsFile: string
  settings: Settings

  constructor(dataDir: string) {
    this.folder = path.join(dataDir, 'conversations')
    this.settingsFile = path.join(dataDir, 'settings.json')
    this.settings = { ...DEFAULT_SETTINGS, ...readJson<Partial<Settings>>(this.settingsFile) }

    fs.mkdirSync(this.folder, { recursive: true })
    for (const name of fs.readdirSync(this.folder)) {
      if (!name.endsWith('.json')) continue
      const conversation = readJson<Conversation>(path.join(this.folder, name))
      if (conversation?.id && Array.isArray(conversation.messages)) {
        this.conversations.set(conversation.id, { ...conversation, busy: false })
      }
    }
  }

  get(id: string): Conversation | undefined {
    return this.conversations.get(id)
  }

  add(conversation: Conversation): void {
    this.conversations.set(conversation.id, conversation)
  }

  save(conversation: Conversation): void {
    // Deleted while its reply was still streaming: don't bring it back.
    if (this.conversations.get(conversation.id) !== conversation) return
    const { busy: _busy, ...rest } = conversation
    writeJson(this.fileFor(conversation.id), rest)
  }

  delete(id: string): void {
    if (this.conversations.delete(id)) fs.rmSync(this.fileFor(id), { force: true })
  }

  ids(): string[] {
    return [...this.conversations.keys()]
  }

  summaries(): ConversationSummary[] {
    return [...this.conversations.values()].map(summarize).sort(byRecent)
  }

  search(query: string): ConversationSummary[] {
    const needle = query.trim().toLowerCase()
    return [...this.conversations.values()]
      .filter(
        ({ title, messages }) =>
          title.toLowerCase().includes(needle) ||
          messages.some(({ content }) => content.toLowerCase().includes(needle)),
      )
      .map(summarize)
      .sort(byRecent)
  }

  saveSettings(patch: Partial<Settings>): Settings {
    this.settings = { ...this.settings, ...patch }
    writeJson(this.settingsFile, this.settings)
    return this.settings
  }

  private fileFor(id: string): string {
    return path.join(this.folder, `${id}.json`)
  }
}

const summarize = ({ messages: _messages, mode: _mode, ...summary }: Conversation): ConversationSummary => summary

const byRecent = (a: ConversationSummary, b: ConversationSummary) =>
  Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt
