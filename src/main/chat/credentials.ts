import path from 'node:path'
import type { ProviderId } from '../../shared/types.js'
import { readJson, writeJson } from '../files.js'
import { ChatError, type Credentials } from './providers.js'

/** Electron's safeStorage, which is backed by DPAPI on Windows. */
export interface Cipher {
  isEncryptionAvailable(): boolean
  encryptString(text: string): Buffer
  decryptString(data: Buffer): string
}

type Saved = Partial<Record<ProviderId, { key?: string; baseUrl?: string }>>

export class CredentialStore {
  private readonly file: string
  private readonly saved: Saved

  constructor(
    dataDir: string,
    private readonly cipher: Cipher,
  ) {
    this.file = path.join(dataDir, 'credentials.json')
    this.saved = readJson<Saved>(this.file) ?? {}
  }

  get(provider: ProviderId): Credentials | null {
    const entry = this.saved[provider]
    if (!entry) return null
    try {
      return {
        baseUrl: entry.baseUrl,
        key: entry.key && this.cipher.decryptString(Buffer.from(entry.key, 'base64')),
      }
    } catch {
      // The file came from another Windows account or PC. The key can't be recovered.
      return null
    }
  }

  set(provider: ProviderId, { key, baseUrl }: Credentials): void {
    if (key && !this.cipher.isEncryptionAvailable()) {
      throw new ChatError('This system has no secure key storage, so the key was not saved.')
    }
    this.saved[provider] = {
      baseUrl,
      key: key && this.cipher.encryptString(key).toString('base64'),
    }
    writeJson(this.file, this.saved)
  }

  remove(provider: ProviderId): void {
    delete this.saved[provider]
    writeJson(this.file, this.saved)
  }

  /** A named secret that is not a provider key (the web search key), in the same encrypted store. */
  getSecret(name: string): string | null {
    return this.get(name as ProviderId)?.key ?? null
  }

  setSecret(name: string, key: string | null): void {
    if (!key) this.remove(name as ProviderId)
    else this.set(name as ProviderId, { key })
  }
}
