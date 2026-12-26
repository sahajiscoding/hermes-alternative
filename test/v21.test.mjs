import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { runTool } from '../dist-electron/main/agent/tools.js'
import { openWorkspace } from '../dist-electron/main/agent/workspace.js'
import { TerminalSessions } from '../dist-electron/main/chat/terminals.js'
import { commitDaemonWorktree, createDaemonWorktree } from '../dist-electron/main/chat/worktree.js'
import { redactSecrets, scanSecrets } from '../dist-electron/shared/secrets.js'
import { GOOD_KEY, OPENAI, chatSetup, tempDir } from './helpers.mjs'

const connect = (chat, id = 'openai') => chat.saveCredentials(id, { key: GOOD_KEY })
const priced = { provider: 'openai', id: 'gpt-4o' }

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
      setTimeout(tick, 25)
    }
    tick()
  })
}

function project() {
  const root = tempDir()
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'main.py'), 'print("hello")\n')
  return root
}

function seedConversation(store, messages, extra = {}) {
  const now = Date.now()
  const conversation = {
    id: crypto.randomUUID(),
    title: 'Seeded chat',
    pinned: false,
    createdAt: now,
    updatedAt: now,
    busy: false,
    mode: 'standard',
    messages,
    ...extra,
  }
  store.add(conversation)
  return conversation
}

// --- Secret scanner ----------------------------------------------------------

test('secrets are spotted by shape and redacted; prose is left alone', () => {
  const text = [
    `token ghp_${'A'.repeat(24)}`,
    'key AKIAIOSFODNN7EXAMPLE',
    'password = hunter2',
    'the password field is required',
    `sk-ant-api03-${'B'.repeat(20)}`,
  ].join('\n')
  const byType = Object.fromEntries(scanSecrets(text).map((hit) => [hit.type, hit.count]))
  assert.equal(byType['GitHub token'], 1)
  assert.equal(byType['AWS access key'], 1)
  assert.equal(byType['password'], 1)
  assert.equal(byType['Anthropic key'], 1)
  const redacted = redactSecrets(text)
  assert.ok(!redacted.includes('ghp_'))
  assert.ok(!redacted.includes('hunter2'))
  assert.ok(redacted.includes('[redacted:GitHub token]'))
  assert.ok(redacted.includes('the password field is required'))
  assert.deepEqual(scanSecrets('nothing secret here'), [])
})

// --- Memory ------------------------------------------------------------------

test('memory facts are deduplicated, carried into prompts, and forgettable', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  await chat.addMemory('Uses TypeScript everywhere')
  await chat.addMemory('Uses TypeScript everywhere')
  await chat.addMemory('  Has   a   dog  ')
  assert.equal(store.settings.memory.length, 2)
  assert.equal(store.settings.memory[1].text, 'Has a dog')
  provider.scripts = [
    { chunks: ['Noted — here is what I remember about your working style and tools.'] },
    { chunks: ['[]'] },
  ]
  const id = await chat.send({
    text: 'Please summarise what you remember about how I like to work and the tools I use daily.',
    model: OPENAI,
    mode: 'standard',
  })
  await finished(id)
  const bodies = provider.requests.map((request) => JSON.stringify(request.body))
  const replyBody = bodies.find(
    (body) => body.includes('Uses TypeScript everywhere') && body.includes('summarise what you remember'),
  )
  assert.ok(replyBody, 'the reply prompt carried the remembered facts')
  assert.ok(replyBody.includes('Has a dog'))
  await chat.deleteMemory(store.settings.memory[0].id)
  assert.equal(store.settings.memory.length, 1)
  await chat.clearMemory()
  assert.equal(store.settings.memory.length, 0)
})

test('a normal reply teaches Hermes durable facts when auto-learn is on', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.scripts = [
    { chunks: ['TypeScript it is — examples in TypeScript from now on.'] },
    { chunks: ['["Prefers TypeScript for examples"]'] },
  ]
  const id = await chat.send({
    text: 'From now on, please always show examples in TypeScript — that is what I write every day at work.',
    model: OPENAI,
    mode: 'standard',
  })
  await finished(id)
  await waitUntil(
    () => (store.settings.memory ?? []).some((entry) => entry.text.includes('TypeScript')),
    'the fact to be learned',
  )
})

// --- Projects ----------------------------------------------------------------

