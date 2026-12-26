import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { AcpAgent } from '../dist-electron/main/acp/agent.js'
import { RpcConnection } from '../dist-electron/main/acp/protocol.js'
import { ACP_COMPAT_VERSION, parseCliArgs, statusReport } from '../dist-electron/main/chat/cli.js'
import { GOOD_KEY, OPENAI, chatSetup, tempDir } from './helpers.mjs'

/** Settings as a fresh install has them. */
const DEFAULTS = {
  theme: 'dark',
  instructions: '',
  model: null,
  mode: 'standard',
  autoCheckUpdates: true,
  phoneAccess: false,
  phoneApprovals: false,
  showThinking: true,
  workspace: null,
  autoApprove: false,
}

/**
 * The other side of the pipe: exactly what a bridge (Sesori's) does — newline
 * delimited JSON-RPC, its own numeric ids for the requests it sends, and
 * answers to the permission requests the agent sends back.
 */
async function setup(t) {
  const context = await chatSetup(t)
  const { chat, store, provider } = context
  await chat.saveCredentials('openai', { key: GOOD_KEY })
  store.saveSettings({ model: OPENAI, mode: 'standard' })

  const toAgent = new PassThrough()
  const fromAgent = new PassThrough()
  const connection = new RpcConnection(toAgent, fromAgent)
  const agent = new AcpAgent({ store, version: '2.1.1', connection })
  agent.attach(chat)
  context.listeners.add((event) => agent.handleEvent(event))
  t.after(() => agent.shutdown())

  const client = createClient(fromAgent, toAgent)
  return { ...context, agent, client, connection }
}

