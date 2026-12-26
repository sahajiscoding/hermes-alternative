import { createRequire } from 'node:module'
import path from 'node:path'
import { readJson, writeJson } from '../files.js'

// web-push is CommonJS with no default export Node's ESM loader accepts,
// so it is required the old way and described structurally.
const webPush = createRequire(import.meta.url)('web-push') as {
  generateVAPIDKeys(): VapidKeys
  sendNotification(subscription: PushSubscriptionLike, payload: string, options: RequestOptionsLike): Promise<unknown>
}

export interface PushSubscriptionLike {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

interface RequestOptionsLike {
  vapidDetails: { subject: string; publicKey: string; privateKey: string }
  timeout?: number
}

export interface PushPayload {
  title: string
  body: string
  /** Where a tap on the notification lands. */
  url?: string
  tag?: string
}

export interface PushSubscriptionRecord {
  deviceId: string
  subscription: PushSubscriptionLike
}

type Sender = (subscription: PushSubscriptionLike, payload: string, options: RequestOptionsLike) => Promise<unknown>

interface VapidKeys {
  publicKey: string
  privateKey: string
}

/**
 * Web Push for paired phones: the ping that reaches a phone whose Hermes
 * tab is closed, which the live socket cannot do. Keys live in the app's
 * data folder; subscriptions are kept per paired device and forgotten
 * when the browser says they are gone.
 */
export class PushService {
  private readonly keysFile: string
  private readonly subscriptionsFile: string
  private readonly keys: VapidKeys
  private subscriptions: PushSubscriptionRecord[]

  constructor(
    dataDir: string,
    private readonly sender: Sender = (subscription, payload, options) => webPush.sendNotification(subscription, payload, options),
  ) {
    this.keysFile = path.join(dataDir, 'vapid.json')
    this.subscriptionsFile = path.join(dataDir, 'push-subscriptions.json')
    this.keys = readJson<VapidKeys>(this.keysFile) ?? this.makeKeys()
    this.subscriptions = readJson<PushSubscriptionRecord[]>(this.subscriptionsFile) ?? []
  }

  get publicKey(): string {
    return this.keys.publicKey
  }

  subscribe(deviceId: string, subscription: PushSubscriptionLike): void {
    if (!subscription?.endpoint || !subscription.keys?.p256dh || !subscription.keys?.auth) {
      throw new Error('That subscription is incomplete.')
    }
    this.subscriptions = this.subscriptions.filter(
      (entry) => entry.subscription.endpoint !== subscription.endpoint && entry.deviceId !== deviceId,
    )
    this.subscriptions.push({ deviceId, subscription })
    this.save()
  }

  unsubscribe(endpoint: string): void {
    this.subscriptions = this.subscriptions.filter((entry) => entry.subscription.endpoint !== endpoint)
    this.save()
  }

  /** Sends to every subscribed phone. Dead subscriptions are dropped quietly. */
  async notifyAll(payload: PushPayload): Promise<void> {
    const options: RequestOptionsLike = {
      vapidDetails: {
        subject: 'https://github.com/sahajiscoding/hermes-alternative',
        publicKey: this.keys.publicKey,
        privateKey: this.keys.privateKey,
      },
      timeout: 10_000,
    }
    const dead: string[] = []
    await Promise.all(
      this.subscriptions.map(async ({ subscription }) => {
        try {
          await this.sender(subscription, JSON.stringify(payload), options)
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode
          if (status === 404 || status === 410) dead.push(subscription.endpoint)
          else console.error('[push] Could not notify a phone:', error)
        }
      }),
    )
    if (dead.length) {
      this.subscriptions = this.subscriptions.filter((entry) => !dead.includes(entry.subscription.endpoint))
      this.save()
    }
  }

  private makeKeys(): VapidKeys {
    const keys = webPush.generateVAPIDKeys()
    writeJson(this.keysFile, keys)
    return keys
  }

  private save(): void {
    writeJson(this.subscriptionsFile, this.subscriptions)
  }
}
