import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerSaveBlocker, safeStorage, screen, shell, Tray } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import electronUpdater from 'electron-updater'
import type { AppEvent, Settings } from '../shared/types.js'
import { runAcp } from './acp/mode.js'
import { createApi, eventForPhone } from './api.js'
import { CredentialStore } from './chat/credentials.js'
import type { Fetch } from './chat/providers.js'
import { ChatService } from './chat/service.js'
import { ElectronBrowserDriver, ElectronScreenDriver } from './chat/browser.js'
import { ElectronDesktopDriver } from './chat/desktop.js'
import { TaskRunner } from './chat/tasks.js'
import { AuditLog } from './chat/audit.js'
import { parseCliArgs, statusReport, ACP_COMPAT_VERSION, CLI_HELP, type CliCommand } from './chat/cli.js'
import { ChatStore } from './chat/store.js'
import { PhoneServer } from './phone/server.js'
import { PushService } from './phone/push.js'
import { Updater, type Installer } from './updater.js'

const UPDATE_INTERVAL_MS = 4 * 60 * 60 * 1000
const rendererDir = path.join(app.getAppPath(), 'dist')

// Unlike Node's own fetch, this respects Windows' proxy settings and trusted certificates.
// Without it, nothing loads behind an office proxy or an antivirus that scans HTTPS.
const systemFetch: Fetch = (url, init) => net.fetch(url as string, init)

/** The strip behind the minimise, maximise and close buttons. Matches the interface's top bar. */
const titleBar = () =>
  nativeTheme.shouldUseDarkColors
    ? { color: '#0a0f1b', symbolColor: '#9daac6', height: 43 }
    : { color: '#e7ecf5', symbolColor: '#52607b', height: 43 }

let mainWindow: BrowserWindow | null = null

function start(): void {
  const dataDir = path.join(app.getPath('userData'), 'data')
  // 1.0.x kept API keys here, encrypted with nothing more than the PC and user name.
  fs.rmSync(path.join(app.getPath('userData'), 'vault.enc'), { force: true })
  const store = new ChatStore(dataDir)

  const emit = (event: AppEvent) => {
    if (event.type === 'settings') {
      registerQuickHotkey()
      registerSnipHotkey()
    }
    mainWindow?.webContents.send('hermes:event', event)
    for (const win of chatWindows.values()) {
      if (!win.isDestroyed()) win.webContents.send('hermes:event', event)
    }
    const phoneEvent = eventForPhone(event)
    if (phoneEvent) phone.broadcast(phoneEvent)
    keepAwake(chat.busy || phone.connected)
  }
  emitEvent = emit

  chat = new ChatService(
    store,
    new CredentialStore(dataDir, safeStorage),
    emit,
    systemFetch,
    new ElectronBrowserDriver(),
    new ElectronScreenDriver(),
    new ElectronDesktopDriver(),
    new AuditLog(dataDir),
    (message) => {
      try {
        if (Notification.isSupported()) new Notification({ title: 'Hermes spend alert', body: message }).show()
      } catch {
        // Notifications are a courtesy; never let one break a reply.
      }
    },
  )
  registerQuickHotkey()
  registerSnipHotkey()
  const push = new PushService(dataDir)
  // Scheduled tasks: each due one starts a chat by itself; replies ping the user as usual.
  const tasks = new TaskRunner({
    tasks: () => store.settings.tasks ?? [],
    save: (all) => store.saveSettings({ tasks: all }),
    send: (input) => chat.send(store.settings.autoRoute ? { ...input, model: chat.routedModel(input.model) } : input),
    busy: (id) => store.get(id)?.busy ?? false,
    onRun: (task, conversationId, error) => {
      const runs = store.settings.taskRuns ?? []
      store.saveSettings({
        taskRuns: [
          { taskId: task.id, prompt: task.prompt, at: Date.now(), conversationId, error },
          ...runs,
        ].slice(0, 50),
      })
    },
  })
  tasks.start()
  // Ping the user the moment a step waits for them, or a reply lands, while they're looking elsewhere.
  chat.onNeedsYou = (kind, conversation) => {
    const title = kind === 'approval' ? 'Hermes needs your approval' : 'Hermes finished a reply'
    const body = conversation.title || 'Hermes'
    if (!(mainWindow && mainWindow.isFocused() && !mainWindow.isMinimized())) {
      try {
        const notice = new Notification({ title, body })
        notice.on('click', () => {
          mainWindow?.show()
          mainWindow?.focus()
        })
        notice.show()
      } catch {
        // Notifications are a courtesy; never let one break a reply.
      }
    }
    // Phones with closed tabs get the same ping over Web Push.
    void phone.notifyAll({ title, body, tag: `${kind}-${conversation.id}`, url: '/mobile' })
  }
  const updater = new Updater(app.getVersion(), createInstaller(), (update) => emit({ type: 'update', update }), systemFetch)
  const phone = new PhoneServer({
    dataDir,
    version: app.getVersion(),
    push,
    rendererDir,
    call: (method, args) => api.fromPhone(method, args),
    onChange: (state) => emit({ type: 'phone', phone: state }),
  })
  const api = createApi({ store, chat, updater, phone: () => phone, onSettings, pickFolder, saveTextFile, openTextFile, savePdf, finishSnip, prepareSnip, openChatWindow })

  async function onSettings(settings: Settings, patch: Partial<Settings>): Promise<void> {
    if (patch.theme) nativeTheme.themeSource = settings.theme
    emit({ type: 'settings', settings })
    if (patch.phoneAccess === true) await phone.start()
    if (patch.phoneAccess === false) await phone.stop()
  }

  ipcMain.handle('hermes:call', async (event, method: string, args: unknown[]) => {
    // Only the app's own page may call in, never a frame inside it.
    if (event.sender !== mainWindow?.webContents || event.senderFrame?.parent) return { error: 'Not allowed.' }
    try {
      return { value: await api.fromDesktop(method, args) }
    } catch (error) {
      return { error: (error as Error).message }
    }
  })

  nativeTheme.themeSource = store.settings.theme
  // Covers both a new theme in Settings and Windows itself switching.
  if (process.platform !== 'darwin') nativeTheme.on('updated', () => mainWindow?.setTitleBarOverlay(titleBar()))
  void createWindow()
  void chat.refreshAllModels()
  if (store.settings.phoneAccess) void phone.start()

  const backgroundCheck = () => {
    if (store.settings.autoCheckUpdates) void updater.check({ background: true })
  }
  setTimeout(backgroundCheck, 3000)
  setInterval(backgroundCheck, UPDATE_INTERVAL_MS)

  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore()
    mainWindow?.focus()
  })
  app.on('activate', () => {
    if (!mainWindow) void createWindow()
  })
  app.on('before-quit', () => {
    quitting = true
    globalShortcut.unregisterAll()
    tray?.destroy()
    tray = null
    tasks.stop()
    chat.shutdown()
  })
}

