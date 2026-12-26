import type { AppEvent, ChatApi } from '../../shared/types'
import { CHAT_METHODS } from '../../shared/types'
import type { Client } from '../client'

export type PhoneStatus = 'connecting' | 'online' | 'offline' | 'unpaired'

const UNAUTHORIZED = 4401
const OFFLINE = 'Your PC isn’t reachable. Check that Hermes is open and both devices are on the same Wi-Fi.'

/** Exchanges the PIN shown on the PC for this phone's own token. */
export async function pair(pin: string): Promise<string> {
  let response: Response
  try {
    response = await fetch('/api/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin, name: deviceName() }),
    })
  } catch {
    throw new Error(OFFLINE)
  }
  const result = (await response.json().catch(() => ({}))) as { token?: string; error?: string }
  if (!result.token) throw new Error(result.error ?? 'Pairing didn’t work. Try again.')
  return result.token
}

/**
 * Whether this PC answers at all. A phone that can't pair needs to tell "wrong
 * PIN" apart from "wrong Wi-Fi", and only the PC can say which it is.
 */
export async function probe(): Promise<{ reachable: boolean; version?: string }> {
  try {
    // Any answer at all means the PC is there; an old build just 404s.
    const response = await fetch('/api/hello', { cache: 'no-store' })
    const body = (await response.json().catch(() => ({}))) as { service?: string; version?: string }
    return { reachable: true, version: body.version ?? undefined }
  } catch {
    return { reachable: false }
  }
}

function deviceName(): string {
  const agent = navigator.userAgent
  if (/iPhone/.test(agent)) return 'iPhone'
  if (/iPad/.test(agent)) return 'iPad'
  if (/Android/.test(agent)) return 'Android phone'
  return 'Browser'
}

/** Keeps a connection to the PC open, reconnecting whenever it drops. */
export class PhoneConnection {
  private socket: WebSocket | null = null
  private retry: ReturnType<typeof setTimeout> | undefined
  private attempts = 0
  private nextId = 0
  private readonly waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private readonly listeners = new Set<(event: AppEvent) => void>()

  readonly client: Client

  constructor(
    private readonly token: string,
    private readonly onStatus: (status: PhoneStatus) => void,
  ) {
    const calls = Object.fromEntries(
      CHAT_METHODS.map((method) => [method, (...args: unknown[]) => this.call(method, args)]),
    ) as unknown as ChatApi
    this.client = {
      ...calls,
      desktop: null,
      subscribe: (listener) => {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      },
    }
  }

  open(): void {
    document.addEventListener('visibilitychange', this.wake)
    window.addEventListener('online', this.wake)
    this.connect()
  }

  close(): void {
    document.removeEventListener('visibilitychange', this.wake)
    window.removeEventListener('online', this.wake)
    clearTimeout(this.retry)
    const socket = this.socket
    this.socket = null
    socket?.close()
    this.failWaiting()
  }

  /** Phones freeze background tabs, so reconnect at once when the reader comes back. */
  private readonly wake = () => {
    if (document.visibilityState === 'visible' && !this.socket) this.connect()
  }

  private connect(): void {
    clearTimeout(this.retry)
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/socket`)
    this.socket = socket
    socket.onopen = () => socket.send(JSON.stringify({ token: this.token }))
    socket.onmessage = ({ data }) => this.receive(JSON.parse(data as string))
    socket.onclose = ({ code }) => {
      if (this.socket !== socket) return
      this.socket = null
      this.failWaiting()
      if (code === UNAUTHORIZED) return this.onStatus('unpaired')
      this.onStatus('offline')
      this.retry = setTimeout(() => this.connect(), Math.min(10_000, 500 * 2 ** this.attempts++))
    }
  }

  private receive(message: { ready?: true; event?: AppEvent; id?: number; value?: unknown; error?: string }): void {
    if (message.ready) {
      this.attempts = 0
      this.onStatus('online')
    } else if (message.event) {
      for (const listener of this.listeners) listener(message.event)
    } else if (message.id !== undefined) {
      const call = this.waiting.get(message.id)
      this.waiting.delete(message.id)
      if (message.error) call?.reject(new Error(message.error))
      else call?.resolve(message.value)
    }
  }

  private call(method: string, args: unknown[]): Promise<unknown> {
    if (this.socket?.readyState !== WebSocket.OPEN) return Promise.reject(new Error(OFFLINE))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.socket!.send(JSON.stringify({ id, method, args }))
    })
  }

  private failWaiting(): void {
    for (const { reject } of this.waiting.values()) reject(new Error(OFFLINE))
    this.waiting.clear()
  }
}
