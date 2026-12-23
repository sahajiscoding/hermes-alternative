import {
  CHAT_METHODS,
  DESKTOP_METHODS,
  type AppEvent,
  type AppState,
  type ChatApi,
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
}

/** Builds the calls the desktop window and paired phones are allowed to make. */
export function createApi({ store, chat, updater, phone, onSettings }: Parts) {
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
    send: (input) => chat.send(input),
    editMessage: (...args) => chat.editMessage(...args),
    regenerate: (...args) => chat.regenerate(...args),
    stop: (id) => chat.stop(id),
    renameConversation: (...args) => chat.renameConversation(...args),
    setPinned: (...args) => chat.setPinned(...args),
    deleteConversation: (id) => chat.deleteConversation(id),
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
  }

  const run = (api: object, allowed: readonly string[], method: string, args: unknown[]): Promise<unknown> => {
    if (!allowed.includes(method)) return Promise.reject(new Error(`“${method}” isn’t available here.`))
    return (api as Record<string, (...values: unknown[]) => Promise<unknown>>)[method](...args)
  }

  return {
    fromDesktop: (method: string, args: unknown[]) =>
      run({ ...chatApi, ...desktopApi }, [...CHAT_METHODS, ...DESKTOP_METHODS], method, args),
    fromPhone: (method: string, args: unknown[]) =>
      run({ ...chatApi, getState: async () => forPhone(state()) }, CHAT_METHODS, method, args),
  }
}

// Phones talk plain HTTP on the local network, so they only get what the chat needs.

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

const settingsForPhone = (settings: Settings): Settings => ({ ...settings, instructions: '' })

/** Returns the version of an event a phone may see, or null to leave it out. */
export function eventForPhone(event: AppEvent): AppEvent | null {
  if (event.type === 'update' || event.type === 'phone') return null
  if (event.type === 'providers') return { ...event, providers: event.providers.map(providerForPhone) }
  if (event.type === 'settings') return { ...event, settings: settingsForPhone(event.settings) }
  return event
}