/** Asks Windows for a folder the model is allowed to work in. */
async function pickFolder(): Promise<string | null> {
  const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
    title: 'Choose a folder for this chat',
    buttonLabel: 'Use this folder',
    properties: ['openDirectory'],
  })
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

async function saveTextFile(name: string, content: string): Promise<boolean> {
  const result = await dialog.showSaveDialog(mainWindow ?? undefined!, {
    title: 'Save chat as Markdown',
    defaultPath: name,
    filters: [{ name: 'Text files', extensions: ['md', 'txt', 'json', 'html'] }],
  })
  if (result.canceled || !result.filePath) return false
  await fs.promises.writeFile(result.filePath, content, 'utf8')
  return true
}

async function openTextFile(): Promise<string | null> {
  const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
    title: 'Choose a Hermes chat backup',
    filters: [{ name: 'Chat backup', extensions: ['json'] }],
    properties: ['openFile'],
  })
  const file = result.canceled ? undefined : result.filePaths[0]
  if (!file) return null
  return fs.promises.readFile(file, 'utf8')
}

async function savePdf(name: string, html: string): Promise<boolean> {
  const result = await dialog.showSaveDialog(mainWindow ?? undefined!, {
    title: 'Save chat as PDF',
    defaultPath: name.endsWith('.pdf') ? name : `${name}.pdf`,
    filters: [{ name: 'PDF document', extensions: ['pdf'] }],
  })
  if (result.canceled || !result.filePath) return false
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    const pdf = await win.webContents.printToPDF({ printBackground: true })
    await fs.promises.writeFile(result.filePath, pdf)
    return true
  } finally {
    win.destroy()
  }
}

let chat!: ChatService
let tray: Tray | null = null
let quitting = false

/** Shows the main window again, recreating it if it was destroyed. */
function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    void createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

let quickWindow: BrowserWindow | null = null
let registeredHotkey = ''

/** (Re)binds the quick-prompt hotkey from settings. */
function registerQuickHotkey(): void {
  const accelerator = chat.settings().quickHotkey?.trim() || 'CommandOrControl+Alt+H'
  if (accelerator === registeredHotkey) return
  if (registeredHotkey) globalShortcut.unregister(registeredHotkey)
  registeredHotkey = globalShortcut.register(accelerator, () => toggleQuickWindow()) ? accelerator : ''
  if (!registeredHotkey) console.warn(`[main] Quick-prompt hotkey "${accelerator}" is unavailable (already taken?).`)
}

