import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createApi, eventForPhone } from '../dist-electron/main/api.js'
import { PhoneServer } from '../dist-electron/main/phone/server.js'
import { Updater } from '../dist-electron/main/updater.js'
import { GOOD_KEY, OPENAI, chatSetup, tempDir } from './helpers.mjs'

async function setup(t) {
  const context = await chatSetup(t)
  const { chat, store, dataDir, listeners } = context
  const rendererDir = tempDir()
  fs.mkdirSync(path.join(rendererDir, 'assets'))
  fs.writeFileSync(path.join(rendererDir, 'index.html'), '<title>Hermes</title>')
  fs.writeFileSync(path.join(rendererDir, 'assets', 'app.js'), 'ok')

  const phone = new PhoneServer({ dataDir, rendererDir, call: (m, a) => api.fromPhone(m, a), onChange: () => {} })
  const updater = new Updater('1.1.0', null, () => {})
  const api = createApi({ store, chat, updater, phone: () => phone, onSettings: async () => {} })
  listeners.add((event) => {
    const visible = eventForPhone(event)
    if (visible) phone.broadcast(visible)
  })
  await phone.start()
  t.after(() => phone.stop())
  const base = `http://127.0.0.1:${phone.state().port}`
  const pair = async (pin) => {
    const response = await fetch(`${base}/api/pair`, {
      method: 'POST',
      // Every test reuses the same port, so don't keep connections to the previous server.
      headers: { 'content-type': 'application/json', origin: 'https://evil.example', connection: 'close' },
      body: JSON.stringify({ pin, name: 'Test phone' }),
    })
    return { status: response.status, headers: response.headers, ...(await response.json()) }
  }
  return { ...context, phone, base, pair }
}

async function open(base, token) {
  const socket = new WebSocket(`${base.replace('http', 'ws')}/api/socket`)
  const messages = []
  let next = 0
  const closed = new Promise((resolve) => socket.addEventListener('close', (event) => resolve(event.code)))
  await new Promise((resolve) => socket.addEventListener('open', resolve))
  const ready = new Promise((resolve) =>
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data)
      messages.push(message)
      if (message.ready) resolve(true)
    }),
  )
  if (token !== undefined) socket.send(JSON.stringify({ token }))
  const call = (method, ...args) =>
    new Promise((resolve) => {
      const id = ++next
      const onMessage = ({ data }) => {
        const message = JSON.parse(data)
        if (message.id !== id) return
        socket.removeEventListener('message', onMessage)
        resolve(message)
      }
      socket.addEventListener('message', onMessage)
      socket.send(JSON.stringify({ id, method, args }))
    })
  return { socket, messages, closed, ready, call }
}

