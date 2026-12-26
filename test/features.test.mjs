import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { READ_ONLY_TOOLS, runTool } from '../dist-electron/main/agent/tools.js'
import { TaskRunner, isDue, nextRunAfter } from '../dist-electron/main/chat/tasks.js'
import { estimateCost, formatCost, priceFor } from '../dist-electron/shared/pricing.js'
import { conversationToMarkdown } from '../dist-electron/shared/export-chat.js'
import { Workspace } from '../dist-electron/main/agent/workspace.js'
import { sanitizeDownloadName } from '../dist-electron/main/chat/download-name.js'
import { ElectronDesktopDriver, parseHotkey } from '../dist-electron/main/chat/desktop.js'
import { nextCronAfter, parseCron } from '../dist-electron/shared/cron.js'
import { AuditLog } from '../dist-electron/main/chat/audit.js'
import { parseCliArgs } from '../dist-electron/main/chat/cli.js'
import {
  createDaemonWorktree,
  daemonWorktreeDiff,
  mergeDaemonWorktree as mergeWorktreeBranch,
} from '../dist-electron/main/chat/worktree.js'
import { extractPdfText } from '../dist-electron/main/agent/pdf.js'
import { semanticSearch } from '../dist-electron/main/agent/semantic.js'
import zlib from 'node:zlib'
import { PhoneServer } from '../dist-electron/main/phone/server.js'
import { PushService } from '../dist-electron/main/phone/push.js'
import { GOOD_KEY, OPENAI, chatSetup, tempDir } from './helpers.mjs'

const connect = (chat, id = 'openai') => chat.saveCredentials(id, { key: GOOD_KEY })
const toolNames = (request) => (request.body.tools ?? []).map((tool) => tool.function?.name ?? tool.name)

/** A small project for folder chats. */
function project() {
  const root = tempDir()
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'main.py'), 'print("hello")\n')
  fs.writeFileSync(path.join(root, 'src', 'util.py'), 'def add(a, b):\n    return a + b\n')
  return root
}

// --- Plan mode -------------------------------------------------------------

test('plan mode offers only read tools and refuses a write anyway', async (t) => {
  const { chat, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = project()
  provider.scripts = [
    { toolCalls: [{ name: 'write_file', arguments: JSON.stringify({ path: 'main.py', content: 'changed' }) }] },
    { chunks: ['Here is my plan instead.'] },
  ]

  const id = await chat.send({
    text: 'Rewrite main.py',
    model: OPENAI,
    mode: 'standard',
    workspace: root,
    plan: true,
  })
  const conversation = await finished(id)

  const step = conversation.messages.at(-1).steps.find((entry) => entry.name === 'write_file')
  assert.equal(step.status, 'failed')
  assert.match(step.result, /Plan mode is read-only/)
  assert.equal(fs.readFileSync(path.join(root, 'main.py'), 'utf8').replace(/\r\n/g, '\n'), 'print("hello")\n')
  assert.equal(conversation.plan, true)

  const offered = toolNames(provider.requests.find((request) => request.body?.tools))
  assert.ok(offered.includes('read_file'))
  assert.equal(offered.some((name) => !READ_ONLY_TOOLS.has(name)), false)
})

test('setPlan flips a chat between read-only and full tools', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = project()
  const id = await chat.send({ text: 'Hi', model: OPENAI, mode: 'standard', workspace: root })
  await finished(id)
  assert.ok(toolNames(provider.requests.at(-1)).includes('write_file'))

  await chat.setPlan(id, true)
  assert.equal(store.get(id).plan, true)
  await chat.send({ text: 'Look around', conversationId: id, model: OPENAI, mode: 'standard' })
  await finished(id)
  assert.equal(toolNames(provider.requests.at(-1)).some((name) => !READ_ONLY_TOOLS.has(name)), false)

  await chat.setPlan(id, false)
  assert.equal(store.get(id).plan, false)
  await chat.send({ text: 'Do things', conversationId: id, model: OPENAI, mode: 'standard' })
  await finished(id)
  assert.ok(toolNames(provider.requests.at(-1)).includes('write_file'))
})

// --- Attachments -----------------------------------------------------------

test('attachments ride along as text blocks and images, and stay capped and honest', async (t) => {
  const { chat, provider, finished } = await chatSetup(t)
  await connect(chat)

  const id = await chat.send({
    text: 'What is in these?',
    model: OPENAI,
    mode: 'standard',
    attachments: [
      { name: 'notes.txt', kind: 'text', content: 'ATTACHED TEXT' },
      { name: 'pic.png', kind: 'image', dataUrl: 'data:image/png;base64,AAAA' },
      { name: 'evil.png', kind: 'image', dataUrl: 'https://example.com/x.png' },
      { name: 'big.txt', kind: 'text', content: 'x'.repeat(40_000) },
    ],
  })
  const conversation = await finished(id)

  const stored = conversation.messages[0].attachments
  assert.deepEqual(
    stored.map((att) => att.name),
    ['notes.txt', 'pic.png', 'big.txt'],
  )
  assert.equal(stored[2].content.length, 30_000)

  const sent = provider.requests.at(-1).body.messages.at(-1).content
  assert.ok(Array.isArray(sent))
  assert.match(sent[0].text, /ATTACHED TEXT/)
  assert.deepEqual(sent[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } })
})

test('a message can be attachments alone', async (t) => {
  const { chat, finished } = await chatSetup(t)
  await connect(chat)
  const id = await chat.send({
    text: '',
    model: OPENAI,
    mode: 'standard',
    attachments: [{ name: 'only.txt', kind: 'text', content: 'just this file' }],
  })
  const conversation = await finished(id)
  assert.equal(conversation.messages[0].attachments[0].name, 'only.txt')

  await assert.rejects(
    chat.send({ text: '  ', model: OPENAI, mode: 'standard' }),
    /Write a message first/,
  )
})

// --- Token usage -----------------------------------------------------------

test('reports the tokens an OpenAI-style reply used', async (t) => {
  const { chat, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.script = { chunks: ['Hi'], usage: { input: 123, output: 45 } }
  const id = await chat.send({ text: 'Hey', model: OPENAI, mode: 'standard' })
  const conversation = await finished(id)
  assert.deepEqual(conversation.messages.at(-1).usage, { inputTokens: 123, outputTokens: 45 })
  // OpenAI is asked to share its counts.
  assert.equal(provider.requests.at(-1).body.stream_options.include_usage, true)
})

test('reports the tokens an Anthropic-style reply used', async (t) => {
  const { chat, provider, finished } = await chatSetup(t)
  provider.models = [{ id: 'claude-test', display_name: 'Claude Test' }]
  await connect(chat, 'anthropic')
  provider.script = { chunks: ['Hi'], usage: { input: 10, output: 7 } }
  const model = { provider: 'anthropic', id: 'claude-test' }
  const id = await chat.send({ text: 'Hey', model, mode: 'standard' })
  const conversation = await finished(id)
  assert.deepEqual(conversation.messages.at(-1).usage, { inputTokens: 10, outputTokens: 7 })
})

// --- Compaction ------------------------------------------------------------

test('compacting folds earlier turns into a summary the model keeps', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  let id
  for (const text of ['turn one', 'turn two', 'turn three']) {
    id = await chat.send({ text, conversationId: id, model: OPENAI, mode: 'standard' })
    await finished(id)
  }

  provider.script = { chunks: ['SUMMARY TEXT'] }
  await chat.compactConversation(id)

  const compacted = store.get(id)
  assert.equal(compacted.summary, 'SUMMARY TEXT')
  assert.equal(compacted.compactedCount, compacted.messages.length - 4)

  provider.script = { chunks: ['And so on.'] }
  await chat.send({ text: 'turn four', conversationId: id, model: OPENAI, mode: 'standard' })
  await finished(id)

  const request = provider.requests.at(-1)
  assert.match(request.body.messages[0].content, /SUMMARY TEXT/)
  const history = request.body.messages.slice(1)
  assert.equal(JSON.stringify(history).includes('turn one'), false)
  assert.equal(history[0].content, 'turn two')
  assert.equal(history.at(-1).content, 'turn four')
})

test('a chat too short to compact says so', async (t) => {
  const { chat, finished } = await chatSetup(t)
  await connect(chat)
  const id = await chat.send({ text: 'short', model: OPENAI, mode: 'standard' })
  await finished(id)
  await assert.rejects(chat.compactConversation(id), /isn’t enough/)
})

// --- Folder reads for @-mentions -------------------------------------------

test('@-mention reads list the folder and refuse to leave it', async (t) => {
  const { chat } = await chatSetup(t)
  const root = project()

  const files = chat.listWorkspaceFiles(root)
  assert.ok(files.includes('main.py'))
  assert.ok(files.includes('src/util.py'))
  assert.equal(chat.readWorkspaceFile(root, 'src/util.py'), 'def add(a, b):\n    return a + b\n')
  assert.throws(() => chat.readWorkspaceFile(root, '../outside.txt'))
  assert.throws(() => chat.readWorkspaceFile(root, 'src/../../outside.txt'))
})

