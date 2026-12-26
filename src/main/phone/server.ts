import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import fastify, { type FastifyInstance } from 'fastify'
import fastifyStatic from '@fastify/static'
import fastifyWebsocket, { type WebSocket } from '@fastify/websocket'
import type { AppEvent, AppState, PhoneDevice, PhoneState } from '../../shared/types.js'
import { readJson, writeJson } from '../files.js'
import { PushService, type PushPayload } from './push.js'

const FIRST_PORT = 4152
const PORT_ATTEMPTS = 10
const MAX_WRONG_PINS = 5
const LOCKOUT_MS = 60_000

/** Close codes the phone reacts to. */
const UNAUTHORIZED = 4401

interface SavedDevice extends PhoneDevice {
  tokenHash: string
}

export interface PhoneServerOptions {
  dataDir: string
  /** The app's version, so a phone can say what it reached. */
  version?: string
  /** Web Push sender. Defaults to one on this data folder; `false` turns it off (tests). */
  push?: PushService | false
  /** Folder with the built web UI. */
  rendererDir: string
  /** Runs one of the calls a phone may make. Must reject anything else. */
  call: (method: string, args: unknown[]) => Promise<unknown>
  onChange: (state: PhoneState) => void
}

/**
 * Serves the chat to phones on the local network. It's off until the user turns
 * it on, and nothing except the page itself is available without pairing.
 */
export class PhoneServer {
  private app: FastifyInstance | null = null
  private port: number | undefined
  private error: string | undefined
  private pin = newPin()
  private wrongPins = 0
  private lockedUntil = 0
  private readonly devicesFile: string
  private devices: SavedDevice[]
  private readonly sockets = new Map<WebSocket, string>()
  private readonly push: PushService | null

  constructor(private readonly options: PhoneServerOptions) {
    this.push = options.push === false ? null : (options.push ?? new PushService(options.dataDir))
    this.devicesFile = path.join(options.dataDir, 'phones.json')
    this.devices = readJson<SavedDevice[]>(this.devicesFile) ?? []
  }

  get connected(): boolean {
    return this.sockets.size > 0
  }

  state(): PhoneState {
    return {
      running: this.app !== null,
      error: this.error,
      pin: this.app ? this.pin : undefined,
      port: this.port,
      addresses: localAddresses(),
      devices: this.devices.map(({ tokenHash: _hash, ...device }) => device),
    }
  }