test('nothing useful is reachable without pairing', async (t) => {
  const { base } = await setup(t)
  assert.equal((await fetch(`${base}/mobile`)).status, 200)
  assert.equal((await fetch(`${base}/assets/app.js`)).status, 200)
  for (const url of ['/api/v1/network', '/api/v1/devices', '/package.json']) {
    assert.equal((await fetch(base + url)).status, 404, url)
  }
  // The Wi-Fi API exists, but says nothing useful without a paired token.
  assert.equal((await fetch(`${base}/api/v1/health`)).status, 401)
  assert.equal((await fetch(`${base}/api/v1/conversations`)).status, 401)
  // 1.0.x ran this as a shell command for anyone who asked.
  const command = await fetch(`${base}/api/v1/sessions/x/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"content":"run id"}',
  })
  assert.equal(command.status, 404)

  const guest = await open(base, 'made-up')
  assert.equal(await guest.closed, 4401)
  const pushy = await open(base)
  pushy.socket.send(JSON.stringify({ id: 1, method: 'getState', args: [] }))
  assert.equal(await pushy.closed, 4401)
  assert.deepEqual(pushy.messages, [])
})

test('a phone can ask whether it reached the PC without pairing', async (t) => {
  const { base } = await setup(t)
  const response = await fetch(`${base}/api/hello`)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  // Enough to say "same network", and nothing worth reading to anyone else.
  assert.deepEqual(await response.json(), { service: 'hermes-alternative', version: null })
})

test('a paired phone can chat but not manage the PC', async (t) => {
  const { base, pair, phone, chat, store } = await setup(t)
  await chat.saveCredentials('openai', { key: GOOD_KEY })
  store.saveSettings({ instructions: 'private note' })

  const { token, headers } = await pair(phone.state().pin)
  assert.ok(token)
  assert.equal(headers.get('access-control-allow-origin'), null)

  const client = await open(base, token)
  await client.ready
  const state = (await client.call('getState')).value
  assert.equal(state.surface, 'phone')
  assert.equal(state.phone, undefined)
  assert.doesNotMatch(JSON.stringify(state), /private note|keyHint/)

  const { value: id } = await client.call('send', { text: 'Hi', model: OPENAI, mode: 'standard' })
  while (!client.messages.some((m) => m.event?.type === 'conversation' && !m.event.conversation.busy)) {
    await new Promise((r) => setTimeout(r, 5))
  }
  const conversation = (await client.call('getConversation', id)).value
  assert.equal(conversation.messages[1].content, 'Hello there')
  assert.doesNotMatch(JSON.stringify(client.messages), /private note|keyHint/)

  for (const method of ['saveCredentials', 'updateSettings', 'newPin', 'installUpdate', 'constructor', '__proto__']) {
    assert.match((await client.call(method, 'openai')).error, /isn’t available/, method)
  }
  // Remote approvals exist as a method, but the PC owner has to allow them first.
  assert.match((await client.call('approveStep', id, 'some-step', true)).error, /Remote approvals are off/)
})

test('each PIN works once and guessing locks pairing', async (t) => {
  const { pair, phone } = await setup(t)
  const first = phone.state().pin
  assert.equal((await pair(first)).status, 200)
  assert.notEqual(phone.state().pin, first)
  assert.equal((await pair(first)).status, 403)

  for (let i = 0; i < 4; i++) await pair('wrong')
  const locked = await pair(phone.state().pin)
  assert.equal(locked.status, 403)
  assert.match(locked.error, /Too many wrong PINs/)
})

test('pairing survives a restart until the device is removed', async (t) => {
  const { base, pair, phone, dataDir } = await setup(t)
  const { token } = await pair(phone.state().pin)
  assert.ok(!fs.readFileSync(path.join(dataDir, 'phones.json'), 'utf8').includes(token))

  await phone.stop()
  assert.equal(phone.state().running, false)
  await phone.start()
  const client = await open(base, token)
  await client.ready
  assert.equal(phone.connected, true)

  phone.removeDevice(phone.state().devices[0].id)
  assert.equal(await client.closed, 4401)
  assert.equal(await (await open(base, token)).closed, 4401)
})

test('uses another port when the first is taken', async (t) => {
  const { phone } = await setup(t)
  const options = { dataDir: tempDir(), rendererDir: tempDir(), call: async () => {}, onChange: () => {} }
  const second = new PhoneServer(options)
  t.after(() => second.stop())
  await second.start()
  assert.equal(second.state().running, true)
  assert.notEqual(second.state().port, phone.state().port)
})

test('the Wi-Fi API chats, and answers waiting prompts only when allowed', async (t) => {
  const { base, pair, phone, chat, store, provider, finished } = await setup(t)
  await chat.saveCredentials('openai', { key: GOOD_KEY })
  const { token } = await pair(phone.state().pin)
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json', connection: 'close' }

  const health = await (await fetch(`${base}/api/v1/health`, { headers: auth })).json()
  assert.deepEqual({ ok: health.ok, service: health.service }, { ok: true, service: 'hermes-alternative' })

  const created = await fetch(`${base}/api/v1/conversations`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ text: 'Hi via the API', model: OPENAI, mode: 'standard' }),
  })
  assert.equal(created.status, 201)
  const { conversationId } = await created.json()
  const conversation = await finished(conversationId)
  assert.equal(conversation.messages[1].content, 'Hello there')
  assert.equal(conversation.workspace, null)

  const listed = await (await fetch(`${base}/api/v1/conversations`, { headers: auth })).json()
  assert.ok(listed.some((entry) => entry.id === conversationId))

  // Approvals stay refused until the PC owner turns them on.
  const refused = await fetch(`${base}/api/v1/conversations/${conversationId}/approvals/a-step`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ approve: true }),
  })
  assert.equal(refused.status, 400)
  assert.match((await refused.json()).error, /Remote approvals are off/)

  store.saveSettings({ phoneApprovals: true })
  const root = tempDir()
  provider.scripts = [
    {
      chunks: ['Writing it.'],
      toolCalls: [{ name: 'write_file', arguments: JSON.stringify({ path: 'from-phone.txt', content: 'approved remotely\n' }) }],
    },
    { chunks: ['Done.'] },
  ]
  const id = await chat.send({ text: 'Make a file', model: OPENAI, mode: 'standard', workspace: root })
  let waiting
  for (let tries = 0; tries < 400 && !waiting; tries++) {
    waiting = store.get(id)?.messages.at(-1)?.steps?.find((step) => step.status === 'waiting')
    if (!waiting) await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.ok(waiting, 'the change should be waiting')

  const approved = await fetch(`${base}/api/v1/conversations/${id}/approvals/${waiting.id}`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ approve: true }),
  })
  assert.equal(approved.status, 200)
  await finished(id)
  assert.equal(fs.readFileSync(path.join(root, 'from-phone.txt'), 'utf8'), 'approved remotely\n')
})