function createClient(fromAgent, toAgent) {
  const waiting = new Map()
  const updates = []
  const permissions = []
  let buffer = ''
  let onPermission = () => {}

  fromAgent.setEncoding('utf8')
  fromAgent.on('data', (chunk) => {
    buffer += chunk
    let at = buffer.indexOf('\n')
    while (at >= 0) {
      const frame = JSON.parse(buffer.slice(0, at))
      buffer = buffer.slice(at + 1)
      if (frame.method === 'session/update') updates.push(frame.params.update)
      else if (frame.method === 'session/request_permission') {
        permissions.push(frame.params)
        onPermission(frame)
      } else if (frame.id !== undefined && frame.method === undefined) {
        waiting.get(frame.id)?.(frame)
        waiting.delete(frame.id)
      }
      at = buffer.indexOf('\n')
    }
  })

  let nextId = 1
  return {
    updates,
    permissions,
    /** Answers permission requests with the option id this function returns. */
    answerPermissions(answer) {
      onPermission = (frame) => {
        const optionId = answer(frame.params)
        toAgent.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { outcome: { outcome: 'selected', optionId } } })}\n`,
        )
      }
    },
    /** Sends a request and resolves with the whole frame, so errors are visible. */
    send(method, params) {
      const id = nextId++
      return new Promise((resolve) => {
        waiting.set(id, resolve)
        toAgent.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    },
    async request(method, params) {
      const frame = await this.send(method, params)
      if (frame.error) throw new Error(frame.error.message)
      return frame.result
    },
    notify(method, params) {
      toAgent.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
    },
    raw(text) {
      toAgent.write(text)
    },
  }
}

test('hermes acp is a command, not a window', () => {
  assert.deepEqual(parseCliArgs(['acp']), { kind: 'acp', versionOnly: false })
  assert.deepEqual(parseCliArgs(['--acp']), { kind: 'acp', versionOnly: false })
  // The two probes a bridge runs before it will launch an agent: neither may
  // open a window, and both must answer and exit.
  assert.deepEqual(parseCliArgs(['acp', '--version']), { kind: 'acp', versionOnly: true })
  assert.deepEqual(parseCliArgs(['status']), { kind: 'status' })
  assert.equal(parseCliArgs(['run', 'hi']).kind, 'run')
  assert.equal(parseCliArgs([]), null)
})

test('the version a bridge is told is one this app actually speaks', () => {
  // A bridge compares this against Hermes Agent releases and enables features
  // above it — gateway attach, injected MCP tools — that this app doesn't have.
  const [major, minor] = ACP_COMPAT_VERSION.split('.').map(Number)
  assert.ok(major === 0 && minor >= 20, 'ACP arrived in 0.20.0')
  assert.ok(major === 0 && minor < 23, '0.23 attaches to a gateway instead of speaking ACP')
  assert.match(ACP_COMPAT_VERSION, /^\d+\.\d+\.\d+$/)
})

test('status says what would answer, in the lines a bridge reads', () => {
  const report = statusReport('2.1.1', { ...DEFAULTS, model: OPENAI })
  const lines = report.split('\n')
  assert.equal(lines[0], 'Hermes Alternative 2.1.1')
  assert.ok(lines.includes('provider: OpenAI'))
  assert.ok(lines.includes('model: gpt-test'))
  assert.ok(lines.some((line) => line.startsWith('folder: ')))
  // Nothing chosen yet still answers, rather than failing the probe.
  assert.ok(statusReport('2.1.1', DEFAULTS).includes('model: none'))
})

test('the handshake says what this agent can do', async (t) => {
  const { client } = await setup(t)
  const result = await client.request('initialize', {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
    clientInfo: { name: 'sesori-bridge', version: '9.9.9' },
  })
  assert.equal(result.protocolVersion, 1)
  assert.equal(result.agentCapabilities.loadSession, true)
  assert.deepEqual(result.authMethods, [])
  assert.equal(result.agentInfo.name, 'Hermes Alternative')
  // Not offered, so no client will call them and get an error mid-run.
  assert.equal(result.agentCapabilities.sessionCapabilities, undefined)
})

test('a prompt streams the reply in the protocol’s chunks, then ends the turn', async (t) => {
  const { client, provider, store } = await setup(t)
  provider.script = { chunks: ['Hello', ' there'] }

  const { sessionId } = await client.request('session/new', { cwd: tempDir(), mcpServers: [] })
  assert.match(sessionId, /^[0-9a-f-]{36}$/)

  const result = await client.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'Say hello' }],
  })
  assert.equal(result.stopReason, 'end_turn')

  const said = client.updates
    .filter((update) => update.sessionUpdate === 'agent_message_chunk')
    .map((update) => update.content.text)
    .join('')
  assert.equal(said, 'Hello there')

  // The session is a real chat on this PC: same id, same words, titled from the prompt.
  const conversation = store.get(sessionId)
  assert.equal(conversation.title, 'Say hello')
  assert.equal(conversation.messages.at(-1).content, 'Hello there')
})

test('a change waits for the phone, and runs when the phone allows it', async (t) => {
  const folder = tempDir()
  const { client, provider, store } = await setup(t)
  client.answerPermissions(() => 'allow-once')
  provider.scripts = [
    { chunks: ['Writing it. '], toolCalls: [{ name: 'write_file', arguments: JSON.stringify({ path: 'note.txt', content: 'from the sofa' }) }] },
    { chunks: ['Done.'] },
  ]

  const { sessionId } = await client.request('session/new', { cwd: folder })
  const result = await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Make a note' }] })
  assert.equal(result.stopReason, 'end_turn')

  assert.equal(client.permissions.length, 1, 'the change was offered to the phone before running')
  const asked = client.permissions[0]
  assert.equal(asked.sessionId, sessionId)
  assert.equal(asked.toolCall.kind, 'edit')
  assert.equal(asked.toolCall.status, 'pending')
  assert.ok(asked.toolCall.content.some((item) => item.type === 'diff' && item.path === 'note.txt'))
  assert.deepEqual(
    asked.options.map((option) => option.kind),
    ['allow_once', 'reject_once'],
  )

  assert.equal(fs.readFileSync(path.join(folder, 'note.txt'), 'utf8'), 'from the sofa')
  const step = store.get(sessionId).messages.at(-1).steps[0]
  assert.equal(step.status, 'done')
  const completed = client.updates.filter((update) => update.sessionUpdate === 'tool_call_update' && update.status === 'completed')
  assert.equal(completed.length, 1)
})

test('a refusal keeps the file untouched and lets the turn finish', async (t) => {
  const folder = tempDir()
  const { client, provider } = await setup(t)
  client.answerPermissions(() => 'reject-once')
  provider.scripts = [
    { chunks: ['Trying. '], toolCalls: [{ name: 'write_file', arguments: JSON.stringify({ path: 'nope.txt', content: 'x' }) }] },
    { chunks: ['I did not write it.'] },
  ]

  const { sessionId } = await client.request('session/new', { cwd: folder })
  const result = await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Write it' }] })
  assert.equal(result.stopReason, 'end_turn')
  assert.equal(fs.existsSync(path.join(folder, 'nope.txt')), false)
  const failed = client.updates.filter((update) => update.sessionUpdate === 'tool_call_update' && update.status === 'failed')
  assert.equal(failed.length, 1)
})

test('cancelling ends the turn as cancelled', async (t) => {
  const { client, provider } = await setup(t)
  provider.script = { chunks: ['Thinking…'], hang: true }

  const { sessionId } = await client.request('session/new', { cwd: tempDir() })
  const turn = client.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Keep going' }] })
  await new Promise((resolve) => setTimeout(resolve, 120))
  client.notify('session/cancel', { sessionId })

  const frame = await turn
  assert.equal(frame.error, undefined)
  assert.equal(frame.result.stopReason, 'cancelled')
})

test('a reconnecting phone gets its session replayed', async (t) => {
  const { client, provider } = await setup(t)
  provider.script = { chunks: ['All', ' good'] }
  const { sessionId } = await client.request('session/new', { cwd: tempDir() })
  await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'First' }] })

  const replay = await client.request('session/load', { sessionId, cwd: tempDir() })
  assert.equal(replay.sessionId, sessionId)
  const replayed = client.updates.at(-1)
  assert.equal(replayed.sessionUpdate, 'agent_message_chunk')
  assert.ok(client.updates.some((update) => update.sessionUpdate === 'user_message_chunk' && update.content.text === 'First'))
})

test('a session with no model explains itself instead of failing silently', async (t) => {
  const context = await chatSetup(t)
  const { chat, store } = context
  const toAgent = new PassThrough()
  const fromAgent = new PassThrough()
  const agent = new AcpAgent({ store, version: '2.1.1', connection: new RpcConnection(toAgent, fromAgent) })
  agent.attach(chat)
  const client = createClient(fromAgent, toAgent)

  const { sessionId } = await client.request('session/new', { cwd: tempDir() })
  const frame = await client.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Hi' }] })
  assert.match(frame.error.message, /No model is chosen/)
})

test('unknown methods and junk lines do not take the session down', async (t) => {
  const { client } = await setup(t)
  client.raw('this is not json\n')
  client.raw('{"jsonrpc":"2.0"}\n')
  const frame = await client.send('session/list', {})
  assert.equal(frame.error.code, -32601)

  // Still answering properly afterwards.
  const result = await client.request('initialize', { protocolVersion: 1 })
  assert.equal(result.protocolVersion, 1)
})