function toggleQuickWindow(): void {
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.close()
    return
  }
  const window = new BrowserWindow({
    width: 640,
    height: 176,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  quickWindow = window
  window.on('closed', () => {
    if (quickWindow === window) quickWindow = null
  })
  window.on('blur', () => {
    if (!window.isDestroyed()) window.close()
  })
  const devServer = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL
  const ready = devServer
    ? window.loadURL(`${devServer}${devServer.includes('?') ? '&' : '?'}quick=1`)
    : window.loadFile(path.join(rendererDir, 'index.html'), { search: 'quick=1' })
  void ready
    .then(() => {
      if (!window.isDestroyed()) window.show()
    })
    .catch(() => {})
}

const chatWindows = new Map<string, BrowserWindow>()
let snipWindow: BrowserWindow | null = null
let registeredSnipHotkey = ''
/** Set by start(): lets module-level helpers emit app events (snip → open the new chat). */
let emitEvent: ((event: AppEvent) => void) | null = null

/** Opens a conversation in its own window (or focuses the one already open). */
function openChatWindow(conversationId: string): void {
  const existing = chatWindows.get(conversationId)
  if (existing && !existing.isDestroyed()) {
    existing.show()
    existing.focus()
    return
  }
  const window = new BrowserWindow({
    width: 980,
    height: 760,
    minWidth: 640,
    minHeight: 480,
    backgroundColor: titleBar().color,
    title: 'Hermes',
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBar(),
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  chatWindows.set(conversationId, window)
  window.on('closed', () => {
    if (chatWindows.get(conversationId) === window) chatWindows.delete(conversationId)
  })
  const openOutside = (url: string) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (url === window.webContents.getURL()) return
    event.preventDefault()
    openOutside(url)
  })
  const devServer = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL
  const ready = devServer
    ? window.loadURL(`${devServer}${devServer.includes('?') ? '&' : '?'}chat=${encodeURIComponent(conversationId)}`)
    : window.loadFile(path.join(rendererDir, 'index.html'), { search: `chat=${conversationId}` })
  void ready.catch(() => {})
}

/** (Re)binds the snip hotkey from settings. */
function registerSnipHotkey(): void {
  const accelerator = chat.settings().snipHotkey?.trim() || 'CommandOrControl+Shift+S'
  if (accelerator === registeredSnipHotkey) return
  if (registeredSnipHotkey) globalShortcut.unregister(registeredSnipHotkey)
  registeredSnipHotkey = globalShortcut.register(accelerator, () => toggleSnipWindow()) ? accelerator : ''
  if (!registeredSnipHotkey) console.warn(`[main] Snip hotkey "${accelerator}" is unavailable (already taken?).`)
}

/** Covers the primary screen with a transparent window; the renderer draws the selection. */
function toggleSnipWindow(): void {
  if (snipWindow && !snipWindow.isDestroyed()) {
    snipWindow.close()
    return
  }
  const display = screen.getPrimaryDisplay()
  const window = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  snipWindow = window
  window.on('closed', () => {
    if (snipWindow === window) snipWindow = null
  })
  const devServer = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL
  const ready = devServer
    ? window.loadURL(`${devServer}${devServer.includes('?') ? '&' : '?'}snip=1`)
    : window.loadFile(path.join(rendererDir, 'index.html'), { search: 'snip=1' })
  void ready
    .then(() => {
      if (!window.isDestroyed()) {
        window.show()
        window.focus()
      }
    })
    .catch(() => {})
}

/**
 * Crops the primary screen to the snip rectangle (CSS pixels), starts a chat
 * with the screenshot attached, and tells the main window to open it.
 * A null (or tiny) rectangle just closes the overlay.
 */
/** Crops the primary screen to `rect` (CSS pixels) and returns the image as a data URL. */
async function cropSnip(rect: { x: number; y: number; width: number; height: number }): Promise<string | null> {
  const display = screen.getPrimaryDisplay()
  const scale = display.scaleFactor || 1
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) },
  })
  const source = sources.find((entry) => entry.display_id === String(display.id)) ?? sources[0]
  if (!source) return null
  const shot = source.thumbnail
  const ratioX = shot.getSize().width / display.size.width
  const ratioY = shot.getSize().height / display.size.height
  let image = shot.crop({
    x: Math.max(0, Math.round(rect.x * ratioX)),
    y: Math.max(0, Math.round(rect.y * ratioY)),
    width: Math.max(1, Math.round(rect.width * ratioX)),
    height: Math.max(1, Math.round(rect.height * ratioY)),
  })
  const { width, height } = image.getSize()
  if (Math.max(width, height) > 1600) {
    image = image.resize(width >= height ? { width: 1600 } : { height: 1600 })
  }
  return image.toDataURL()
}

