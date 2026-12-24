import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { ChatStore } from '../dist-electron/main/chat/store.js'
import { titleFrom, toWire } from '../dist-electron/main/chat/service.js'
import { PROVIDERS } from '../dist-electron/main/chat/providers.js'
import { GOOD_KEY, OPENAI, chatSetup } from './helpers.mjs'

const connect = (chat, id = 'openai') => chat.saveCredentials(id, { key: GOOD_KEY })
const send = (chat, text, extra = {}) => chat.send({ text, model: OPENAI, mode: 'standard', ...extra })

test('streams a reply and keeps it after a restart', async (t) => {
  const { chat, provider, events, dataDir, finished } = await chatSetup(t)
  await connect(chat)
  provider.script = { chunks: ['नमस्ते ', 'wörld', ' 👋', '\n```js\nlet a = 1\n```'] }

  const conversation = await finished(await send(chat, 'Say hello'))
  const expected = 'नमस्ते wörld 👋\n```js\nlet a = 1\n```'
  assert.equal(conversation.messages[1].content, expected)
  let received = ''
  for (const { at, text } of events.filter((e) => e.type === 'delta')) {
    assert.equal(at, received.length)
    received += text
  }
  assert.equal(received, expected)

  const reloaded = new ChatStore(dataDir).get(conversation.id)
  assert.equal(reloaded.messages[1].content, expected)
  assert.equal(reloaded.title, 'Say hello')
  assert.equal(new ChatStore(dataDir).search('WÖRLD').length, 1)
  assert.equal(new ChatStore(dataDir).search('missing').length, 0)
})

test('sends earlier turns, the mode and standing instructions', async (t) => {
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  store.saveSettings({ instructions: 'Answer in Hindi.' })
  const id = await send(chat, 'First')
  await finished(id)
  await send(chat, 'Second', { conversationId: id, mode: 'crash-out' })
  await finished(id)

  const { messages } = provider.requests.at(-1).body
  assert.deepEqual(messages.slice(1), [
    { role: 'user', content: 'First' },
    { role: 'assistant', content: 'Hello there' },
    { role: 'user', content: 'Second' },
  ])
  assert.match(messages[0].content, /Self-attack mode/)
  assert.match(messages[0].content, /Answer in Hindi/)
})

test('speaks the Anthropic format', async (t) => {
  const { chat, provider, finished } = await chatSetup(t)
  provider.models = [{ id: 'claude-test', display_name: 'Claude Test', max_tokens: 64000 }]
  const state = await connect(chat, 'anthropic')
  assert.deepEqual(state.models, [{ id: 'claude-test', name: 'Claude Test', maxOutput: 64000 }])

  provider.script = { chunks: ['Hi'], finish: 'max_tokens' }
  const model = { provider: 'anthropic', id: 'claude-test' }
  const conversation = await finished(await send(chat, 'Hey', { model }))
  assert.equal(conversation.messages[1].content, 'Hi')
  assert.equal(conversation.messages[1].cutOff, 'length')

  const request = provider.requests.at(-1)
  assert.equal(request.url, '/api.anthropic.com/v1/messages')
  assert.equal(request.headers['x-api-key'], GOOD_KEY)
  assert.equal(request.body.max_tokens, 32000)
  assert.equal(request.body.messages[0].role, 'user')
})

test('stopping keeps what already arrived', async (t) => {
  const { chat, provider, events, finished } = await chatSetup(t)
  await connect(chat)
  provider.script = { chunks: ['Partial answer'], hang: true }
  const id = await send(chat, 'Go')
  while (!events.some((e) => e.type === 'delta')) await new Promise((r) => setTimeout(r, 5))
  await assert.rejects(send(chat, 'Too soon', { conversationId: id }), /Wait for the current reply/)

  await chat.stop(id)
  const conversation = await finished(id)
  assert.equal(conversation.messages[1].content, 'Partial answer')
  assert.equal(conversation.messages[1].cutOff, 'stopped')
  assert.equal(conversation.messages[1].error, undefined)
})

test('stopping works even if the connection ignores it', async (t) => {
  const { chat, finished } = await chatSetup(t, {
    fetcher: async (url) =>
      String(url).endsWith('/models')
        ? Response.json({ data: [{ id: 'gpt-test' }] })
        : new Response(new ReadableStream({ start() {} })),
  })
  await connect(chat)
  const id = await send(chat, 'Go')
  await new Promise((r) => setTimeout(r, 20))
  await chat.stop(id)
  assert.equal((await finished(id)).messages[1].cutOff, 'stopped')
})

test('quitting mid-reply keeps what already arrived', async (t) => {
  const { chat, provider, events, dataDir } = await chatSetup(t)
  await connect(chat)
  provider.script = { chunks: ['Partial answer'], hang: true }
  const id = await send(chat, 'Go')
  while (!events.some((e) => e.type === 'delta')) await new Promise((r) => setTimeout(r, 5))
  chat.shutdown()
  assert.equal(new ChatStore(dataDir).get(id).messages[1].content, 'Partial answer')
})