test('a project gives new chats its folder and instructions', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = project()
  const projects = await chat.saveProject({
    id: '',
    name: 'Billing',
    folder: root,
    model: null,
    instructions: 'Always run the billing tests before finishing.',
    createdAt: 0,
  })
  assert.equal(projects.length, 1)
  await assert.rejects(
    chat.saveProject({ id: '', name: '  ', folder: null, model: null, instructions: '', createdAt: 0 }),
    /name/i,
  )
  provider.scripts = [{ chunks: ['Billing tests noted.'] }, { chunks: ['[]'] }]
  const id = await chat.send({
    text: 'Start on the billing module refactor today please, carefully and step by step.',
    model: OPENAI,
    mode: 'standard',
    projectId: projects[0].id,
  })
  const conv = await finished(id)
  assert.equal(conv.projectId, projects[0].id)
  assert.equal(conv.workspace, root)
  const bodies = provider.requests.map((request) => JSON.stringify(request.body))
  assert.ok(bodies.some((body) => body.includes('Always run the billing tests')))
  await chat.deleteProject(projects[0].id)
  assert.equal(store.get(id).projectId, undefined)
  assert.equal((store.settings.projects ?? []).length, 0)
})

test('moving a chat into a project hands it the project folder', async (t) => {
  const { chat, store } = await chatSetup(t)
  const root = project()
  const other = project()
  const [proj] = await chat.saveProject({ id: '', name: 'Site', folder: root, model: null, instructions: '', createdAt: 0 })
  const conv = seedConversation(store, [], { workspace: other })
  await chat.setProject(conv.id, proj.id)
  assert.equal(store.get(conv.id).workspace, root)
  await chat.setProject(conv.id, null)
  assert.equal(store.get(conv.id).projectId, undefined)
  assert.equal(store.get(conv.id).workspace, root)
})

// --- Cross-chat search ---------------------------------------------------------

test('searchAllMessages finds words inside older replies, with snippets', async (t) => {
  const { chat, store } = await chatSetup(t)
  const now = Date.now()
  const target = seedConversation(store, [
    { id: 'u1', role: 'user', content: 'Why is the invoice total off?', createdAt: now - 1000 },
    { id: 'a1', role: 'assistant', content: 'The invoice total drifts because taxes are rounded per line.', createdAt: now },
  ])
  seedConversation(store, [{ id: 'u2', role: 'user', content: 'Lunch ideas?', createdAt: now }])
  const hits = await chat.searchAllMessages('invoice total')
  assert.equal(hits.length, 2)
  assert.ok(hits.every((hit) => hit.conversationId === target.id))
  assert.ok(hits[0].snippet.includes('invoice total'))
  assert.deepEqual(await chat.searchAllMessages('x'), [])
  assert.deepEqual(await chat.searchAllMessages('missingword'), [])
})

// --- Budgets and alerts --------------------------------------------------------

test('a chat at its budget refuses new replies until the cap moves', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const now = Date.now()
  const conv = seedConversation(store, [
    { id: 'u1', role: 'user', content: 'Big analysis please', createdAt: now - 1000 },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Done the big analysis.',
      createdAt: now,
      model: priced,
      usage: { inputTokens: 100_000, outputTokens: 50_000 },
    },
  ])
  await chat.setChatBudget(conv.id, 0.5)
  await assert.rejects(
    chat.send({ conversationId: conv.id, text: 'More please, another round of it', model: OPENAI, mode: 'standard' }),
    /budget/i,
  )
  await chat.setChatBudget(conv.id, 100)
  provider.scripts = [{ chunks: ['Continuing happily within budget.'] }, { chunks: ['[]'] }]
  await chat.send({ conversationId: conv.id, text: 'More please, another round of it', model: OPENAI, mode: 'standard' })
  await finished(conv.id)
})

test('crossing a monthly alert level is recorded once', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const now = Date.now()
  seedConversation(store, [
    { id: 'u1', role: 'user', content: 'Expensive analysis', createdAt: now - 1000 },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Done.',
      createdAt: now,
      model: priced,
      usage: { inputTokens: 100_000, outputTokens: 50_000 },
    },
  ])
  store.saveSettings({ monthlyBudgetUsd: 1 })
  provider.scripts = [{ chunks: ['A short reply to trigger the check.'] }, { chunks: ['[]'] }]
  const id = await chat.send({
    text: 'Write one short sentence about the weather today please',
    model: OPENAI,
    mode: 'standard',
  })
  await finished(id)
  const stamp = new Date()
  const month = `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, '0')}`
  await waitUntil(
    () => (store.settings.spendAlertsFired ?? []).includes(`${month}:50`),
    'the 50% alert to be recorded',
  )
  assert.ok(!(store.settings.spendAlertsFired ?? []).includes(`${month}:80`))
  assert.ok(!(store.settings.spendAlertsFired ?? []).includes(`${month}:100`))
})

// --- Folder profiles -----------------------------------------------------------