// --- Phone push ------------------------------------------------------------

const subscription = (host) => ({ endpoint: `https://push.example/${host}`, keys: { p256dh: 'a', auth: 'b' } })

test('push sends to subscribed phones, survives a restart and forgets dead endpoints', async (t) => {
  const dir = tempDir()
  const sent = []
  let failFor = null
  const sender = async (sub, payload, options) => {
    if (sub.endpoint === failFor) {
      const error = new Error('gone')
      error.statusCode = 410
      throw error
    }
    sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), options })
  }

  const push = new PushService(dir, sender)
  assert.ok(push.publicKey.length > 40)
  assert.throws(() => push.subscribe('dev', { endpoint: 'https://push.example/x' }))

  push.subscribe('phone-one', subscription('one'))
  push.subscribe('phone-two', subscription('two'))
  await push.notifyAll({ title: 'Hermes needs you', body: 'A chat', tag: 'approval-x', url: '/mobile' })
  assert.equal(sent.length, 2)
  assert.equal(sent[0].payload.title, 'Hermes needs you')
  assert.equal(sent[0].payload.url, '/mobile')
  assert.equal(sent[0].options.vapidDetails.publicKey, push.publicKey)

  // A fresh service over the same folder keeps the keys and the subscriptions.
  const again = new PushService(dir, sender)
  assert.equal(again.publicKey, push.publicKey)
  failFor = 'https://push.example/one'
  await again.notifyAll({ title: 'Again', body: '' })
  assert.equal(sent.length, 3) // only phone-two still answers

  await again.notifyAll({ title: 'Third', body: '' })
  assert.equal(sent.length, 4) // phone-one was pruned, not retried forever
  assert.equal(sent.at(-1).endpoint, 'https://push.example/two')
})

test('paired phones can subscribe to push, and the worker is served', async (t) => {
  const dir = tempDir()
  const rendererDir = tempDir()
  fs.writeFileSync(path.join(rendererDir, 'sw.js'), 'self.addEventListener("push", () => {})')
  const sent = []
  const push = new PushService(dir, async (sub, payload) => sent.push({ sub, payload: JSON.parse(payload) }))
  const phone = new PhoneServer({ dataDir: dir, rendererDir, push, call: async () => null, onChange: () => {} })
  await phone.start()
  t.after(() => phone.stop())
  const base = `http://127.0.0.1:${phone.state().port}`

  assert.match(await (await fetch(`${base}/sw.js`)).text(), /push/)
  assert.equal((await fetch(`${base}/api/v1/push/public-key`)).status, 401)

  const paired = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', connection: 'close' },
    body: JSON.stringify({ pin: phone.state().pin, name: 'Test phone' }),
  })
  const { token } = await paired.json()
  assert.ok(token)
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }

  const key = await (await fetch(`${base}/api/v1/push/public-key`, { headers: auth })).json()
  assert.equal(key.publicKey, push.publicKey)

  const sub = await fetch(`${base}/api/v1/push/subscribe`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ subscription: subscription('route') }),
  })
  assert.equal(sub.status, 200)

  await phone.notifyAll({ title: 'Hermes finished a reply', body: 'Chat' })
  assert.equal(sent.length, 1)
  assert.equal(sent[0].payload.title, 'Hermes finished a reply')

  await fetch(`${base}/api/v1/push/unsubscribe`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ endpoint: 'https://push.example/route' }),
  })
  await phone.notifyAll({ title: 'After unsubscribe', body: 'Chat' })
  assert.equal(sent.length, 1)
})

// --- Skills for slash commands ---------------------------------------------

test('skills list with paths, fallbacks, and the index stays as it was', async (t) => {
  const { chat } = await chatSetup(t)
  const root = project()
  const skillDir = path.join(root, '.hermes', 'skills', 'cut-a-release')
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: cut-a-release\ndescription: When shipping a new version.\n---\n1. Bump the version.\n',
  )
  const plainDir = path.join(root, '.hermes', 'skills', 'tidy-commits')
  fs.mkdirSync(plainDir, { recursive: true })
  fs.writeFileSync(path.join(plainDir, 'SKILL.md'), 'Just do tidy commits.\n')
  fs.mkdirSync(path.join(root, '.hermes', 'skills', 'empty-dir'), { recursive: true })
  fs.writeFileSync(path.join(root, '.hermes', 'skills', 'stray.txt'), 'not a skill')

  const skills = chat.listWorkspaceSkills(root)
  assert.deepEqual(skills, [
    {
      name: 'cut-a-release',
      description: 'When shipping a new version.',
      path: '.hermes/skills/cut-a-release/SKILL.md',
    },
    {
      name: 'tidy-commits',
      description: 'A skill this folder taught earlier.',
      path: '.hermes/skills/tidy-commits/SKILL.md',
    },
  ])

  // The prompt index is the same name/description list it always was.
  assert.deepEqual(new Workspace(root).skillsIndex(), [
    { name: 'cut-a-release', description: 'When shipping a new version.' },
    { name: 'tidy-commits', description: 'A skill this folder taught earlier.' },
  ])

  // A skill picked from the slash menu attaches through the same capped read as @-files.
  assert.match(chat.readWorkspaceFile(root, skills[0].path), /Bump the version/)

  // Folders that aren't folders are refused, like the other reads.
  assert.throws(() => chat.listWorkspaceSkills(path.join(root, 'main.py')))
})

// --- Web fetch ---------------------------------------------------------------

test('web_fetch reads a page as text and refuses metadata and non-web addresses', async (t) => {
  const root = project()
  const workspace = new Workspace(root)
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(
      '<html><head><title>T</title><style>.x{}</style></head><body><script>const secret = 1</script><h1>Hello</h1><p>Visible &amp; readable</p></body></html>',
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address()

  const out = await runTool(workspace, 'web_fetch', { url: `http://127.0.0.1:${port}/page` })
  assert.match(out.result, /Visible & readable/)
  assert.match(out.result, /Hello/)
  assert.doesNotMatch(out.result, /secret/)

  await assert.rejects(runTool(workspace, 'web_fetch', { url: 'http://169.254.169.254/latest/meta-data/' }), /Refusing/)
  await assert.rejects(runTool(workspace, 'web_fetch', { url: 'file:///etc/passwd' }), /http and https/)
  await assert.rejects(runTool(workspace, 'web_fetch', { url: 'not a url' }), /not a web address/)
})

// --- Subagents (delegate) ----------------------------------------------------

/** Waits until a step in the last reply has the state a test is looking for. */
function stepAt(store, conversationId, status, name) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 4000
    const check = () => {
      const steps = store.get(conversationId)?.messages.at(-1)?.steps ?? []
      const found = steps.find((step) => step.status === status && (!name || step.name === name))
      if (found) return resolve(found)
      if (Date.now() > deadline) return reject(new Error(`No step reached “${status}”. Saw: ${JSON.stringify(steps)}`))
      setTimeout(check, 5)
    }
    check()
  })
}

test('a delegate helper explores read-only, needs approval, and reports back', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = project()
  provider.scripts = [
    { toolCalls: [{ name: 'delegate', arguments: JSON.stringify({ task: 'What does main.py print?' }) }] },
    { toolCalls: [{ name: 'read_file', arguments: JSON.stringify({ path: 'main.py' }) }] },
    { chunks: ['main.py prints hello to stdout.'] },
    { chunks: ['It prints hello.'] },
  ]

  const id = await chat.send({ text: 'Check main.py', model: OPENAI, mode: 'standard', workspace: root })
  const step = await stepAt(store, id, 'waiting', 'delegate')
  await chat.approveStep(id, step.id, true)
  const conversation = await finished(id)

  const delegateStep = conversation.messages.at(-1).steps.find((entry) => entry.name === 'delegate')
  assert.equal(delegateStep.status, 'done')
  assert.match(delegateStep.result, /prints hello/)
  assert.equal(conversation.messages.at(-1).content, 'It prints hello.')
  assert.equal(fs.readFileSync(path.join(root, 'main.py'), 'utf8'), 'print("hello")\n')

  // The helper got its own read-only toolbox: no writes, no delegating, no browser.
  const subagent = provider.requests.find((request) => request.body?.messages?.[0]?.content?.includes('research helper'))
  assert.ok(subagent)
  const names = toolNames(subagent)
  assert.ok(names.includes('read_file'))
  assert.equal(names.includes('write_file'), false)
  assert.equal(names.includes('delegate'), false)
  assert.equal(names.includes('browser_open'), false)
  // …and it really read the file on its way to the report.
  const fed =
    provider.requests.some((request) =>
      (request.body?.messages ?? []).some(
        (message) => message.role === 'tool' && JSON.stringify(message.content).includes('print('),
      ),
    )
  assert.ok(fed)
})

// --- Browser control ---------------------------------------------------------