async function prepareSnip(rect: { x: number; y: number; width: number; height: number }): Promise<string | null> {
  if (!rect || rect.width < 8 || rect.height < 8) return null
  try {
    return await cropSnip(rect)
  } catch (error) {
    console.error('[main] Snip crop failed:', error)
    return null
  }
}

async function finishSnip(dataUrl: string | null): Promise<string | null> {
  const window = snipWindow
  snipWindow = null
  if (window && !window.isDestroyed()) window.close()
  if (!dataUrl) return null
  try {
    const id = chat.createChatWithAttachment(dataUrl, 'screenshot.png')
    showWindow()
    emitEvent?.({ type: 'openConversation', id })
    return id
  } catch (error) {
    console.error('[main] Snip failed:', error)
    return null
  }
}

/** The tray icon that keeps Hermes (and its daemon agents) alive in the background. */
function ensureTray(): void {
  if (tray) return
  // Packaged builds ship the icon as an extra resource; dev reads it from the repo.
  const candidates = [
    path.join(process.resourcesPath, 'icon.ico'),
    path.join(process.resourcesPath, 'icon.png'),
    path.join(__dirname, '..', '..', 'resources', 'icon.ico'),
    path.join(__dirname, '..', '..', 'resources', 'icon.png'),
  ]
  const image = nativeImage.createFromPath(candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0])
  tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image)
  tray.setToolTip('Hermes')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Hermes', click: () => showWindow() },
      { label: 'Snip screen', click: () => toggleSnipWindow() },
      { type: 'separator' },
      { label: 'Quit Hermes', click: () => { quitting = true; app.quit() } },
    ]),
  )
  tray.on('click', () => showWindow())
}