test('a read-only folder profile refuses writes; full-auto needs no approval', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = project()
  store.saveSettings({ folderProfiles: { [root]: 'readonly' } })
  provider.scripts = [
    { toolCalls: [{ name: 'write_file', arguments: JSON.stringify({ path: 'nope.txt', content: 'nope\n' }) }] },
    { chunks: ['I could not write that file.'] },
    { chunks: ['[]'] },
  ]
  let id = await chat.send({
    text: 'Create nope.txt with the word nope inside it please',
    model: OPENAI,
    mode: 'standard',
    workspace: root,
  })
  let conv = await finished(id)
  assert.equal(fs.existsSync(path.join(root, 'nope.txt')), false)
  const refused = conv.messages.at(-1).steps.at(-1)
  assert.equal(refused.status, 'failed')
  assert.match(refused.result, /read-only/)
  await waitUntil(() => provider.scripts.length === 0, 'memory extraction to settle')

  store.saveSettings({ folderProfiles: { [root]: 'full' } })
  provider.scripts = [
    { toolCalls: [{ name: 'write_file', arguments: JSON.stringify({ path: 'yes.txt', content: 'yes\n' }) }] },
    { chunks: ['Written.'] },
    { chunks: ['[]'] },
  ]
  id = await chat.send({
    conversationId: id,
    text: 'Now create yes.txt with the word yes inside it please',
    model: OPENAI,
    mode: 'standard',
  })
  conv = await finished(id)
  assert.equal(fs.readFileSync(path.join(root, 'yes.txt'), 'utf8'), 'yes\n')
})

// --- Fix loop ------------------------------------------------------------------

test('the fix loop ends happily when the model reports green, and validates inputs', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const bare = seedConversation(store, [])
  await assert.rejects(chat.startFixLoop(bare.id, 'npm test'), /folder/i)

  const root = project()
  provider.scripts = [{ chunks: ['Seen the layout.'] }, { chunks: ['[]'] }]
  const id = await chat.send({
    text: 'Please look at this folder and get familiar with the project layout',
    model: OPENAI,
    mode: 'standard',
    workspace: root,
  })
  await finished(id)
  await waitUntil(() => provider.scripts.length === 0, 'memory extraction to settle')
  await assert.rejects(chat.startFixLoop(id, '   '), /needs a command/i)

  provider.scripts = [{ chunks: ['Ran it — everything passes.\nHERMES_FIX_PASSED'] }]
  await chat.startFixLoop(id, 'npm test')
  await waitUntil(() => store.get(id)?.fixLoop?.active === false, 'the fix loop to finish')
  const texts = store.get(id).messages.map((entry) => entry.content)
  assert.ok(texts.some((text) => text.includes('fix loop finished after 1 round')))
  const assistantTexts = store.get(id).messages.filter((entry) => entry.role === 'assistant').map((entry) => entry.content)
  assert.ok(!assistantTexts.some((text) => text.includes('HERMES_FIX_PASSED')))
})

test('the fix loop stops after its rounds when the command never goes green', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = project()
  provider.scripts = [{ chunks: ['Seen.'] }, { chunks: ['[]'] }]
  const id = await chat.send({
    text: 'Get familiar with this folder and its tests before we begin',
    model: OPENAI,
    mode: 'standard',
    workspace: root,
  })
  await finished(id)
  await waitUntil(() => provider.scripts.length === 0, 'memory extraction to settle')
  provider.scripts = Array.from({ length: 10 }, () => ({ chunks: ['Still failing, looking into it.'] }))
  await chat.startFixLoop(id, 'npm test')
  await waitUntil(() => store.get(id)?.fixLoop?.active === false, 'the fix loop to run out of rounds')
  const conv = store.get(id)
  assert.equal(conv.fixLoop.rounds, 10)
  assert.ok(conv.messages.some((entry) => entry.content.includes('still is not green')))
})

// --- Terminals -----------------------------------------------------------------

test('terminal sessions stay alive across writes and report their output', async (t) => {
  const dir = tempDir()
  const terminals = new TerminalSessions(process.platform === 'win32' ? 'powershell.exe' : 'bash')
  t.after(() => terminals.killAll())
  const info = terminals.start('work', dir)
  assert.equal(info.name, 'work')
  assert.equal(info.running, true)
  terminals.write('work', process.platform === 'win32' ? 'Write-Output hello-term-7' : 'echo hello-term-7')
  await waitUntil(() => terminals.read('work').output.includes('hello-term-7'), 'terminal output')
  terminals.kill('work')
  await waitUntil(() => terminals.read('work').running === false, 'terminal exit')
  assert.throws(() => terminals.read('nope'), /No terminal named/)
})