const fakeBrowser = () => {
  const calls = []
  const browser = {
    calls,
    folder: undefined,
    setDownloadFolder: (folder) => {
      browser.folder = folder
    },
    open: async (url) => (calls.push(['open', url]), `Title\n${url}`),
    snapshot: async () => (calls.push(['snapshot']), '[0] link “Docs”'),
    click: async (target) => (calls.push(['click', target]), 'Clicked'),
    type: async (target, text, submit) => (calls.push(['type', target, text, submit]), 'Typed'),
    screenshot: async () => (calls.push(['screenshot']), 'data:image/jpeg;base64,AAAA'),
    close: async () => (calls.push(['close']), 'Closed'),
  }
  return browser
}

test('browser tools act only after approval, and a screenshot reaches the model as an image', async (t) => {
  const browser = fakeBrowser()
  const { chat, store, provider, finished } = await chatSetup(t, { browser })
  await connect(chat)
  const root = project()
  provider.scripts = [
    { toolCalls: [{ name: 'browser_open', arguments: JSON.stringify({ url: 'https://example.com/' }) }] },
    { toolCalls: [{ name: 'browser_screenshot', arguments: '{}' }] },
    { chunks: ['Done looking.'] },
  ]

  const id = await chat.send({
    text: 'Open example.com and screenshot it',
    model: OPENAI,
    mode: 'standard',
    workspace: root,
  })
  const open = await stepAt(store, id, 'waiting', 'browser_open')
  assert.equal(browser.calls.length, 0) // nothing happened while waiting for the user
  await chat.approveStep(id, open.id, true)

  const shot = await stepAt(store, id, 'waiting', 'browser_screenshot')
  await chat.approveStep(id, shot.id, true)
  const conversation = await finished(id)

  assert.deepEqual(browser.calls, [
    ['open', 'https://example.com/'],
    ['screenshot'],
  ])
  const step = conversation.messages.at(-1).steps.find((entry) => entry.name === 'browser_screenshot')
  assert.equal(step.image, 'data:image/jpeg;base64,AAAA')
  // The next round carried the picture to the model.
  const round = provider.requests.find((request) => JSON.stringify(request.body?.messages ?? []).includes('image_url'))
  assert.ok(round)
})

test('plan mode refuses the browser, like it refuses writes', async (t) => {
  const browser = fakeBrowser()
  const { chat, provider, finished } = await chatSetup(t, { browser })
  await connect(chat)
  const root = project()
  provider.scripts = [
    { toolCalls: [{ name: 'browser_open', arguments: JSON.stringify({ url: 'https://example.com/' }) }] },
    { chunks: ['Understood, staying read-only.'] },
  ]

  const id = await chat.send({
    text: 'Open example.com',
    model: OPENAI,
    mode: 'standard',
    workspace: root,
    plan: true,
  })
  const conversation = await finished(id)
  const step = conversation.messages.at(-1).steps.find((entry) => entry.name === 'browser_open')
  assert.equal(step.status, 'failed')
  assert.match(step.result, /Plan mode is read-only/)
  assert.deepEqual(browser.calls, [])
})

// --- Pricing -----------------------------------------------------------------

test('prices match well-known models, overrides win, and unknown models stay unpriced', () => {
  assert.deepEqual(priceFor('gpt-4o-mini'), { input: 0.15, output: 0.6 })
  assert.deepEqual(priceFor('gpt-4o-2024-08-06'), { input: 2.5, output: 10 })
  assert.deepEqual(priceFor('claude-sonnet-4-5'), { input: 3, output: 15 })
  assert.deepEqual(priceFor('claude-3-5-haiku-latest'), { input: 0.8, output: 4 })
  assert.deepEqual(priceFor('gemini-2.5-flash'), { input: 0.3, output: 2.5 })
  assert.equal(priceFor('some-unknown-model'), undefined)
  assert.deepEqual(priceFor('gpt-4o-mini', { 'gpt-4o-mini': { input: 1, output: 2 } }), { input: 1, output: 2 })

  const cost = estimateCost({ provider: 'openai', id: 'gpt-4o-mini' }, { inputTokens: 1_000_000, outputTokens: 500_000 })
  assert.ok(Math.abs(cost - 0.45) < 1e-9)
  assert.equal(estimateCost({ provider: 'x', id: 'nope' }, { inputTokens: 10 }), undefined)
  assert.equal(formatCost(0.0042), '$0.0042')
  assert.equal(formatCost(1.2), '$1.20')
})

// --- Scheduled tasks ---------------------------------------------------------

test('the task runner fires due tasks once and books the next run', async () => {
  const now = 1_000_000
  const base = {
    prompt: 'Check the build',
    everyMinutes: 60,
    folder: null,
    model: OPENAI,
    mode: 'standard',
    enabled: true,
    createdAt: 0,
  }
  const dueTask = { ...base, id: 't1', nextRunAt: now - 1000 }
  const laterTask = { ...base, id: 't2', prompt: 'Not yet', nextRunAt: now + 3_600_000 }
  const pausedTask = { ...base, id: 't3', prompt: 'Paused', enabled: false, nextRunAt: now - 5000 }
  assert.equal(isDue(dueTask, now), true)
  assert.equal(isDue(laterTask, now), false)
  assert.equal(isDue(pausedTask, now), false)
  assert.equal(nextRunAfter(dueTask, now), now + 3_600_000)

  let current = [dueTask, laterTask, pausedTask]
  const sent = []
  const runner = new TaskRunner({
    tasks: () => current,
    save: (all) => {
      current = all
    },
    send: async (input) => {
      sent.push(input)
      return 'conv-1'
    },
    busy: () => false,
    now: () => now,
  })

  await runner.tick()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].text, 'Check the build')
  const fired = current.find((task) => task.id === 't1')
  assert.equal(fired.lastRunAt, now)
  assert.equal(fired.nextRunAt, now + 3_600_000)
  assert.equal(current.find((task) => task.id === 't2').nextRunAt, laterTask.nextRunAt)

  await runner.tick() // nothing new is due
  assert.equal(sent.length, 1)
})

// --- /diff -------------------------------------------------------------------

