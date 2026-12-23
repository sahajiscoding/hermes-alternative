import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import fastify, { type FastifyInstance } from 'fastify'
import fastifyStatic from '@fastify/static'
import fastifyWebsocket, { type WebSocket } from '@fastify/websocket'
import type { AppEvent, PhoneDevice, PhoneState } from '../../shared/types.js'
import { readJson, writeJson } from '../files.js'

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

  constructor(private readonly options: PhoneServerOptions) {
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
      routes.post('/api/pair', (request, reply) => {
        const body = (request.body ?? {}) as { pin?: unknown; name?: unknown }
        const result = this.pair(String(body.pin ?? ''), String(body.name ?? 'Phone'))
        return reply.status('token' in result ? 200 : 403).send(result)
      })
      routes.get('/api/socket', { websocket: true }, (socket) => this.accept(socket))
    })
    return app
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
