import { useCallback, useEffect, useReducer } from 'react'
import type { AppEvent, AppState, Conversation } from '../../shared/types'
import type { Client } from '../client'

interface Loaded {
  app: AppState | null
  /** Conversations opened or updated since the app started. */
  conversations: Record<string, Conversation>
}

type Action =
  | { type: 'app'; app: AppState; keep: string | null }
  | { type: 'loaded'; conversation: Conversation }
  | { type: 'event'; event: AppEvent }

function reduce(state: Loaded, action: Action): Loaded {
  if (action.type === 'app') {
    // After a dropped connection, everything but the open conversation may be stale.
    const open = action.keep ? state.conversations[action.keep] : undefined
    return { app: action.app, conversations: open ? { [open.id]: open } : {} }
  }
  if (action.type === 'loaded') return withConversation(state, action.conversation)

  const { event } = action
  switch (event.type) {
    case 'openConversation':
      // Navigation, not data — chat-app listens for it separately.
      return state
    case 'conversation':
      return withConversation(state, event.conversation)
    case 'delta': {
      const conversation = state.conversations[event.conversationId]
      if (!conversation) return state
      const messages = conversation.messages.map((message) =>
        message.id === event.messageId
          ? { ...message, content: message.content.slice(0, event.at) + event.text }
          : message,
      )
      return withConversation(state, { ...conversation, messages })
    }
    case 'thinking': {
      const conversation = state.conversations[event.conversationId]
      if (!conversation) return state
      const messages = conversation.messages.map((message) =>
        message.id === event.messageId
          ? { ...message, thinking: (message.thinking ?? '').slice(0, event.at) + event.text }
          : message,
      )
      return withConversation(state, { ...conversation, messages })
    }
    case 'conversations': {
      const ids = new Set(event.conversations.map(({ id }) => id))
      const kept = Object.entries(state.conversations).filter(([id]) => ids.has(id))
      return {
        app: state.app && { ...state.app, conversations: event.conversations },
        conversations: Object.fromEntries(kept),
      }
    }
    case 'providers':
      return { ...state, app: state.app && { ...state.app, providers: event.providers } }
    case 'settings':
      return { ...state, app: state.app && { ...state.app, settings: event.settings } }
    case 'update':
      return { ...state, app: state.app && { ...state.app, update: event.update } }
    case 'phone':
      return { ...state, app: state.app && { ...state.app, phone: event.phone } }
  }
}

const withConversation = (state: Loaded, conversation: Conversation): Loaded => ({
  ...state,
  conversations: { ...state.conversations, [conversation.id]: conversation },
})

/** Mirrors the main process. `online` is always true on the desktop. */
export function useAppState(client: Client, online: boolean, openId: string | null, onError: (error: unknown) => void) {
  const [state, dispatch] = useReducer(reduce, { app: null, conversations: {} })

  useEffect(() => client.subscribe((event) => dispatch({ type: 'event', event })), [client])

  const load = useCallback(
    async (id: string) => {
      const conversation = await client.getConversation(id)
      if (conversation) dispatch({ type: 'loaded', conversation })
    },
    [client],
  )

  useEffect(() => {
    if (!online) return
    client.getState().then((app) => dispatch({ type: 'app', app, keep: openId }), onError)
    if (openId) load(openId).catch(onError)
    // Runs again after a reconnect, not whenever another conversation is opened.
  }, [client, online])

  return { ...state, load }
}