async function createWindow(): Promise<void> {  const window = new BrowserWindow({
    width: 1240,
    height: 840,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: titleBar().color,
    title: 'Hermes',
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBar(),
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  mainWindow = window
  if (chat.settings().backgroundMode) ensureTray()
  window.on('close', (event) => {
    // Background mode: closing the window hides to the tray instead of quitting,
    // so scheduled tasks, phone access and daemon agents keep running.
    if (!quitting && chat.settings().backgroundMode) {
      event.preventDefault()
      window.hide()
      ensureTray()
    }
  })
  window.on('closed', () => {
    mainWindow = null
  })

  const openOutside = (url: string) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (url === window.webContents.getURL()) return
    event.preventDefault()
    openOutside(url)
  })
  // Electron has no right-click menu of its own.
  window.webContents.on('context-menu', (_event, { editFlags, isEditable, selectionText, misspelledWord, dictionarySuggestions }) => {
    const suggestions = misspelledWord
      ? dictionarySuggestions.map((word) => ({ label: word, click: () => window.webContents.replaceMisspelling(word) }))
      : []
    if (isEditable) {
      Menu.buildFromTemplate([
        ...suggestions,
        ...(suggestions.length > 0 ? [{ type: 'separator' as const }] : []),
        { role: 'cut', enabled: editFlags.canCut },
        { role: 'copy', enabled: editFlags.canCopy },
        { role: 'paste', enabled: editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll' },
      ]).popup({ window })
    } else if (selectionText.trim()) {
      Menu.buildFromTemplate([{ role: 'copy' }]).popup({ window })
    }
  })
  window.webContents.on('preload-error', (_event, file, error) => {
    fail(`The app couldn’t connect to its own window (${path.basename(file)}).`, error)
  })

  const devServer = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL
  try {
    if (devServer) return await window.loadURL(devServer)
    const page = path.join(rendererDir, 'index.html')
    if (!fs.existsSync(page)) throw new Error(`Missing file: ${page}`)
    await window.loadFile(page)
  } catch (error) {
    fail('The interface couldn’t be loaded.', error)
  }
}

/** A blank window tells nobody anything, so failures get said out loud. */
function fail(message: string, error: unknown): void {
  console.error(`[main] ${message}`, error)
  dialog.showErrorBox('Hermes couldn’t start', `${message}\n\n${String(error)}\n\nReinstalling the app usually fixes this.`)
}

/** Null for the portable build and for dev runs. Neither can replace itself. */
function createInstaller(): Installer | null {
  if (!app.isPackaged || process.platform !== 'win32' || process.env.PORTABLE_EXECUTABLE_FILE) return null
  const { autoUpdater } = electronUpdater
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  // Differential updates fetch the changed blocks as many small range requests
  // against GitHub's signed CDN URLs; one dropped range sinks the whole download.
  // A single full-file GET is slower but works everywhere GitHub itself works.
  autoUpdater.disableDifferentialDownload = true
  // Without a listener, a failed check would surface as an uncaught exception.
  autoUpdater.on('error', (error) => console.error('[updater]', error.message))
  return {
    check: async () => {
      const result = await autoUpdater.checkForUpdates()
      return result?.isUpdateAvailable ? result.updateInfo.version : null
    },
    download: async (onProgress) => {
      const report = ({ percent }: { percent: number }) => onProgress(percent)
      autoUpdater.on('download-progress', report)
      try {
        await autoUpdater.downloadUpdate()
      } finally {
        autoUpdater.off('download-progress', report)
      }
    },
    install: () => autoUpdater.quitAndInstall(true, true),
  }
}

/** Stops the PC from sleeping mid-reply or while a phone is using it. */
let blocker: number | null = null
function keepAwake(needed: boolean): void {
  if (needed && blocker === null) {
    blocker = powerSaveBlocker.start('prevent-app-suspension')
  } else if (!needed && blocker !== null) {
    powerSaveBlocker.stop(blocker)
    blocker = null
  }
}

/** One headless prompt (`hermes run "…"`), answered in the terminal. Approvals are granted and printed. */
async function runCli(command: Extract<CliCommand, { kind: 'run' }>): Promise<void> {
  const dataDir = path.join(app.getPath('userData'), 'data')
  const store = new ChatStore(dataDir)
  const model = store.settings.model
  if (!model) {
    console.error('No model chosen yet — open Hermes once and connect a provider in Settings → Models.')
    app.exit(1)
    return
  }
  const cliChat = new ChatService(
    store,
    new CredentialStore(dataDir, safeStorage),
    () => {},
    systemFetch,
    new ElectronBrowserDriver(),
    new ElectronScreenDriver(),
    new ElectronDesktopDriver(),
    new AuditLog(dataDir),
  )
  try {
    const id = await cliChat.send(
      {
        text: command.prompt,
        model,
        mode: command.mode ?? store.settings.mode,
        workspace: command.folder ?? process.cwd(),
      },
      'desktop',
    )
    const deadline = Date.now() + 30 * 60_000
    while (Date.now() < deadline) {
      const conversation = store.get(id)
      if (!conversation) break
      // No one is at a keyboard to approve: grant each waiting step, loudly.
      const last = conversation.messages.at(-1)
      for (const step of last?.steps ?? []) {
        if (step.status === 'waiting') {
          console.error(`[approved] ${step.name}${step.path ? ` — ${step.path}` : ''}`)
          await cliChat.approveStep(id, step.id, true)
        }
      }
      if (!conversation.busy) break
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    const last = [...(store.get(id)?.messages ?? [])].reverse().find((entry) => entry.role === 'assistant')
    if (last?.error) {
      console.error(last.error)
      app.exit(1)
      return
    }
    if (last) console.log(last.content)
    app.exit(last ? 0 : 1)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    app.exit(1)
  } finally {
    cliChat.shutdown()
  }
}

const cli = parseCliArgs(process.argv.slice(1))
if (cli?.kind === 'version') {
  console.log(app.getVersion())
  app.exit(0)
} else if (cli?.kind === 'help') {
  console.log(CLI_HELP)
  app.exit(0)
} else if (cli?.kind === 'run') {
  void app.whenReady().then(() => runCli(cli))
} else if (cli?.kind === 'acp') {
  // Before the single-instance lock: a phone's bridge starts this while the
  // window is open, and both may run at once.
  if (cli.versionOnly) {
    console.log(ACP_COMPAT_VERSION)
    app.exit(0)
  } else {
    void app.whenReady().then(() => runAcp(systemFetch))
  }
} else if (cli?.kind === 'status') {
  // A bridge asks this before it will launch the agent, so it must answer
  // without a window and exit on its own.
  void app.whenReady().then(() => {
    console.log(statusReport(app.getVersion(), new ChatStore(path.join(app.getPath('userData'), 'data')).settings))
    app.exit(0)
  })
} else if (app.requestSingleInstanceLock()) {
  app.setAppUserModelId('com.hermes.alternative')
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  void app.whenReady().then(start)
} else {
  app.quit()
}
