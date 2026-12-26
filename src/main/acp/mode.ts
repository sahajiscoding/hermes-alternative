import path from 'node:path'
import { app, safeStorage } from 'electron'
import { AuditLog } from '../chat/audit.js'
import { ElectronBrowserDriver, ElectronScreenDriver } from '../chat/browser.js'
import { CredentialStore } from '../chat/credentials.js'
import { ElectronDesktopDriver } from '../chat/desktop.js'
import type { Fetch } from '../chat/providers.js'
import { ChatService } from '../chat/service.js'
import { ChatStore } from '../chat/store.js'
import { AcpAgent } from './agent.js'
import { RpcConnection } from './protocol.js'

/**
 * `Hermes.exe acp`: the app as a headless ACP agent, for another program to drive.
 *
 * This is how the Sesori phone app runs Hermes. The bridge launches this
 * process, talks ACP over the pipe, and the phone shows the chat, the diffs and
 * the permission prompts. The same settings, keys, folders and checkpoints are
 * used — it is the same app, with the window replaced by a pipe.
 */
export function runAcp(fetchImpl: Fetch): void {
  const dataDir = path.join(app.getPath('userData'), 'data')
  // stdout carries the protocol. Anything the app would have printed goes to
  // stderr, where the bridge logs it instead of choking on it.
  console.log = (...args: unknown[]) => console.error(...args)

  const store = new ChatStore(dataDir)
  const connection = new RpcConnection(process.stdin, process.stdout, (line) => console.error(line))
  const agent = new AcpAgent({ store, version: app.getVersion(), connection })
  const chat = new ChatService(
    store,
    new CredentialStore(dataDir, safeStorage),
    (event) => agent.handleEvent(event),
    fetchImpl,
    new ElectronBrowserDriver(),
    new ElectronScreenDriver(),
    new ElectronDesktopDriver(),
    new AuditLog(dataDir),
  )
  agent.attach(chat)

  let leaving = false
  const leave = () => {
    if (leaving) return
    leaving = true
    agent.shutdown()
    chat.shutdown()
    app.exit(0)
  }
  // The client hanging up is the normal way this ends.
  process.stdin.on('end', leave)
  process.stdin.on('close', leave)
  process.on('SIGINT', leave)
  process.on('SIGTERM', leave)
  app.on('before-quit', () => agent.shutdown())
}