test('a failed reply explains itself and can be retried', async (t) => {
  const { chat, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.script = { chunks: [], status: 429 }
  const id = await send(chat, 'Go')
  let conversation = await finished(id)
  assert.match(conversation.messages[1].error, /quota has run out[\s\S]*scripted failure/)

  provider.script = { chunks: ['Half'], errorAfter: 'overloaded' }
  await chat.regenerate(id, { model: OPENAI, mode: 'standard' })
  conversation = await finished(id)
  assert.equal(conversation.messages.length, 2)
  assert.equal(conversation.messages[1].content, 'Half')
  assert.match(conversation.messages[1].error, /overloaded/)

  provider.script = { chunks: ['Works'] }
  await chat.regenerate(id, { model: OPENAI, mode: 'standard' })
  conversation = await finished(id)
  assert.equal(conversation.messages[1].content, 'Works')
  assert.equal(conversation.messages[1].error, undefined)
})

test('editing a message drops everything after it', async (t) => {
  const { chat, provider, finished } = await chatSetup(t)
  await connect(chat)
  const id = await send(chat, 'One')
  await finished(id)
  await send(chat, 'Two', { conversationId: id })
  const before = await finished(id)
  await chat.editMessage(id, before.messages[0].id, 'Changed', { model: OPENAI, mode: '67' })
  const after = await finished(id)
  assert.deepEqual(after.messages.map((m) => m.content), ['Changed', 'Hello there'])
  assert.equal(after.title, 'Changed')
  assert.equal(after.mode, '67')
  assert.match(provider.requests.at(-1).body.messages[0].content, /Six-perspective/)
})

test('a conversation deleted mid-reply stays deleted', async (t) => {
  const { chat, provider, store, dataDir } = await chatSetup(t)
  await connect(chat)
  provider.script = { chunks: ['x'], hang: true }
  const id = await send(chat, 'Go')
  await chat.deleteConversation(id)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(store.get(id), undefined)
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'conversations')), [])
  assert.equal(chat.busy, false)
})

test('a bad key is refused and not saved', async (t) => {
  const { chat, dataDir } = await chatSetup(t)
  for (const id of ['openai', 'anthropic', 'openrouter', 'mistral', 'xai', 'cerebras', 'moonshot']) {
    await assert.rejects(chat.saveCredentials(id, { key: 'nope' }), /rejected the API key/)
  }
  assert.equal(fs.existsSync(path.join(dataDir, 'credentials.json')), false)
})

test('the newer providers are wired up like the others', async (t) => {
  const { chat, provider } = await chatSetup(t)
  provider.models = [
    { id: 'mistral-embed', created: 5 },
    { id: 'mistral-large-latest', created: 4 },
  ]
  const state = await chat.saveCredentials('mistral', { key: GOOD_KEY })
  assert.equal(state.connected, true)
  assert.deepEqual(state.models.map((m) => m.id), ['mistral-large-latest'])
  assert.equal(provider.requests.at(-1).url, '/api.mistral.ai/v1/models')
})

test('every provider is listed once and knows where its keys come from', () => {
  const ids = PROVIDERS.map(({ id }) => id)
  assert.equal(new Set(ids).size, ids.length)
  for (const provider of PROVIDERS) {
    assert.ok(provider.name, `${provider.id} has no name`)
    // The local server and “other” get their address from whoever uses them.
    if (provider.needs === 'key') {
      assert.match(provider.defaultBaseUrl, /^https:\/\//)
      assert.match(provider.keyUrl ?? '', /^https:\/\//)
    }
  }
})

test('keys are encrypted on disk and never leave the main process', async (t) => {
  const { chat, events, dataDir } = await chatSetup(t)
  await connect(chat)
  assert.doesNotMatch(fs.readFileSync(path.join(dataDir, 'credentials.json'), 'utf8'), new RegExp(GOOD_KEY))
  assert.doesNotMatch(JSON.stringify([events, chat.providers()]), new RegExp(GOOD_KEY))
  assert.equal(chat.providers().find((p) => p.id === 'openai').keyHint, '1234')
})

test('lists only chat models, newest first, without dated duplicates', async (t) => {
  const { chat, provider, store } = await chatSetup(t)
  provider.models = [
    { id: 'gpt-old', created: 1 },
    { id: 'gpt-new-2026-10-01', created: 9 },
    { id: 'gpt-new', created: 8 },
    { id: 'gpt-new-pro', created: 9 },
    { id: 'text-embedding-3-large', created: 9 },
    { id: 'gpt-image-2', created: 9 },
    { id: 'gpt-realtime', created: 9 },
  ]
  const state = await connect(chat)
  assert.deepEqual(state.models.map((m) => m.id), ['gpt-new', 'gpt-old'])
  assert.deepEqual(store.settings.model, { provider: 'openai', id: 'gpt-new' })

  chat.removeCredentials('openai')
  assert.equal(store.settings.model, null)
})

test('a local server that isn’t running gets a useful message', async (t) => {
  const { chat } = await chatSetup(t, { fetcher: fetch })
  await assert.rejects(chat.saveCredentials('ollama', { baseUrl: '127.0.0.1:1' }), /Start Ollama/)
  await assert.rejects(chat.saveCredentials('custom', { baseUrl: 'http://127.0.0.1:1/v1' }), /Couldn’t reach 127\.0\.0\.1:1/)
  await assert.rejects(chat.saveCredentials('custom', { baseUrl: 'not a url' }), /address isn’t valid/)
})

test('titles and history are cleaned up', () => {
  assert.equal(titleFrom('  Fix   this\nplease '), 'Fix this please')
  assert.equal(titleFrom('```js\nlet a\n```'), 'Code')
  assert.ok(titleFrom('word '.repeat(40)).length <= 49)
  const m = (role, content) => ({ id: '', role, content, createdAt: 0 })
  assert.deepEqual(toWire([m('user', 'a'), m('assistant', ''), m('user', 'b'), m('assistant', 'c')]), [
    { role: 'user', content: 'a\n\nb' },
    { role: 'assistant', content: 'c' },
  ])
})
