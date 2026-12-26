import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { READ_ONLY_TOOLS } from '../dist-electron/main/agent/tools.js'
import { Workspace } from '../dist-electron/main/agent/workspace.js'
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
  assert.equal(fs.readFileSync(path.join(root, 'main.py'), 'utf8'), 'print("hello")\n')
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