test('the terminal tools run through runTool with wired sessions', async () => {
  const dir = tempDir()
  const workspace = openWorkspace(dir)
  const terminals = new TerminalSessions(process.platform === 'win32' ? 'powershell.exe' : 'bash')
  try {
    const command = process.platform === 'win32' ? 'Write-Output boot-9' : 'echo boot-9'
    const started = await runTool(workspace, 'terminal_start', { name: 'svc', command }, undefined, undefined, {
      terminals,
    })
    assert.match(started.result, /svc/)
    let seen = ''
    const deadline = Date.now() + 20_000
    while (!seen.includes('boot-9') && Date.now() < deadline) {
      seen += (await runTool(workspace, 'terminal_read', { name: 'svc' }, undefined, undefined, { terminals })).result
      if (!seen.includes('boot-9')) await new Promise((resolve) => setTimeout(resolve, 200))
    }
    assert.ok(seen.includes('boot-9'), `boot output arrived (saw: ${seen.slice(0, 120)})`)
    const killed = await runTool(workspace, 'terminal_kill', { name: 'svc' }, undefined, undefined, { terminals })
    assert.match(killed.result, /closed/)
  } finally {
    terminals.killAll()
  }
})

// --- Redaction in tool results ---------------------------------------------------

test('tool results come back with likely secrets redacted (unless turned off)', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const root = project()
  const secret = `ghp_${'A'.repeat(24)}`
  fs.writeFileSync(path.join(root, 'notes.txt'), `deploy token ${secret} and password = hunter2\n`)
  provider.scripts = [
    { toolCalls: [{ name: 'read_file', arguments: JSON.stringify({ path: 'notes.txt' }) }] },
    { chunks: ['Read it.'] },
    { chunks: ['[]'] },
  ]
  const id = await chat.send({
    text: 'Read notes.txt and tell me what it contains please',
    model: OPENAI,
    mode: 'standard',
    workspace: root,
  })
  let conv = await finished(id)
  let step = conv.messages.at(-1).steps.at(-1)
  assert.ok(!step.result.includes(secret))
  assert.ok(!step.result.includes('hunter2'))
  assert.match(step.result, /redacted/)
  assert.ok(fs.readFileSync(path.join(root, 'notes.txt'), 'utf8').includes(secret))
  await waitUntil(() => provider.scripts.length === 0, 'memory extraction to settle')

  store.saveSettings({ redactSecrets: false })
  provider.scripts = [
    { toolCalls: [{ name: 'read_file', arguments: JSON.stringify({ path: 'notes.txt' }) }] },
    { chunks: ['Read it again.'] },
    { chunks: ['[]'] },
  ]
  await chat.send({
    conversationId: id,
    text: 'Read notes.txt one more time please',
    model: OPENAI,
    mode: 'standard',
  })
  conv = await finished(id)
  step = conv.messages.at(-1).steps.at(-1)
  assert.ok(step.result.includes(secret))
})

// --- Worktree commit + snip chat -------------------------------------------------

function gitRepo() {
  const root = tempDir()
  const git = (...args) => execFileSync('git', ['-c', 'safe.directory=*', ...args], { cwd: root, encoding: 'utf8' })
  git('init', '-q')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  fs.writeFileSync(path.join(root, 'main.py'), 'print("hello")\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  return root
}

test('commitDaemonWorktree sweeps uncommitted daemon work into the branch', async () => {
  const root = gitRepo()
  const info = await createDaemonWorktree(root, 'abcdef123456')
  assert.equal(await commitDaemonWorktree(info), false)
  fs.writeFileSync(path.join(info.path, 'wip.txt'), 'work in progress\n')
  assert.equal(await commitDaemonWorktree(info), true)
  const status = execFileSync('git', ['-c', 'safe.directory=*', 'status', '--porcelain'], {
    cwd: info.path,
    encoding: 'utf8',
  })
  assert.equal(status.trim(), '')
  assert.equal(await commitDaemonWorktree(info), false)
})

test('a snip chat is created waiting, with its screenshot attached', async (t) => {
  const { store, chat } = await chatSetup(t)
  const id = chat.createChatWithAttachment('data:image/png;base64,iVBORw0KGgo=', 'screenshot.png')
  const conv = store.get(id)
  assert.equal(conv.title, 'Screenshot')
  assert.equal(conv.busy, false)
  assert.equal(conv.messages.length, 1)
  assert.equal(conv.messages[0].attachments[0].kind, 'image')
  assert.equal(conv.messages[0].attachments[0].name, 'screenshot.png')
})