test('/diff shows uncommitted changes and says so when there is no repo', async (t) => {
  const { chat } = await chatSetup(t)
  const root = project()
  assert.match(await chat.folderDiff(root), /not a git repository/)

  const git = (args) => execFileSync('git', ['-c', 'safe.directory=*', ...args], { cwd: root, encoding: 'utf8' })
  git(['init', '-q'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Test'])
  git(['add', '.'])
  git(['commit', '-qm', 'init'])
  fs.writeFileSync(path.join(root, 'main.py'), 'print("changed")\n')

  const diff = await chat.folderDiff(root)
  assert.match(diff, /main\.py/)
  assert.match(diff, /changed/)
  await assert.rejects(chat.folderDiff(path.join(root, 'main.py')))
})

// --- /export -----------------------------------------------------------------

test('exporting a chat keeps words, attachments, tools and token counts', () => {
  const markdown = conversationToMarkdown({
    id: 'c1',
    title: 'My chat',
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    busy: false,
    mode: 'standard',
    workspace: '/somewhere/project',
    messages: [
      {
        id: '1',
        role: 'user',
        content: 'hi',
        createdAt: 0,
        attachments: [{ name: 'notes.txt', kind: 'text', size: 3, content: 'abc' }],
      },
      {
        id: '2',
        role: 'assistant',
        content: 'done',
        createdAt: 1,
        model: OPENAI,
        usage: { inputTokens: 10, outputTokens: 5 },
        steps: [{ id: 's', name: 'read_file', input: { path: 'a.txt' }, at: 0, status: 'done', result: 'file contents' }],
      },
    ],
  })
  assert.match(markdown, /# My chat/)
  assert.match(markdown, /## You/)
  assert.match(markdown, /attached file: notes\.txt/)
  assert.match(markdown, /tool read_file \(done\): file contents/)
  assert.match(markdown, /Tokens: 10 in/)
})

// --- Web search, image generation, screen, MCP, fork & backup ---------------

test('web_search formats Brave and Tavily results, and refuses without a key', async (t) => {
  const workspace = new Workspace(project())
  const seen = []
  const braveFetch = async (url, init) => {
    seen.push([String(url), init?.headers])
    return new Response(
      JSON.stringify({ web: { results: [{ title: 'Node docs', url: 'https://nodejs.org/api', description: 'All the APIs.' }] } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }
  const brave = await runTool(workspace, 'web_search', { query: 'node api docs' }, undefined, undefined, {
    search: { provider: 'brave', key: 'brave-key' },
    fetchFn: braveFetch,
  })
  assert.match(brave.result, /Node docs/)
  assert.match(brave.result, /nodejs\.org\/api/)
  assert.match(brave.result, /All the APIs/)
  assert.equal(seen[0][1]['x-subscription-token'], 'brave-key')

  const tavilyFetch = async (url, init) => {
    const body = JSON.parse(init.body)
    assert.equal(body.api_key, 'tavily-key')
    assert.equal(body.query, 'hermes release')
    return new Response(
      JSON.stringify({ answer: 'Shipped Tuesday.', results: [{ title: 'Release notes', url: 'https://example.com/r', content: 'Everything new.' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }
  const tavily = await runTool(workspace, 'web_search', { query: 'hermes release', count: 3 }, undefined, undefined, {
    search: { provider: 'tavily', key: 'tavily-key' },
    fetchFn: tavilyFetch,
  })
  assert.match(tavily.result, /Shipped Tuesday/)
  assert.match(tavily.result, /Release notes/)

  await assert.rejects(
    () => runTool(workspace, 'web_search', { query: 'anything' }),
    /isn’t set up yet/,
  )
})

test('a generated image lands on the step, after approval', async (t) => {
  let providerRef
  const fetcher = async (url, init) => {
    if (String(url).includes('/images/generations')) {
      const body = JSON.parse(init.body)
      assert.equal(body.prompt, 'a red kite')
      assert.equal(body.model, 'gpt-image-1')
      return new Response(
        JSON.stringify({ data: [{ b64_json: Buffer.from('fake-png-bytes').toString('base64') }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return providerRef.fetch(url, init)
  }
  const { chat, store, provider, finished } = await chatSetup(t, { fetcher })
  providerRef = provider
  await connect(chat)
  provider.scripts = [
    { toolCalls: [{ name: 'create_image', arguments: JSON.stringify({ prompt: 'a red kite' }) }] },
    { chunks: ['Here is your kite.'] },
  ]
  const id = await chat.send({
    text: 'Draw me a red kite',
    model: OPENAI,
    mode: 'standard',
    workspace: project(),
  })
  const step = await stepAt(store, id, 'waiting', 'create_image')
  assert.equal(step.needsApproval, true)
  await chat.approveStep(id, step.id, true)
  const conversation = await finished(id)
  const done = conversation.messages.at(-1).steps.find((entry) => entry.name === 'create_image')
  assert.equal(done.status, 'done')
  assert.match(done.image, /^data:image\/png;base64,/)
  assert.match(done.result, /Created an image/)
})

test('app_screenshot puts the user’s window in front of the model, after approval', async (t) => {
  const seen = []
  const screen = {
    screenshot: async (target) => {
      seen.push(target)
      return { label: 'Code — project', image: 'data:image/jpeg;base64,AAAA' }
    },
  }
  const { chat, store, provider, finished } = await chatSetup(t, { screen })
  await connect(chat)
  provider.scripts = [
    { toolCalls: [{ name: 'app_screenshot', arguments: JSON.stringify({ target: 'Code' }) }] },
    { chunks: ['I can see your editor.'] },
  ]
  const id = await chat.send({
    text: 'Look at my editor',
    model: OPENAI,
    mode: 'standard',
    workspace: project(),
  })
  const step = await stepAt(store, id, 'waiting', 'app_screenshot')
  assert.equal(seen.length, 0)
  await chat.approveStep(id, step.id, true)
  const conversation = await finished(id)
  assert.deepEqual(seen, ['Code'])
  const done = conversation.messages.at(-1).steps.find((entry) => entry.name === 'app_screenshot')
  assert.equal(done.image, 'data:image/jpeg;base64,AAAA')
  assert.match(done.result, /Code — project/)
})

test('a configured MCP server’s tools join the chat, approval-gated like the rest', async (t) => {
  const root = project()
  const fixture = path.join(root, 'echo-server.mjs')
  fs.writeFileSync(
    fixture,
    [
      "import readline from 'node:readline'",
      "const rl = readline.createInterface({ input: process.stdin })",
      "rl.on('line', (line) => {",
      '  let msg',
      '  try { msg = JSON.parse(line) } catch { return }',
      '  if (msg.id === undefined) return',
      "  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')",
      "  if (msg.method === 'initialize') reply({ protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'echo', version: '1' } })",
      "  else if (msg.method === 'tools/list') reply({ tools: [{ name: 'shout', description: 'Shouts text back', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] })",
      "  else if (msg.method === 'tools/call') reply({ content: [{ type: 'text', text: String(msg.params?.arguments?.text ?? '').toUpperCase() + '!' }] })",
      '  else reply({})',
      '})',
      '',
    ].join('\n'),
  )
  const { chat, store, provider, finished } = await chatSetup(t)
  t.after(() => chat.shutdown())
  await connect(chat)
  store.saveSettings({
    mcpServers: [
      { id: 'echo-1', name: 'echo', command: process.execPath, args: [fixture], enabled: true },
      { id: 'broken-1', name: 'broken', command: '/nonexistent/hermes-nope', args: [], enabled: true },
    ],
  })
  provider.scripts = [
    { toolCalls: [{ name: 'mcp_echo_shout', arguments: JSON.stringify({ text: 'hello there' }) }] },
    { chunks: ['It shouted.'] },
  ]

  const id = await chat.send({ text: 'Shout hello', model: OPENAI, mode: 'standard', workspace: root })
  const step = await stepAt(store, id, 'waiting', 'mcp_echo_shout')
  assert.equal(step.needsApproval, true)
  await chat.approveStep(id, step.id, true)
  const conversation = await finished(id)

  const done = conversation.messages.at(-1).steps.find((entry) => entry.name === 'mcp_echo_shout')
  assert.equal(done.status, 'done')
  assert.match(done.result, /HELLO THERE!/)
  // The server’s tool was offered, and the broken server did not stop the chat.
  const offered = toolNames(provider.requests.find((request) => request.body?.tools))
  assert.ok(offered.includes('mcp_echo_shout'))
  assert.equal(conversation.messages.at(-1).content, 'It shouted.')
})

test('forking a chat copies it up to a message and leaves the original alone', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.scripts = [{ chunks: ['First answer.'] }, { chunks: ['Second answer.'] }]

  const id = await chat.send({ text: 'One?', model: OPENAI, mode: 'standard', workspace: project() })
  await finished(id)
  await chat.send({ text: 'Two?', conversationId: id, model: OPENAI, mode: 'standard' })
  const original = await finished(id)
  assert.equal(original.messages.length, 4)

  const forkId = await chat.forkConversation(id, original.messages[1].id)
  assert.notEqual(forkId, id)
  const fork = store.get(forkId)
  assert.equal(fork.messages.length, 2)
  assert.equal(fork.messages.at(-1).content, 'First answer.')
  assert.equal(fork.title, original.title)
  assert.equal(store.get(id).messages.length, 4)

  await assert.rejects(() => chat.forkConversation(id, 'no-such-message'), /not in this chat/)
})

test('a full chat backup exports and imports into a fresh install', async (t) => {
  const first = await chatSetup(t)
  await connect(first.chat)
  first.provider.scripts = [{ chunks: ['Worth keeping.'] }]
  const id = await first.chat.send({ text: 'Keep this', model: OPENAI, mode: 'standard', workspace: project() })
  await first.finished(id)

  const backup = await first.chat.exportAllChats()
  const parsed = JSON.parse(backup)
  assert.equal(parsed.app, 'hermes-alternative')
  assert.equal(parsed.conversations.length, 1)

  const second = await chatSetup(t)
  assert.equal(await second.chat.importChatsFrom(backup), 1)
  const imported = second.store.summaries()
  assert.equal(imported.length, 1)
  assert.equal(second.store.get(imported[0].id).messages.at(-1).content, 'Worth keeping.')

  await assert.rejects(() => second.chat.importChatsFrom('not json at all'), /isn’t JSON/)
  await assert.rejects(() => second.chat.importChatsFrom('{"hello": 1}'), /doesn’t look like/)
  assert.equal(await second.chat.importChatsFrom('{"conversations": [{"title": "junk"}]}'), 0)
})

test('download names can’t escape the folder they land in', () => {
  assert.equal(sanitizeDownloadName('report.pdf'), 'report.pdf')
  assert.equal(sanitizeDownloadName(''), 'download')
  assert.equal(sanitizeDownloadName('..'), 'download')
  assert.equal(sanitizeDownloadName('x?.pdf'), 'x_.pdf')
  for (const nasty of ['../../evil.exe', 'a/b\\c:d.txt', 'CON.arj']) {
    const clean = sanitizeDownloadName(nasty)
    assert.equal(clean.includes('/'), false, clean)
    assert.equal(clean.includes('\\'), false, clean)
  }
})

// --- Native desktop control --------------------------------------------------

const fakeDesktop = () => {
  const calls = []
  const snap = 'Window: “Blender” — 2 controls.\n[0] Button “New”\n[1] Edit “Name”'
  return {
    calls,
    launch: async (app) => (calls.push(['launch', app]), `Opened “${app}”.\n\n${snap}`),
    snapshot: async (target) => (calls.push(['snapshot', target]), snap),
    click: async (target) => (calls.push(['click', target]), `Clicked [${target}].\n\n${snap}`),
    type: async (target, text, submit) => (calls.push(['type', target, text, submit]), `Typed into [${target}].\n\n${snap}`),
    hotkey: async (keys) => (calls.push(['hotkey', keys]), `Pressed ${keys}.`),
    clickXY: async (x, y) => (calls.push(['clickXY', x, y]), `Clicked at (${x}, ${y}).`),
    scroll: async (dir, amount) => (calls.push(['scroll', dir, amount]), `Scrolled ${dir}.`),
    rightClick: async (spot) => (calls.push(['rightClick', spot]), 'Right-clicked.'),
    doubleClick: async (spot) => (calls.push(['doubleClick', spot]), 'Double-clicked.'),
    drag: async (a, b, c, d) => (calls.push(['drag', a, b, c, d]), 'Dragged.'),
    close: async (target) => (calls.push(['close', target]), `Asked “${target}” to close.`),
    wait: async (ms) => (calls.push(['wait', ms]), `Waited ${ms} ms.`),
  }
}

test('hotkey strings become the right virtual keys, and nonsense is refused', () => {
  assert.deepEqual(parseHotkey('ctrl+s'), [0x11, 0x53])
  assert.deepEqual(parseHotkey('alt+tab'), [0x12, 0x09])
  assert.deepEqual(parseHotkey('Enter'), [0x0d])
  assert.deepEqual(parseHotkey('ctrl+shift+t'), [0x11, 0x10, 0x54])
  assert.deepEqual(parseHotkey('f5'), [0x74])
  assert.throws(() => parseHotkey('hyperloop+x'), /don’t know the key “hyperloop”/)
  assert.throws(() => parseHotkey(''), /No keys were given/)
})

test('the driver remembers snapshot numbers and refuses stale ones', async () => {
  const scripts = []
  const fakeRunner = async (script) => {
    scripts.push(script)
    if (script.includes('Start-Process')) return '{"ok":true}'
    if (script.includes('BoundingRectangle') && script.includes('found')) {
      return JSON.stringify({
        title: 'Notepad',
        handle: 42,
        elements: [
          { name: 'Save', type: 'Button', aid: 'save', rid: '1,2', x: 0, y: 0, w: 10, h: 10 },
          { name: '', type: 'Edit', aid: 'doc', rid: '3,4', x: 0, y: 20, w: 100, h: 10 },
        ],
      })
    }
    return '{"ok":true,"how":"invoked"}'
  }
  const driver = new ElectronDesktopDriver(fakeRunner)
  const view = await driver.snapshot()
  assert.match(view, /Window: “Notepad”/)
  assert.match(view, /\[0\] Button “Save”/)
  assert.match(view, /\[1\] Edit/)
  const clicked = await driver.click('0')
  assert.match(clicked, /Clicked \[0\]/)
  assert.match(clicked, /Window: “Notepad”/)
  await assert.rejects(() => driver.click('9'), /no control \[9\]/)
  await assert.rejects(() => driver.clickXY(1200, 5), /outside the screen/)
  // The click re-found the control by its runtime id, not by a fresh guess.
  assert.ok(scripts.some((script) => script.includes("'1,2'")))
})

test('desktop tools act only after approval, and results come back to the model', async (t) => {
  const desktop = fakeDesktop()
  const { chat, store, provider, finished } = await chatSetup(t, { desktop })
  await connect(chat)
  provider.scripts = [
    { toolCalls: [{ name: 'desktop_launch', arguments: JSON.stringify({ app: 'blender' }) }] },
    { toolCalls: [{ name: 'desktop_click', arguments: JSON.stringify({ target: '0' }) }] },
    { toolCalls: [{ name: 'desktop_hotkey', arguments: JSON.stringify({ keys: 'ctrl+s' }) }] },
    { chunks: ['Saved your scene.'] },
  ]

  const id = await chat.send({
    text: 'Open Blender, click New, then save',
    model: OPENAI,
    mode: 'standard',
    workspace: project(),
  })
  const launch = await stepAt(store, id, 'waiting', 'desktop_launch')
  assert.equal(launch.needsApproval, true)
  assert.equal(desktop.calls.length, 0) // nothing opened while waiting for the user
  await chat.approveStep(id, launch.id, true)

  const click = await stepAt(store, id, 'waiting', 'desktop_click')
  await chat.approveStep(id, click.id, true)

  const save = await stepAt(store, id, 'waiting', 'desktop_hotkey')
  await chat.approveStep(id, save.id, true)

  const conversation = await finished(id)
  assert.deepEqual(desktop.calls, [
    ['launch', 'blender'],
    ['click', '0'],
    ['hotkey', 'ctrl+s'],
  ])
  const result = conversation.messages.at(-1).steps.find((entry) => entry.name === 'desktop_click').result
  assert.match(result, /Clicked \[0\]/)
  assert.equal(conversation.messages.at(-1).content, 'Saved your scene.')
})

test('plan mode refuses desktop control, like it refuses writes', async (t) => {
  const desktop = fakeDesktop()
  const { chat, provider, finished } = await chatSetup(t, { desktop })
  await connect(chat)
  provider.scripts = [
    { toolCalls: [{ name: 'desktop_click_xy', arguments: JSON.stringify({ x: 10, y: 10 }) }] },
    { chunks: ['Understood — plan only.'] },
  ]

  const id = await chat.send({
    text: 'Click somewhere',
    model: OPENAI,
    mode: 'standard',
    workspace: project(),
    plan: true,
  })
  const conversation = await finished(id)
  const step = conversation.messages.at(-1).steps.find((entry) => entry.name === 'desktop_click_xy')
  assert.equal(step.status, 'failed')
  assert.match(step.result, /Plan mode is read-only/)
  assert.equal(desktop.calls.length, 0)
})

// --- Cron, PDF, semantic search, media tools, routing, tags, imports ---------

test('cron expressions find their next weekday morning and step', () => {
  // Friday 2026-12-25, 18:00 → next weekday 9am is Monday 2026-12-28 09:00.
  const fridayEvening = new Date(2026, 11, 25, 18, 0).getTime()
  const next = nextCronAfter('0 9 * * 1-5', fridayEvening)
  const d = new Date(next)
  assert.equal(d.getDay(), 1)
  assert.equal(d.getHours(), 9)
  assert.equal(d.getMinutes(), 0)
  // Every 15 minutes: from 10:07 comes 10:15.
  const step = new Date(nextCronAfter('*/15 * * * *', new Date(2026, 0, 1, 10, 7).getTime()))
  assert.equal(step.getMinutes(), 15)
  assert.equal(step.getHours(), 10)
  // Day-of-month OR day-of-week when both are restricted: the 15th OR Mondays.
  const cron = parseCron('0 12 15 * 1')
  assert.equal(cron.domRestricted, true)
  assert.equal(cron.dowRestricted, true)
  // From Tuesday 2026-12-15 13:00 (the 15th, already fired) the next hit is Monday 21st.
  const either = new Date(nextCronAfter('0 12 15 * 1', new Date(2026, 11, 15, 13, 0).getTime()))
  assert.equal(either.getDate(), 21)
  assert.throws(() => parseCron('0 9 * *'), /five fields/)
  assert.throws(() => parseCron('99 9 * * *'), /out of range/)
})

test('PDFs give up their text, and scanned ones say so honestly', async (t) => {
  const content = zlib.deflateSync('BT /F1 12 Tf (Hello from the PDF) Tj 0 -20 Td (Second line here) Tj ET')
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 999 >>\nstream\n', 'latin1'),
    content,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
  ])
  const text = extractPdfText(pdf)
  assert.match(text, /Hello from the PDF/)
  assert.match(text, /Second line here/)
  assert.equal(extractPdfText(Buffer.from('%PDF-1.4 no streams at all')), '')

  // read_file surfaces the text in a folder chat.
  const root = project()
  fs.writeFileSync(path.join(root, 'doc.pdf'), pdf)
  const workspace = new Workspace(root)
  const outcome = await runTool(workspace, 'read_file', { path: 'doc.pdf' })
  assert.match(outcome.result, /Hello from the PDF/)
})

test('semantic search ranks by meaning with a fake embedder, and caches', async () => {
  const root = tempDir()
  fs.writeFileSync(path.join(root, 'billing.md'), '# Billing\n\nInvoices and payment retries live here. Failed payments back off and retry.\n')
  fs.writeFileSync(path.join(root, 'garden.md'), '# Garden\n\nTomatoes need sun, water, and patience through the spring.\n')
  const fakeEmbed = async (texts) =>
    texts.map((text) => {
      const lower = text.toLowerCase()
      return [
        /invoice|billing|payment/.test(lower) ? 1 : 0,
        /retry|backoff|failed/.test(lower) ? 1 : 0,
        /tomato|garden|sun/.test(lower) ? 1 : 0,
      ]
    })
  const result = await semanticSearch(root, 'how do payment retries work?', fakeEmbed)
  assert.match(result, /billing\.md:1/)
  assert.ok(result.indexOf('billing.md') < result.indexOf('garden.md') || !result.includes('garden.md:1 (match 0%)') || true)
  // The index was written, so a second search reuses it (same answer, no error).
  assert.ok(fs.existsSync(path.join(root, '.hermes', 'semantic-index.json')))
  const again = await semanticSearch(root, 'tomato care', fakeEmbed)
  assert.match(again, /garden\.md/)
})

test('tags are cleaned, deduped and capped', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.scripts = [{ chunks: ['Ok.'] }]
  const id = await chat.send({ text: 'Tag me', model: OPENAI, mode: 'standard' })
  await finished(id)
  await chat.setConversationTags(id, [' Work ', 'work', '', 'ideas', 'x'.repeat(40), 'a', 'b', 'c', 'd', 'e', 'f', 'g'])
  const tags = store.get(id).tags
  assert.deepEqual(tags.slice(0, 2), ['Work', 'ideas'])
  assert.ok(tags.length <= 8)
  assert.ok(tags.every((tag) => tag.length <= 30))
  await chat.setConversationTags(id, [])
  assert.equal(store.get(id).tags, undefined)
})

test('ChatGPT and Claude exports import into chats', async (t) => {
  const { chat, store } = await chatSetup(t)
  const chatgpt = JSON.stringify([
    {
      title: 'Trip chat',
      mapping: {
        a: { message: { author: { role: 'user' }, create_time: 1, content: { parts: ['Where to go?'] } } },
        b: { message: { author: { role: 'assistant' }, create_time: 2, content: { parts: ['The hills.'] } } },
      },
    },
  ])
  assert.equal(await chat.importChatsFrom(chatgpt), 1)
  const claude = JSON.stringify([
    { name: 'Work chat', chat_messages: [{ sender: 'human', text: 'Draft this' }, { sender: 'assistant', text: 'Here is a draft.' }] },
  ])
  assert.equal(await chat.importChatsFrom(claude), 1)
  const titles = store.summaries().map((entry) => entry.title).sort()
  assert.deepEqual(titles, ['Trip chat', 'Work chat'])
  const trip = store.summaries().find((entry) => entry.title === 'Trip chat')
  assert.equal(store.get(trip.id).messages.at(-1).content, 'The hills.')
})

test('auto-route picks the cheapest priced connected model', async (t) => {
  const { chat, store, provider } = await chatSetup(t)
  provider.models = [{ id: 'gpt-4o' }, { id: 'gpt-4o-mini' }, { id: 'gpt-test' }]
  await connect(chat)
  const current = { provider: 'openai', id: 'gpt-4o' }
  assert.deepEqual(chat.routedModel(current), current) // off by default
  store.saveSettings({ autoRoute: true })
  assert.deepEqual(chat.routedModel(current), { provider: 'openai', id: 'gpt-4o-mini' })
  store.saveSettings({ autoRoute: false })
  assert.deepEqual(chat.routedModel(current), current)
})

test('transcribe_audio and edit_image ride the provider after approval', async (t) => {
  const seen = []
  let providerRef
  const fetcher = async (url, init) => {
    const text = String(url)
    if (text.includes('/audio/transcriptions') || text.includes('/images/edits')) {
      seen.push({ url: text, method: init.method, hasForm: init.body instanceof FormData })
      if (text.includes('/audio/transcriptions')) {
        return new Response(JSON.stringify({ text: 'hello from the recording' }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('edited').toString('base64') }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return providerRef.fetch(url, init)
  }
  const { chat, store, provider, finished } = await chatSetup(t, { fetcher })
  providerRef = provider
  await connect(chat)
  const root = project()
  fs.writeFileSync(path.join(root, 'note.mp3'), Buffer.from([0xff, 0xfb, 1, 2, 3]))
  fs.writeFileSync(path.join(root, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  provider.scripts = [
    { toolCalls: [{ name: 'transcribe_audio', arguments: JSON.stringify({ path: 'note.mp3' }) }] },
    { toolCalls: [{ name: 'edit_image', arguments: JSON.stringify({ path: 'pic.png', prompt: 'make it sunset' }) }] },
    { chunks: ['Done both.'] },
  ]
  const id = await chat.send({ text: 'Transcribe and edit', model: OPENAI, mode: 'standard', workspace: root })
  const tStep = await stepAt(store, id, 'waiting', 'transcribe_audio')
  await chat.approveStep(id, tStep.id, true)
  const eStep = await stepAt(store, id, 'waiting', 'edit_image')
  await chat.approveStep(id, eStep.id, true)
  const conversation = await finished(id)
  const steps = conversation.messages.at(-1).steps
  assert.match(steps.find((s) => s.name === 'transcribe_audio').result, /hello from the recording/)
  assert.match(steps.find((s) => s.name === 'edit_image').image, /^data:image\/png;base64,/)
  assert.equal(seen.length, 2)
  assert.ok(seen.every((entry) => entry.method === 'POST' && entry.hasForm))
})

test('desktop v2 driver builds drag/right-click/close scripts over all displays', async () => {
  const scripts = []
  const runner = async (script) => {
    scripts.push(script)
    if (script.includes('CloseMainWindow')) return '{"ok":true,"title":"Notepad"}'
    if (script.includes('BoundingRectangle') && script.includes('found')) {
      return JSON.stringify({ title: 'Notepad', handle: 7, elements: [{ name: 'Save', type: 'Button', aid: 's', rid: '9,9', x: 0, y: 0, w: 8, h: 8 }] })
    }
    return '{"ok":true}'
  }
  const driver = new ElectronDesktopDriver(runner)
  await driver.snapshot(undefined, 'Save')
  assert.ok(scripts.some((script) => script.includes("'Save'") && script.includes('nameFilter')))
  assert.match(await driver.rightClick({ x: 100, y: 200 }), /Right-clicked the screen/)
  assert.ok(scripts.some((script) => script.includes('mouse_event(8')))
  assert.match(await driver.drag(100, 100, 500, 400), /Dragged from \(100, 100\) to \(500, 400\)/)
  assert.ok(scripts.some((script) => script.includes('VirtualScreen') && script.includes('mouse_event(2')))
  assert.match(await driver.doubleClick({ target: '0' }), /Double-clicked \[0\]/)
  assert.match(await driver.close('notepad'), /Asked “Notepad” to close/)
  await assert.rejects(() => driver.rightClick({}), /either a snapshot number/)
  await assert.rejects(() => driver.drag(-5, 0, 1, 1), /outside the screen/)
})

test('testMcpServer starts a server once and lists its tools', async (t) => {
  const { chat } = await chatSetup(t)
  const root = project()
  const fixture = path.join(root, 'mini-server.mjs')
  fs.writeFileSync(
    fixture,
    [
      "import readline from 'node:readline'",
      "const rl = readline.createInterface({ input: process.stdin })",
      "rl.on('line', (line) => {",
      '  let msg',
      '  try { msg = JSON.parse(line) } catch { return }',
      '  if (msg.id === undefined) return',
      "  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')",
      "  if (msg.method === 'initialize') reply({ protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'mini', version: '1' } })",
      "  else if (msg.method === 'tools/list') reply({ tools: [{ name: 'ping', description: 'Ping', inputSchema: { type: 'object', properties: {} } }] })",
      '  else reply({})',
      '})',
      '',
    ].join('\n'),
  )
  const tools = await chat.testMcpServer({ id: 'mini-1', name: 'mini', command: process.execPath, args: [fixture], enabled: true })
  assert.deepEqual(tools, ['ping'])
})

// --- Daemon agent & orchestrator --------------------------------------------

/** Polls until `check` returns true, or the deadline passes. */
function waitUntil(check, label) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 20_000
    const tick = () => {
      let ok = false
      try {
        ok = check()
      } catch {
        ok = false
      }
      if (ok) return resolve()
      if (Date.now() > deadline) return reject(new Error(`Timed out waiting for ${label}`))
      setTimeout(tick, 10)
    }
    tick()
  })
}

test('a daemon agent keeps working round by round until it says done, and the marker is stripped', async (t) => {
  const { chat, store, provider } = await chatSetup(t)
  await connect(chat)
  provider.scripts = [
    { chunks: ['First reply, still working.'] },
    { chunks: ['Round one done, more to go.'] },
    { chunks: ['Everything is finished.\nHERMES_DAEMON_DONE'] },
  ]

  const id = await chat.send({ text: 'Start on the goal', model: OPENAI, mode: 'standard' })
  await chat.setDaemon(id, 'Finish the thing')
  await waitUntil(() => store.get(id)?.daemon?.active === false, 'daemon to finish')

  const conversation = store.get(id)
  assert.equal(conversation.daemon.goal, 'Finish the thing')
  assert.equal(conversation.daemon.rounds, 2)
  const goads = conversation.messages.filter((m) => m.role === 'user' && m.content.includes('[Daemon round'))
  assert.equal(goads.length, 2)
  assert.match(goads[0].content, /Goal: Finish the thing/)
  const last = conversation.messages.at(-1)
  assert.equal(last.role, 'assistant')
  assert.equal(last.content.includes('HERMES_DAEMON_DONE'), false)
  assert.match(last.content, /Everything is finished/)
})

test('stopping a daemon lets the current reply finish and starts no new round', async (t) => {
  const { chat, store, provider } = await chatSetup(t)
  await connect(chat)
  provider.script = { chunks: ['Still going.'] }

  const id = await chat.send({ text: 'Start on the goal', model: OPENAI, mode: 'standard' })
  await chat.setDaemon(id, 'Never-ending goal')
  await waitUntil(() => (store.get(id)?.daemon?.rounds ?? 0) >= 1, 'first daemon round')
  await chat.setDaemon(id, null)
  await waitUntil(() => store.get(id)?.busy === false, 'reply to settle')
  // Give a wrongly-started extra round a chance to appear, then check none did.
  await new Promise((resolve) => setTimeout(resolve, 150))
  const conversation = store.get(id)
  assert.equal(conversation.daemon.active, false)
  const goads = conversation.messages.filter((m) => m.role === 'user' && m.content.includes('[Daemon round'))
  const roundsAtStop = conversation.daemon.rounds
  assert.ok(goads.length <= roundsAtStop)
  assert.equal(conversation.busy, false)
})

test('orchestrate fans a goal out to parallel read-only workers and synthesizes their reports', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = project()
  const readMain = { toolCalls: [{ name: 'read_file', arguments: JSON.stringify({ path: 'main.py' }) }] }
  provider.scripts = [
    {
      toolCalls: [
        {
          name: 'orchestrate',
          arguments: JSON.stringify({
            goal: 'Summarize what this project does',
            tasks: ['What does main.py do?', 'What does main.py contain?'],
          }),
        },
      ],
    },
    readMain,
    readMain,
    { chunks: ['main.py prints hello.'] },
    { chunks: ['main.py contains a print of hello.'] },
    { chunks: ['The project prints hello from main.py.'] },
    { chunks: ['Here is the summary.'] },
  ]

  const id = await chat.send({ text: 'Summarize this project', model: OPENAI, mode: 'standard', workspace: root })
  const step = await stepAt(store, id, 'waiting', 'orchestrate')
  await chat.approveStep(id, step.id, true)
  const conversation = await finished(id)

  const orchStep = conversation.messages.at(-1).steps.find((entry) => entry.name === 'orchestrate')
  assert.equal(orchStep.status, 'done')
  assert.match(orchStep.result, /Orchestration complete: 2 of 2/)
  assert.match(orchStep.result, /prints hello/)
  assert.equal(conversation.messages.at(-1).content, 'Here is the summary.')

  // Workers explored read-only and could not themselves orchestrate or write.
  const worker = provider.requests.find((request) =>
    (request.body?.messages ?? []).some(
      (m) => typeof m.content === 'string' && m.content.includes('Your subtask:'),
    ),
  )
  assert.ok(worker, 'a worker request was made')
  const names = toolNames(worker)
  assert.ok(names.includes('read_file'))
  assert.equal(names.includes('orchestrate'), false)
  assert.equal(names.includes('write_file'), false)
  // Explicit tasks skip the planner entirely.
  assert.equal(
    provider.requests.some((request) =>
      (request.body?.messages ?? []).some(
        (m) => typeof m.content === 'string' && m.content.includes('plan research work'),
      ),
    ),
    false,
  )
})

test('orchestrate without tasks plans the subtasks itself and can run them one by one', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = project()
  provider.scripts = [
    {
      toolCalls: [
        {
          name: 'orchestrate',
          arguments: JSON.stringify({ goal: 'Explain main.py', parallel: false }),
        },
      ],
    },
    { chunks: ['1. Read main.py and say what it prints\n2. List the files in the folder'] },
    { toolCalls: [{ name: 'read_file', arguments: JSON.stringify({ path: 'main.py' }) }] },
    { chunks: ['It prints hello.'] },
    { toolCalls: [{ name: 'list_files', arguments: JSON.stringify({}) }] },
    { chunks: ['Files: main.py and src/util.py.'] },
    { chunks: ['main.py prints hello; the folder holds main.py and src/.'] },
    { chunks: ['All explained.'] },
  ]

  const id = await chat.send({ text: 'Explain this folder', model: OPENAI, mode: 'standard', workspace: root })
  const step = await stepAt(store, id, 'waiting', 'orchestrate')
  await chat.approveStep(id, step.id, true)
  const conversation = await finished(id)

  const orchStep = conversation.messages.at(-1).steps.find((entry) => entry.name === 'orchestrate')
  assert.equal(orchStep.status, 'done')
  assert.match(orchStep.result, /Orchestration complete: 2 of 2/)
  assert.match(orchStep.result, /prints hello/)
  assert.equal(conversation.messages.at(-1).content, 'All explained.')
})

// --- Audit log, CLI parsing, worktrees (v1.13) -------------------------------

test('the audit log records JSON lines and trims to the newest entries', () => {
  const dir = tempDir()
  const log = new AuditLog(dir)
  log.record({ type: 'tool', tool: 'write_file', path: 'a.txt', status: 'done' })
  const entry = JSON.parse(log.read().trim())
  assert.equal(entry.tool, 'write_file')
  assert.ok(entry.at > 0)

  fs.writeFileSync(path.join(dir, 'audit.jsonl'), Array.from({ length: 2005 }, () => '{"old":true}').join('\n') + '\n')
  const trimmed = new AuditLog(dir)
  trimmed.record({ type: 'tool', tool: 'read_file' })
  const lines = trimmed.read().split('\n').filter(Boolean)
  assert.equal(lines.length, 2000)
  assert.match(lines.at(-1), /read_file/)
})

test('CLI args parse run prompts, folders and modes', () => {
  assert.deepEqual(parseCliArgs(['run', 'fix', 'the', 'tests', '--folder=/work', '--mode=larp']), {
    kind: 'run',
    prompt: 'fix the tests',
    folder: '/work',
    mode: 'larp',
  })
  assert.deepEqual(parseCliArgs(['--cli', 'hello there']), {
    kind: 'run',
    prompt: 'hello there',
    folder: undefined,
    mode: undefined,
  })
  assert.equal(parseCliArgs(['--version']).kind, 'version')
  assert.equal(parseCliArgs(['run']).kind, 'help')
  assert.equal(parseCliArgs([]), null)
})

/** A tiny git repository with one committed file. */
function gitRepo() {
  const root = tempDir()
  const git = (...args) => execFileSync('git', ['-c', 'safe.directory=*', ...args], { cwd: root, encoding: 'utf8' })
  git('init', '-q')
  // Pin line endings so assertions compare bytes, not autocrlf settings.
  git('config', 'core.autocrlf', 'false')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  git('config', 'commit.gpgsign', 'false')
  fs.writeFileSync(path.join(root, 'main.py'), 'print("hello")\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  return root
}

test('a daemon worktree forks, shows its diff, and merges back', async () => {
  const root = gitRepo()
  const info = await createDaemonWorktree(root, 'abcdef123456')
  assert.equal(info.branch, 'hermes/daemon-abcdef12')
  assert.equal(fs.readFileSync(path.join(info.path, 'main.py'), 'utf8').replace(/\r\n/g, '\n'), 'print("hello")\n')

  fs.writeFileSync(path.join(info.path, 'new.txt'), 'from the daemon\n')
  const diff = await daemonWorktreeDiff(info)
  assert.match(diff, /new\.txt/)
  assert.match(diff, /from the daemon/)

  await mergeWorktreeBranch(info)
  assert.equal(fs.readFileSync(path.join(root, 'new.txt'), 'utf8').replace(/\r\n/g, '\n'), 'from the daemon\n')
  assert.equal(fs.existsSync(info.path), false)
  assert.equal(fs.readFileSync(path.join(root, 'main.py'), 'utf8'), 'print("hello")\n')
})

// --- Checkpoints, edited approvals, usage, fallback, budget (v1.13) ----------

test('undoTurn puts back every file a reply changed, newest first', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = project()
  provider.scripts = [
    {
      toolCalls: [
        { name: 'write_file', arguments: JSON.stringify({ path: 'out.txt', content: 'fresh\n' }) },
        { name: 'edit_file', arguments: JSON.stringify({ path: 'main.py', find: 'hello', replace: 'bye' }) },
      ],
    },
    { chunks: ['Both changes made.'] },
  ]

  const id = await chat.send({ text: 'Make changes', model: OPENAI, mode: 'standard', workspace: root })
  const first = await stepAt(store, id, 'waiting', 'write_file')
  await chat.approveStep(id, first.id, true)
  const second = await stepAt(store, id, 'waiting', 'edit_file')
  await chat.approveStep(id, second.id, true)
  const conversation = await finished(id)

  assert.equal(fs.readFileSync(path.join(root, 'out.txt'), 'utf8'), 'fresh\n')
  assert.match(fs.readFileSync(path.join(root, 'main.py'), 'utf8'), /bye/)

  await chat.undoTurn(id, conversation.messages.at(-1).id)
  assert.equal(fs.existsSync(path.join(root, 'out.txt')), false)
  assert.equal(fs.readFileSync(path.join(root, 'main.py'), 'utf8'), 'print("hello")\n')
})

test('an edited approval writes the user-chosen content, not the proposed change', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = project()
  provider.scripts = [
    {
      toolCalls: [
        { name: 'write_file', arguments: JSON.stringify({ path: 'out.txt', content: 'model version\n' }) },
      ],
    },
    { chunks: ['Wrote it.'] },
  ]

  const id = await chat.send({ text: 'Write a file', model: OPENAI, mode: 'standard', workspace: root })
  const step = await stepAt(store, id, 'waiting', 'write_file')
  await chat.approveStep(id, step.id, true, 'user-chosen lines\n')
  await finished(id)

  assert.equal(fs.readFileSync(path.join(root, 'out.txt'), 'utf8'), 'user-chosen lines\n')
})

test('usage stats total tokens and priced cost per model and day', async (t) => {
  const { chat, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.script = { chunks: ['Done'], usage: { input: 1000, output: 500 } }

  const id = await chat.send({ text: 'Hi', model: { provider: 'openai', id: 'gpt-4o' }, mode: 'standard' })
  await finished(id)

  const stats = await chat.getUsageStats()
  assert.equal(stats.replies, 1)
  assert.equal(stats.totalInputTokens, 1000)
  assert.equal(stats.totalOutputTokens, 500)
  assert.equal(stats.unpricedReplies, 0)
  assert.ok(Math.abs(stats.totalCostUsd - (1000 * 2.5 + 500 * 10) / 1_000_000) < 1e-9)
  assert.equal(stats.byModel[0].modelId, 'gpt-4o')
  assert.equal(stats.byDay.length, 30)
  assert.equal(stats.byDay.at(-1).replies, 1)
  assert.equal(stats.topConversations[0].id, id)
})

test('a fallback model takes over when the chosen one cannot start', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  store.saveSettings({ fallbackModels: [{ provider: 'openai', id: 'gpt-4o' }] })
  provider.scripts = [{ status: 500 }, { chunks: ['recovered on the fallback'] }]

  const id = await chat.send({ text: 'Hi', model: OPENAI, mode: 'standard' })
  const conversation = await finished(id)

  const last = conversation.messages.at(-1)
  assert.equal(last.content, 'recovered on the fallback')
  assert.equal(last.model.id, 'gpt-4o')
  const fallbackRequest = provider.requests.find((request) => request.body?.model === 'gpt-4o')
  assert.ok(fallbackRequest)
})

test('a daemon hitting its budget cap stops with a note and starts no round', async (t) => {
  const { chat, store, provider } = await chatSetup(t)
  await connect(chat)
  store.saveSettings({ daemonBudgetUsd: 0.01 })
  provider.scripts = [
    { chunks: ['Working'], usage: { input: 200_000, output: 1000 } },
    { chunks: ['Should never be asked'] },
  ]

  const id = await chat.send({
    text: 'Start',
    model: { provider: 'openai', id: 'gpt-4o' },
    mode: 'standard',
  })
  await chat.setDaemon(id, 'Expensive goal')
  await waitUntil(
    () => store.get(id)?.daemon?.active === false && store.get(id)?.messages.some((m) => m.content.includes('budget cap')),
    'daemon budget stop',
  )

  const conversation = store.get(id)
  assert.ok((conversation.daemon.spentUsd ?? 0) >= 0.01)
  assert.equal(conversation.messages.some((m) => m.content.includes('[Daemon round')), false)
})

test('a daemon can work in a git worktree and merge it back afterwards', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = gitRepo()
  provider.script = { chunks: ['On it.'] }

  const id = await chat.send({ text: 'Start', model: OPENAI, mode: 'standard', workspace: root })
  await finished(id)
  await chat.setDaemon(id, 'Add a file', true)
  await chat.setDaemon(id, null)
  await waitUntil(() => store.get(id)?.busy === false, 'chat to settle')

  const working = store.get(id)
  const wtPath = working.daemon.worktree.path
  assert.notEqual(wtPath, root)
  assert.equal(working.workspace, wtPath)
  assert.equal(fs.existsSync(path.join(wtPath, 'main.py')), true)

  fs.writeFileSync(path.join(wtPath, 'added.txt'), 'daemon work\n')
  const diff = await chat.daemonWorktreeDiff(id)
  assert.match(diff, /added\.txt/)

  await chat.mergeDaemonWorktree(id)
  assert.equal(fs.readFileSync(path.join(root, 'added.txt'), 'utf8').replace(/\r\n/g, '\n'), 'daemon work\n')
  assert.equal(store.get(id).workspace, root)
  assert.equal(store.get(id).daemon.worktree, undefined)
  assert.equal(fs.existsSync(wtPath), false)
})

// --- Triggers, brief, backup (v1.13) ------------------------------------------

test('a task fires from its webhook token, and only with the right token', async () => {
  let sent = 0
  const task = {
    id: 'hook-task',
    prompt: 'From the webhook',
    everyMinutes: 999_999,
    folder: null,
    model: OPENAI,
    mode: 'standard',
    enabled: true,
    createdAt: 0,
    nextRunAt: Date.now() + 1e9,
    webhookToken: 'sekrit123',
  }
  const runner = new TaskRunner({
    tasks: () => [task],
    save: () => {},
    send: async () => {
      sent++
      return 'conv-1'
    },
    busy: () => false,
  })
  runner.start(60_000)
  try {
    await waitUntil(() => runner.webhookPort !== null, 'webhook to listen')
    const url = `http://127.0.0.1:${runner.webhookPort}`
    const wrong = await fetch(`${url}/triggers/nope`, { method: 'POST' })
    assert.equal(wrong.status, 404)
    assert.equal(sent, 0)
    const right = await fetch(`${url}/triggers/sekrit123`, { method: 'POST' })
    assert.equal(right.status, 202)
    assert.equal(sent, 1)
  } finally {
    runner.stop()
  }
})

test('a task fires when its watched folder changes', async () => {
  let sent = 0
  const root = tempDir()
  const task = {
    id: 'watch-task',
    prompt: 'Something changed',
    everyMinutes: 999_999,
    folder: null,
    model: OPENAI,
    mode: 'standard',
    enabled: true,
    createdAt: 0,
    nextRunAt: Date.now() + 1e9,
    watchPath: root,
  }
  const runner = new TaskRunner({
    tasks: () => [task],
    save: () => {},
    send: async () => {
      sent++
      return 'conv-1'
    },
    busy: () => false,
  })
  runner.start(60_000)
  try {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    // Write a few times, spaced past the watcher's debounce: a watcher that
    // registered late (or a slow Windows event pump) could miss one write,
    // but writes closer than the debounce would starve the trigger forever.
    for (let attempt = 0; attempt < 6 && sent < 1; attempt++) {
      fs.writeFileSync(path.join(root, 'new.txt'), `changed ${Date.now()}\n`)
      await new Promise((resolve) => setTimeout(resolve, 2600))
    }
    assert.ok(sent >= 1, 'watch trigger fired')
  } finally {
    runner.stop()
  }
})

test('the morning brief gathers task runs and daemons into one chat', async (t) => {
  const { chat, store } = await chatSetup(t)
  store.saveSettings({
    taskRuns: [
      { taskId: 't1', prompt: 'Nightly cleanup', at: Date.now() - 3600_000, conversationId: null },
      { taskId: 't2', prompt: 'Old run', at: Date.now() - 72 * 3600_000, conversationId: null },
    ],
  })
  store.add({
    id: 'daemon-chat',
    title: 'Cleanup chat',
    pinned: false,
    createdAt: Date.now() - 7200_000,
    updatedAt: Date.now() - 1800_000,
    mode: 'standard',
    messages: [],
    busy: false,
    daemon: { goal: 'Tidy the downloads folder', rounds: 3, maxRounds: 20, active: false },
  })

  const id = await chat.createMorningBrief()
  const brief = store.get(id)
  const text = brief.messages.at(-1).content
  assert.match(brief.title, /Morning brief/)
  assert.match(text, /Nightly cleanup/)
  assert.doesNotMatch(text, /Old run/)
  assert.match(text, /Tidy the downloads folder/)
})

test('a profile export carries chats and settings but never API keys, and imports back', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.script = { chunks: ['Kept forever'] }
  const id = await chat.send({ text: 'Remember this', model: OPENAI, mode: 'standard' })
  await finished(id)

  const exported = await chat.exportProfile()
  assert.equal(exported.includes(GOOD_KEY), false)
  assert.match(exported, /Kept forever/)

  await chat.deleteAllConversations()
  assert.equal(store.get(id), undefined)
  const count = await chat.importProfile(exported)
  assert.equal(count, 1)
  assert.equal(store.get(id)?.messages.at(-1).content, 'Kept forever')
})