  async start(): Promise<void> {
    if (this.app) return
    this.error = undefined
    for (let port = FIRST_PORT; port < FIRST_PORT + PORT_ATTEMPTS; port++) {
      const app = this.build()
      try {
        await app.listen({ port, host: '0.0.0.0' })
        this.app = app
        this.port = port
        break
      } catch (error) {
        await app.close()
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
          console.error('[phone] Could not start:', error)
          this.error = 'Phone access couldn’t start. Restart Hermes and try again.'
          break
        }
      }
    }
    if (!this.app && !this.error) this.error = 'Phone access couldn’t start because its ports are all in use.'
    this.changed()
  }

  async stop(): Promise<void> {
    const app = this.app
    this.app = null
    this.port = undefined
    this.error = undefined
    for (const socket of this.sockets.keys()) socket.close()
    await app?.close()
    this.changed()
  }

  rotatePin(): void {
    this.pin = newPin()
    this.wrongPins = 0
    this.changed()
  }

  removeDevice(id: string): void {
    this.devices = this.devices.filter((device) => device.id !== id)
    this.saveDevices()
    for (const [socket, deviceId] of this.sockets) {
      if (deviceId === id) socket.close(UNAUTHORIZED)
    }
    this.changed()
  }

  broadcast(event: AppEvent): void {
    if (this.sockets.size === 0) return
    const payload = JSON.stringify({ event })
    for (const socket of this.sockets.keys()) socket.send(payload)
  }

  /** Pings every subscribed phone. Safe to call when push is off. */
  async notifyAll(payload: PushPayload): Promise<void> {
    await this.push?.notifyAll(payload)
  }

  private build(): FastifyInstance {
    const app = fastify({ bodyLimit: 1_000_000 })
    void app.register(fastifyWebsocket, { options: { maxPayload: 2_000_000 } })
    void app.register(fastifyStatic, {
      root: path.join(this.options.rendererDir, 'assets'),
      prefix: '/assets/',
    })
    void app.register(async (routes) => {
      // The page uses relative asset paths, so it has to be served without a trailing slash.
      routes.get('/', (_request, reply) => reply.redirect('/mobile'))
      routes.get('/mobile/', (_request, reply) => reply.redirect('/mobile'))
      routes.get('/mobile', (_request, reply) =>
        reply.header('cache-control', 'no-cache').sendFile('index.html', this.options.rendererDir),
      )
      // Unauthenticated on purpose, and deliberately dull: a phone that can't
      // pair needs to know whether it reached this PC at all, and nothing here
      // is worth knowing to anyone else on the Wi-Fi.
      routes.get('/api/hello', (_request, reply) =>
        reply.header('cache-control', 'no-store').send({ service: 'hermes-alternative', version: this.options.version ?? null }),
      )
      routes.post('/api/pair', (request, reply) => {
        const body = (request.body ?? {}) as { pin?: unknown; name?: unknown }
        const result = this.pair(String(body.pin ?? ''), String(body.name ?? 'Phone'))
        return reply.status('token' in result ? 200 : 403).send(result)
      })
      routes.get('/api/socket', { websocket: true }, (socket) => this.accept(socket))

      // The bridge-style API: scripts and other apps over Wi-Fi, with the
      // token pairing already issued. Same reach as a paired phone — chat
      // and, when the PC allows it, answering waiting prompts. Never keys,
      // files, or settings.
      routes.get('/api/v1/health', (request, reply) =>
        this.guard(request, reply, async () => ({ ok: true, service: 'hermes-alternative', port: this.port })),
      )
      routes.get('/api/v1/state', (request, reply) =>
        this.guard(request, reply, async () => this.options.call('getState', [])),
      )
      routes.get('/api/v1/conversations', (request, reply) =>
        this.guard(request, reply, async () => ((await this.options.call('getState', [])) as AppState).conversations),
      )
      routes.get('/api/v1/conversations/:id', (request, reply) =>
        this.guard(request, reply, async () => {
          const conversation = await this.options.call('getConversation', [(request.params as { id: string }).id])
          if (!conversation) throw new ApiError(404, 'No such conversation.')
          return conversation
        }),
      )
      routes.post('/api/v1/conversations', (request, reply) =>
        this.guard(request, reply, async () => ({ conversationId: await this.sendMessage(undefined, request.body) }), 201),
      )
      routes.post('/api/v1/conversations/:id/messages', (request, reply) =>
        this.guard(request, reply, async () => ({
          conversationId: await this.sendMessage((request.params as { id: string }).id, request.body),
        }), 202),
      )
      routes.post('/api/v1/conversations/:id/stop', (request, reply) =>
        this.guard(request, reply, async () => {
          await this.options.call('stop', [(request.params as { id: string }).id])
          return { ok: true }
        }),
      )
      routes.get('/sw.js', (_request, reply) =>
        reply.header('cache-control', 'no-cache').header('content-type', 'application/javascript').sendFile('sw.js', this.options.rendererDir),
      )
      routes.get('/api/v1/push/public-key', (request, reply) =>
        this.guard(request, reply, async () =>
          this.push ? { publicKey: this.push.publicKey } : (() => { throw new ApiError(503, 'Push isn’t available.') })(),
        ),
      )
      routes.post('/api/v1/push/subscribe', (request, reply) =>
        this.guard(request, reply, async (device) => {
          if (!this.push) throw new ApiError(503, 'Push isn’t available.')
          this.push.subscribe(device.id, (request.body as { subscription?: never })?.subscription as never)
          return { ok: true }
        }),
      )
      routes.post('/api/v1/push/unsubscribe', (request, reply) =>
        this.guard(request, reply, async () => {
          if (!this.push) throw new ApiError(503, 'Push isn’t available.')
          this.push.unsubscribe(String((request.body as { endpoint?: unknown })?.endpoint ?? ''))
          return { ok: true }
        }),
      )
      routes.post('/api/v1/conversations/:id/approvals/:stepId', (request, reply) =>
        this.guard(request, reply, async () => {
          const { id, stepId } = request.params as { id: string; stepId: string }
          const approve = (request.body as { approve?: unknown } | null)?.approve
          if (typeof approve !== 'boolean') throw new ApiError(400, 'Say {"approve": true} or {"approve": false}.')
          await this.options.call('approveStep', [id, stepId, approve])
          return { ok: true }
        }),
      )
    })
    return app
  }

  /** The paired device behind a request's token, if it has one. */
  private deviceFor(request: { headers: Record<string, string | string[] | undefined> }): SavedDevice | undefined {
    const header = request.headers.authorization ?? request.headers['x-hermes-token']
    const token = Array.isArray(header) ? header[0] : header?.replace(/^Bearer\s+/i, '')
    if (!token) return undefined
    const device = this.devices.find(({ tokenHash }) => tokenHash === hash(token))
    if (device) {
      device.lastSeen = Date.now()
      this.saveDevices()
    }
    return device
  }

  /** Runs `work` for a paired device, or turns an unpaired caller away. */
  private async guard(
    request: { headers: Record<string, string | string[] | undefined> },
    reply: { status: (code: number) => { send: (body: unknown) => unknown } },
    work: (device: SavedDevice) => Promise<unknown>,
    okStatus = 200,
  ) {
    const device = this.deviceFor(request)
    if (!device) {
      return reply.status(401).send({ error: 'Pair first: POST /api/pair with the PIN shown on the PC, then send the token as “Authorization: Bearer <token>”.' })
    }
    try {
      return reply.status(okStatus).send(await work(device))
    } catch (error) {
      if (error instanceof ApiError) return reply.status(error.status).send({ error: error.message })
      return reply.status(400).send({ error: (error as Error).message })
    }
  }

  /** Sends one message as the phone surface — chat only, never tools. */
  private async sendMessage(conversationId: string | undefined, body: unknown): Promise<string> {
    const input = (body ?? {}) as { text?: unknown; model?: unknown; mode?: unknown }
    const text = String(input.text ?? '').trim()
    if (!text) throw new ApiError(400, 'A message needs “text”.')
    let { model, mode } = input
    if (!model || !mode) {
      const state = (await this.options.call('getState', [])) as AppState
      model ??= state.settings.model
      mode ??= state.settings.mode
    }
    if (!model) throw new ApiError(400, 'No model is chosen on the PC yet. Pass “model” or pick one in Hermes.')
    return (await this.options.call('send', [{ conversationId, text, model, mode }])) as string
  }

  private pair(pin: string, name: string): { token: string } | { error: string } {
    if (Date.now() < this.lockedUntil) {
      return { error: 'Too many wrong PINs. Wait a minute, then use the new PIN on your PC.' }
    }
    if (pin !== this.pin) {
      if (++this.wrongPins >= MAX_WRONG_PINS) {
        this.lockedUntil = Date.now() + LOCKOUT_MS
        this.rotatePin()
      }
      return { error: 'That PIN doesn’t match the one on your PC.' }
    }
    const token = crypto.randomBytes(32).toString('base64url')
    const now = Date.now()
    this.devices.push({
      id: crypto.randomUUID(),
      name: name.slice(0, 40) || 'Phone',
      tokenHash: hash(token),
      pairedAt: now,
      lastSeen: now,
    })
    this.saveDevices()
    // Each PIN pairs one phone, so an old QR code or screenshot is worthless.
    this.rotatePin()
    return { token }
  }

  /** The first message has to be `{ token }`. After that: `{ id, method, args }`. */
  private accept(socket: WebSocket): void {
    const timeout = setTimeout(() => socket.close(UNAUTHORIZED), 10_000)

    socket.on('close', () => {
      clearTimeout(timeout)
      if (this.sockets.delete(socket)) this.changed()
    })
    socket.on('error', () => socket.terminate())
    socket.on('message', (raw) => {
      let data: { token?: unknown; id?: unknown; method?: unknown; args?: unknown }
      try {
        data = JSON.parse(raw.toString())
      } catch {
        return socket.close(1003)
      }

      if (!this.sockets.has(socket)) {
        const device = this.devices.find(({ tokenHash }) => tokenHash === hash(String(data?.token ?? '')))
        if (!device) return socket.close(UNAUTHORIZED)
        clearTimeout(timeout)
        device.lastSeen = Date.now()
        this.saveDevices()
        this.sockets.set(socket, device.id)
        socket.send(JSON.stringify({ ready: true }))
        this.changed()
        return
      }

      const { id, method, args } = data
      this.options.call(String(method), Array.isArray(args) ? args : []).then(
        (value) => socket.send(JSON.stringify({ id, value })),
        (error: Error) => socket.send(JSON.stringify({ id, error: error.message })),
      )
    })
  }

  private saveDevices(): void {
    writeJson(this.devicesFile, this.devices)
  }

  private changed(): void {
    this.options.onChange(this.state())
  }
}

const newPin = () => crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')
const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

/** Addresses a phone on the same network can reach, most likely one first. */
function localAddresses(): string[] {
  const virtual = /vethernet|virtual|wsl|hyper-v|vmware|vbox|docker|tailscale|zerotier|loopback/i
  return Object.entries(os.networkInterfaces())
    .flatMap(([name, entries]) => (entries ?? []).map((entry) => ({ name, ...entry })))
    .filter((entry) => entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.'))
    .sort((a, b) => Number(virtual.test(a.name)) - Number(virtual.test(b.name)))
    .map((entry) => entry.address)
}

/** An error the Wi-Fi API can answer with its own status code. */
class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
