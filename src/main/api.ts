import {
  CHAT_METHODS,
  DESKTOP_METHODS,
  type AppEvent,
  type AppState,
  type ChatApi,
  type Conversation,
  type DesktopApi,
  type ProviderState,
  type Settings,
} from '../shared/types.js'
import type { ChatService } from './chat/service.js'
import type { ChatStore } from './chat/store.js'
import type { PhoneServer } from './phone/server.js'
import type { Updater } from './updater.js'

interface Parts {
  store: ChatStore
  chat: ChatService
  updater: Updater
  phone: () => PhoneServer
  onSettings: (settings: Settings, patch: Partial<Settings>) => Promise<void>
  /** Opens Windows’ folder picker. Lives here so the chat code never imports Electron. */
  pickFolder?: () => Promise<string | null>
  /** Asks where to save a text file and writes it, for `/export`. Same reason as above. */
  saveTextFile?: (name: string, content: string) => Promise<boolean>
  /** Asks for a text file and reads it, for chat backup import. Same reason as above. */
  openTextFile?: () => Promise<string | null>
  /** Renders HTML to a PDF at a path the user picks. Same reason as above. */
  savePdf?: (name: string, html: string) => Promise<boolean>
  /** Crops the screen for a snip and returns the image as a data URL. Lives in main (Electron). */
  prepareSnip?: (rect: { x: number; y: number; width: number; height: number }) => Promise<string | null>
  /** Finishes a screen snip with a data URL: starts a chat with the screenshot. Lives in main (Electron). */
  finishSnip?: (dataUrl: string | null) => Promise<string | null>
  /** Opens a conversation in its own window. Lives in main (Electron). */
  openChatWindow?: (conversationId: string) => void
}

