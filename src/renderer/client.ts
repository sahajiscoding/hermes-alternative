import type { ChatApi, DesktopApi, DesktopBridge, Subscribe } from '../shared/types'

declare global {
  interface Window {
    /** Set by the preload script, so it only exists inside the desktop app. */
    hermes?: DesktopBridge
  }
}

/** What the chat UI talks to. Phones reach the same calls through the PC, minus `desktop`. */
export interface Client extends ChatApi {
  subscribe: Subscribe
  desktop: DesktopApi | null
}

export const desktopClient = (bridge: DesktopBridge): Client => ({ ...bridge, desktop: bridge })
