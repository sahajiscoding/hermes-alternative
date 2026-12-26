/**
 * Regenerates the website screenshots (src/renderer/assets/app-*.png, usage.png)
 * from the real built renderer. Needs a headless Chromium:
 *
 *   npm i --no-save puppeteer-core @sparticuz/chromium
 *   npm run build:web && npm run build:electron
 *   node scripts/shoot.mjs
 *
 * The page gets a mock `window.hermes` bridge (the same methods the preload
 * exposes) backed by canned state, so the genuine UI renders with a daemon
 * chat open — no Electron, no API keys.
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import chromium, { inflate, setupLambdaEnvironment } from '@sparticuz/chromium'
import puppeteer from 'puppeteer-core'
import { CHAT_METHODS, DESKTOP_METHODS } from '../dist-electron/shared/types.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = process.env.SHOOT_DIST ? path.resolve(process.env.SHOOT_DIST) : path.join(root, 'dist')
const assetsDir = path.join(root, 'src/renderer/assets')

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
}

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname)
      const file = path.join(dist, urlPath === '/' ? 'index.html' : urlPath)
      if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404).end('not found')
        return
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' })
      fs.createReadStream(file).pipe(res)
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

const now = Date.now()
const DAY = 86_400_000
const dayKey = (at) => new Date(at).toISOString().slice(0, 10)

function cannedState(theme) {
  const variant = process.env.SHOOT_VARIANT ?? 'full'
  const providers = [
    {
      id: 'openai',
      name: 'OpenAI',
      needs: 'key',
      connected: true,
      keyHint: '…1234',
      models: [
        { id: 'gpt-4o', name: 'GPT-4o' },
        { id: 'gpt-4o-mini', name: 'GPT-4o mini' },
      ],
    },
    {
      id: 'anthropic',
      name: 'Anthropic',
      needs: 'key',
      connected: true,
      keyHint: '…9x8y',
      models: [{ id: 'claude-sonnet-4', name: 'Claude Sonnet 4' }],
    },
  ]
  const daemon = {
    goal: 'Keep the test suite green',
    rounds: 3,
    maxRounds: 20,
    active: true,
    spentUsd: 0.42,
  }
  const conversations = [
    {
      id: 'daemon-1',
      title: 'Keep the test suite green',
      pinned: true,
      daemon,
      tags: ['work'],
      createdAt: now - 3 * DAY,
      updatedAt: now - 180_000,
      busy: false,
    },
    {
      id: 'audit-1',
      title: 'Audit the billing module',
      pinned: false,
      tags: ['work'],
      createdAt: now - 2 * DAY,
      updatedAt: now - 1 * DAY,
      busy: false,
    },
    {
      id: 'trip-1',
      title: 'Lisbon trip ideas',
      pinned: false,
      tags: [],
      createdAt: now - 5 * DAY,
      updatedAt: now - 2 * DAY,
      busy: false,
    },
  ]
  const full = {
    ...conversations[0],
    mode: 'standard',
    workspace: '/home/demo/app',
    plan: false,
    messages: [
      {
        id: 'm1',
        role: 'user',
        content: 'Run the test suite and fix whatever is failing.',
        createdAt: now - 600_000,
      },
      {
        id: 'm2',
        role: 'assistant',
        content:
          'Two tests were failing in `src/billing.test.ts` — a stale fixture date and a timezone assumption. Both are fixed and the suite passes. I sent helpers to check the rest of the folder for the same stale dates; their reports are in below.',
        createdAt: now - 420_000,
        model: { provider: 'openai', id: 'gpt-4o' },
        usage: { inputTokens: 18420, outputTokens: 2310 },
        steps: [
          {
            id: 's1',
            name: 'run_command',
            input: { command: 'npm test' },
            at: 12,
            status: 'done',
            result: '2 failed, 41 passed — billing.test.ts',
          },
          {
            id: 's2',
            name: 'edit_file',
            input: { path: 'src/billing.test.ts', find: '2024-01-01', replace: '2025-01-01' },
            at: 80,
            status: 'done',
            path: 'src/billing.test.ts',
            before: 'const FIXTURE_DATE = "2024-01-01"\nconst user = { tz: "local" }',
            result: 'Changed src/billing.test.ts',
          },
          {
            id: 's3',
            name: 'orchestrate',
            input: { goal: 'Find other stale fixture dates in this folder' },
            at: 160,
            status: 'done',
            result:
              'Orchestration complete: 2 of 2 workers reported back. Synthesis:\n\nOnly one other stale date lives in src/reports.test.ts (2023-06-15) — likely intentional history, left untouched.',
          },
        ],
      },
      {
        id: 'm3',
        role: 'user',
        content:
          '[Daemon round 3 of 20] Goal: Keep the test suite green\n\nKeep working toward this goal on your own, using your tools.',
        createdAt: now - 300_000,
      },
      {
        id: 'm4',
        role: 'assistant',
        content:
          'Round three: the full suite is green (43 passed), lint is clean, and the build succeeds. I’ll do a final pass over the billing module’s edge cases next round.',
        createdAt: now - 180_000,
        model: { provider: 'openai', id: 'gpt-4o' },
        usage: { inputTokens: 9020, outputTokens: 1140 },
        steps: [],
      },
    ],
  }
  if (variant === 'bare') {
    return {
      state: {
        surface: 'desktop',
        conversations: [],
        providers: [],
        settings: {
          theme,
          instructions: '',
          model: null,
          mode: 'standard',
          autoCheckUpdates: true,
          phoneAccess: false,
          phoneApprovals: false,
          showThinking: true,
          workspace: null,
          autoApprove: false,
        },
        update: { phase: 'idle', currentVersion: '2.0.0', releaseUrl: '', canInstall: false, checkedAt: 0 },
        phone: { running: false, addresses: [], devices: [] },
      },
      conversation: full,
      usage: null,
    }
  }
  if (variant === 'noconv') {
    return {
      state: {
        surface: 'desktop',
        conversations: [],
        providers,
        settings: {
          theme,
          instructions: '',
          model: { provider: 'openai', id: 'gpt-4o' },
          mode: 'standard',
          autoCheckUpdates: true,
          phoneAccess: false,
          phoneApprovals: false,
          showThinking: true,
          workspace: null,
          autoApprove: false,
        },
        update: { phase: 'current', currentVersion: '2.0.0', releaseUrl: '', canInstall: true, checkedAt: now },
        phone: { running: false, addresses: [], devices: [] },
      },
      conversation: full,
      usage: null,
    }
  }
  const usageDay = (i) => ({
    day: dayKey(now - (29 - i) * DAY),
    replies: (i * 7) % 13,
    costUsd: ((i * 37) % 90) / 100,
  })
  return {
    state: {
      surface: 'desktop',
      conversations,
      providers,
      settings: {
        theme,
        instructions: '',
        model: { provider: 'openai', id: 'gpt-4o' },
        mode: 'standard',
        autoCheckUpdates: true,
        phoneAccess: false,
        phoneApprovals: false,
        showThinking: true,
        workspace: '/home/demo/app',
        autoApprove: false,
        autoRoute: true,
        backgroundMode: true,
        daemonBudgetUsd: 5,
        daemonGoals: ['Keep the test suite green', 'Review stale TODOs in src/'],
        fallbackModels: [{ provider: 'anthropic', id: 'claude-sonnet-4' }],
        modelPricing: {},
      },
      update: {
        phase: 'current',
        currentVersion: '2.0.0',
        releaseUrl: 'https://example.invalid/releases',
        canInstall: true,
        checkedAt: now,
      },
      phone: { running: false, addresses: [], devices: [] },
    },
    conversation: full,
    usage: {
      totalCostUsd: 12.47,
      unpricedReplies: 3,
      totalInputTokens: 1_284_000,
      totalOutputTokens: 312_000,
      replies: 214,
      byModel: [
        { modelId: 'gpt-4o', provider: 'openai', replies: 96, inputTokens: 640_000, outputTokens: 180_000, costUsd: 7.83 },
        { modelId: 'claude-sonnet-4', provider: 'anthropic', replies: 74, inputTokens: 420_000, outputTokens: 90_000, costUsd: 4.11 },
        { modelId: 'gpt-4o-mini', provider: 'openai', replies: 44, inputTokens: 224_000, outputTokens: 42_000, costUsd: 0.53 },
      ],
      byDay: Array.from({ length: 30 }, (_, i) => usageDay(i)),
      topConversations: [
        { id: 'daemon-1', title: 'Keep the test suite green', costUsd: 3.21, replies: 38 },
        { id: 'audit-1', title: 'Audit the billing module', costUsd: 1.84, replies: 21 },
      ],
    },
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function clickByMouse(page, text) {
  const box = await page.evaluate((needle) => {
    const els = [...document.querySelectorAll('button, a, [role="button"], [role="tab"]')]
    const el = els.find((entry) => entry.textContent?.includes(needle))
    if (!el) return null
    el.scrollIntoView({ block: 'center' })
    const rect = el.getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  }, text)
  if (!box) throw new Error(`No clickable element matching: ${text}`)
  await page.mouse.click(box.x, box.y)
}

async function clickByText(page, text, exact = false) {
  const found = await page.evaluate(
    (needle, exactText) => {
      const els = [...document.querySelectorAll('button, a, [role="button"], [role="tab"]')]
      const el = els.find((entry) =>
        exactText ? entry.textContent?.trim() === needle : entry.textContent?.includes(needle),
      )
      if (!el) return false
      el.click()
      return true
    },
    text,
    exact,
  )
  if (!found) throw new Error(`No clickable element matching: ${text}`)
  return found
}

async function openShotPage(browser, base, theme) {
  const page = await browser.newPage()
  page.on('pageerror', (error) =>
    console.log(`[pageerror:${theme}]`, String(error).slice(0, 300), '\nSTACK:', (error.stack ?? '').split('\n').slice(0, 6).join(' | ')),
  )
  await page.setViewport({ width: 1400, height: 880, deviceScaleFactor: 2 })
  await page.evaluateOnNewDocument(
    (methods, canned) => {
      const values = {
        pickFolder: null,
        captureScreen: null,
        folderDiff: '',
        exportAllChats: '{}',
        importChats: 0,
        saveTextFile: true,
        saveChatPdf: true,
        saveFiles: [],
        listWorkspaceFiles: [],
        listWorkspaceSkills: [],
        searchConversations: [],
        testMcpServer: [],
        readWorkspaceFile: '',
        exportProfile: '{}',
        importProfile: 0,
        getAuditLog: '',
        daemonWorktreeDiff: '',
        refreshModels: canned.state.providers[0],
        send: 'daemon-1',
      }
      const bridge = {}
      for (const name of methods) {
        bridge[name] = async () => values[name]
      }
      bridge.getState = async () => canned.state
      bridge.getConversation = async () => canned.conversation
      bridge.getUsageStats = async () => canned.usage
      bridge.subscribe = () => () => {}
      window.hermes = bridge
    },
    [...CHAT_METHODS, ...DESKTOP_METHODS],
    cannedState(theme),
  )
  page.on('console', (msg) => console.log(`[console:${theme}]`, msg.type(), msg.text().slice(0, 160)))
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  try {
    await page.waitForFunction(() => document.querySelector('#root')?.childElementCount > 0, {
      timeout: 15_000,
      polling: 250,
    })
  } catch {
    const dump = await page.evaluate(() => ({
      html: document.documentElement.outerHTML.slice(0, 900),
      hermes: typeof window.hermes,
      keys: window.hermes ? Object.keys(window.hermes).length : 0,
    }))
    console.log('DEBUG DUMP', JSON.stringify(dump, null, 2))
    throw new Error('app did not mount')
  }
  await sleep(1500)
  await clickByText(page, 'Keep the test suite green')
  await sleep(1200)
  return page
}

const { server, port } = await serve()
const base = `http://127.0.0.1:${port}`
let browser
try {
  chromium.setGraphicsMode = false
  // The bundled AL2023 library tarball carries libnss3/libnspr4, which this
  // sandbox lacks; inflate it by hand (it normally only happens on Lambda).
  const sparticuzBin = path.join(root, 'node_modules', '@sparticuz', 'chromium', 'bin')
  await inflate(path.join(sparticuzBin, 'al2023.tar.br'))
  setupLambdaEnvironment(path.join(os.tmpdir(), 'al2023', 'lib'))
  browser = await puppeteer.launch({
    args: [...chromium.args, '--no-sandbox'],
    executablePath: await chromium.executablePath(),
    headless: true,
  })

  const dark = await openShotPage(browser, base, 'dark')
  await dark.screenshot({ path: path.join(assetsDir, 'app-dark.png') })
  console.log('shot: app-dark.png')

  await clickByText(dark, 'Settings', true).catch(async () => clickByText(dark, 'Settings'))
  await sleep(900)
  await clickByMouse(dark, 'Usage')
  await sleep(900)
  await dark.screenshot({ path: path.join(assetsDir, 'usage.png') })
  console.log('shot: usage.png')
  await dark.close()

  const light = await openShotPage(browser, base, 'light')
  await light.screenshot({ path: path.join(assetsDir, 'app-light.png') })
  console.log('shot: app-light.png')
  await light.close()
} finally {
  await browser?.close()
  server.close()
}