/** Builds the calls the desktop window and paired phones are allowed to make. */
export function createApi({ store, chat, updater, phone, onSettings, pickFolder, saveTextFile, openTextFile, savePdf, prepareSnip, finishSnip, openChatWindow }: Parts) {
  const chooseFolder = pickFolder ?? (async () => null)
  const writeTextFile =
    saveTextFile ??
    (async () => {
      throw new Error('Saving files is only available inside the Hermes desktop app.')
    })
  const state = (): AppState => ({
    surface: 'desktop',
    conversations: store.summaries(),
    providers: chat.providers(),
    settings: store.settings,
    update: updater.state,
    phone: phone().state(),
  })

  const chatApi: ChatApi = {
    getState: async () => state(),
    getConversation: (id) => chat.getConversation(id),
    searchConversations: async (query) => store.search(query),
    // Everything the desktop window does may use the files in a chat's folder.
    send: (input) => chat.send(input, 'desktop'),
    editMessage: (...args) => chat.editMessage(...args, 'desktop'),
    regenerate: (...args) => chat.regenerate(...args, 'desktop'),
    stop: (id) => chat.stop(id),
    renameConversation: (...args) => chat.renameConversation(...args),
    setPinned: (...args) => chat.setPinned(...args),
    deleteConversation: (id) => chat.deleteConversation(id),
    approveStep: (...args) => chat.approveStep(...args),
    setPlan: (...args) => chat.setPlan(...args),
    forkConversation: (...args) => chat.forkConversation(...args),
    setConversationTags: (...args) => chat.setConversationTags(...args),
    setDaemon: (...args) => chat.setDaemon(...args),
    searchAllMessages: (...args) => chat.searchAllMessages(...args),
    setProject: (...args) => chat.setProject(...args),
    setChatBudget: (...args) => chat.setChatBudget(...args),
    startChain: (id, chainId, input) => chat.startChain(id, chainId, input, 'desktop'),
    stopChain: (id) => chat.stopChain(id),
  }

  const desktopApi: DesktopApi = {
    saveCredentials: (...args) => chat.saveCredentials(...args),
    removeCredentials: async (id) => chat.removeCredentials(id),
    refreshModels: (id) => chat.refreshModels(id),
    updateSettings: async (patch) => onSettings(store.saveSettings(patch), patch),
    deleteAllConversations: () => chat.deleteAllConversations(),
    checkForUpdates: () => updater.check(),
    downloadUpdate: () => updater.download(),
    installUpdate: async () => updater.install(),
    newPin: async () => phone().rotatePin(),
    removeDevice: async (id) => phone().removeDevice(id),
    pickFolder: () => chooseFolder(),
    setWorkspace: (...args) => chat.setWorkspace(...args),
    approveStep: (...args) => chat.approveStep(...args),
    undoStep: (...args) => chat.undoStep(...args),
    undoTurn: (...args) => chat.undoTurn(...args),
    getUsageStats: (...args) => chat.getUsageStats(...args),
    createMorningBrief: (...args) => chat.createMorningBrief(...args),
    exportProfile: (...args) => chat.exportProfile(...args),
    importProfile: (...args) => chat.importProfile(...args),
    getAuditLog: (...args) => chat.getAuditLog(...args),
    daemonWorktreeDiff: (...args) => chat.daemonWorktreeDiff(...args),
    mergeDaemonWorktree: (...args) => chat.mergeDaemonWorktree(...args),
    discardDaemonWorktree: (...args) => chat.discardDaemonWorktree(...args),
    addMemory: (...args) => chat.addMemory(...args),
    deleteMemory: (...args) => chat.deleteMemory(...args),
    clearMemory: (...args) => chat.clearMemory(...args),
    saveProject: (...args) => chat.saveProject(...args),
    deleteProject: (...args) => chat.deleteProject(...args),
    startFixLoop: (...args) => chat.startFixLoop(...args),
    stopFixLoop: (...args) => chat.stopFixLoop(...args),
    openDaemonPr: (...args) => chat.openDaemonPr(...args),
    prepareSnip: async (rect) => (prepareSnip ? prepareSnip(rect) : null),
    finishSnip: async (dataUrl) => (finishSnip ? finishSnip(dataUrl) : null),
    saveFiles: async (...args) => chat.saveFiles(...args),
    compactConversation: (...args) => chat.compactConversation(...args),
    listWorkspaceFiles: async (...args) => chat.listWorkspaceFiles(...args),
    readWorkspaceFile: async (...args) => chat.readWorkspaceFile(...args),
    listWorkspaceSkills: async (...args) => chat.listWorkspaceSkills(...args),
    folderDiff: async (...args) => chat.folderDiff(...args),
    saveTextFile: (...args) => writeTextFile(...args),
    exportAllChats: async (...args) => chat.exportAllChats(...args),
    importChats: async () => {
      if (!openTextFile) throw new Error('Opening files is only available inside the Hermes desktop app.')
      const text = await openTextFile()
      return text === null ? 0 : chat.importChatsFrom(text)
    },
    setWebSearchKey: async (...args) => chat.setWebSearchKey(...args),
    captureScreen: async (...args) => chat.captureScreen(...args),
    testMcpServer: async (...args) => chat.testMcpServer(...args),
    saveChatPdf: async (...args) => {
      if (!savePdf) throw new Error('Saving PDFs is only available inside the Hermes desktop app.')
      return savePdf(...args)
    },
    gitStatus: async (...args) => chat.gitStatus(...args),
    gitDiff: async (...args) => chat.gitDiff(...args),
    gitLog: async (...args) => chat.gitLog(...args),
    gitStage: async (...args) => chat.gitStage(...args),
    gitCommit: async (...args) => chat.gitCommit(...args),
    gitPush: async (...args) => chat.gitPush(...args),
    terminalList: async () => chat.terminalList(),
    terminalStart: async (cwd) => chat.terminalStart(cwd),
    terminalRead: async (name) => chat.terminalRead(name),
    terminalWrite: async (name, data) => chat.terminalWrite(name, data),
    terminalKill: async (name) => chat.terminalKill(name),
    setBrowserVisible: async (show) => chat.setBrowserVisible(show),
    openChatWindow: async (id) => {
      if (!openChatWindow) throw new Error('Detached windows are only available inside the Hermes desktop app.')
      openChatWindow(id)
    },
    shareConversationAsGist: async (id) => chat.shareConversationGist(id),
    applyCodeBlock: async (...args) => chat.applyCodeBlock(...args),
  }

  // Phones talk plain HTTP on the local network, so they only get what the chat needs.
  // In particular they never see or change anything on disk.
  const phoneApi: ChatApi = {
    ...chatApi,
    getState: async () => forPhone(state()),
    getConversation: async (id) => {
      const conversation = await chat.getConversation(id)
      return conversation && forPhoneConversation(conversation)
    },
    send: (input) => chat.send(input, 'phone'),
    setDaemon: (id, goal) => chat.setDaemon(id, goal, false, 'phone'),
    editMessage: (...args) => chat.editMessage(...args, 'phone'),
    regenerate: (...args) => chat.regenerate(...args, 'phone'),
    startChain: (id, chainId, input) => chat.startChain(id, chainId, input, 'phone'),
    // A paired phone may answer a waiting prompt only when the PC owner said so.
    approveStep: (...args) =>
      store.settings.phoneApprovals
        ? chat.approveStep(...args)
        : Promise.reject(new Error('Remote approvals are off. Turn on “Let paired phones approve changes” under Settings → Phone on the PC.')),
  }

  const run = (api: object, allowed: readonly string[], method: string, args: unknown[]): Promise<unknown> => {
    if (!allowed.includes(method)) return Promise.reject(new Error(`“${method}” isn’t available here.`))
    return (api as Record<string, (...values: unknown[]) => Promise<unknown>>)[method](...args)
  }

  return {
    fromDesktop: (method: string, args: unknown[]) =>
      run({ ...chatApi, ...desktopApi }, [...CHAT_METHODS, ...DESKTOP_METHODS], method, args),
    fromPhone: (method: string, args: unknown[]) => run(phoneApi, CHAT_METHODS, method, args),
  }
}

function forPhone(state: AppState): AppState {
  return {
    surface: 'phone',
    conversations: state.conversations,
    providers: state.providers.map(providerForPhone),
    settings: settingsForPhone(state.settings),
  }
}

const providerForPhone = ({ id, name, needs, connected, models }: ProviderState): ProviderState => ({
  id,
  name,
  needs,
  connected,
  models,
})

const settingsForPhone = (settings: Settings): Settings => ({ ...settings, instructions: '', workspace: null, autoApprove: false, mcpServers: undefined })

/** A phone sees what was said, never where on this PC it was said about. */
const forPhoneConversation = (conversation: Conversation): Conversation => ({ ...conversation, workspace: null })

/** Returns the version of an event a phone may see, or null to leave it out. */
export function eventForPhone(event: AppEvent): AppEvent | null {
  if (event.type === 'update' || event.type === 'phone') return null
  if (event.type === 'providers') return { ...event, providers: event.providers.map(providerForPhone) }
  if (event.type === 'settings') return { ...event, settings: settingsForPhone(event.settings) }
  if (event.type === 'conversation') return { ...event, conversation: forPhoneConversation(event.conversation) }
  return event
}
