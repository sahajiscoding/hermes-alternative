import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { CredentialStore } from '../dist-electron/main/chat/credentials.js'
import { ChatService } from '../dist-electron/main/chat/service.js'
import { ChatStore } from '../dist-electron/main/chat/store.js'

export const GOOD_KEY = 'sk-test-good-1234'
export const OPENAI = { provider: 'openai', id: 'gpt-test' }

export const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-test-'))

/** Stands in for Electron's safeStorage. */
export const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(text).reverse(),
  decryptString: (data) => Buffer.from(data).reverse().toString(),
}

/**
 * A provider that speaks both real wire formats. `script` decides how it
 * answers: text chunks, what it was thinking, tools it asks to use, and
 * behaviour flags. `scripts` hands out one script per request, so a reply
 * that needs several rounds can be scripted from start to end.
 */
async function fakeProvider(t) {
  const provider = {
    requests: [],
    script: { chunks: ['Hello', ' there'] },
    scripts: null,
  }

  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    provider.requests.push({ url: req.url, headers: req.headers, body: body && JSON.parse(body) })

    const key = req.headers['x-api-key'] ?? req.headers.authorization?.replace('Bearer ', '')
    const json = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    // OpenRouter's model list is public, so it can't be used to check a key.
    if (req.url === '/openrouter.ai/api/v1/models') return json(200, { data: [{ id: 'a/b' }] })
    if (key !== GOOD_KEY) return json(401, { error: { message: 'Incorrect API key provided' } })
    if (req.url.includes('/models')) return json(200, { data: provider.models ?? [{ id: 'gpt-test', created: 1 }] })

    const script = provider.scripts?.length ? provider.scripts.shift() : provider.script
    const { chunks, thoughts, toolCalls, hang, errorAfter, status, finish, usage } = script
    if (status) return json(status, { error: { message: 'scripted failure' } })

    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const anthropic = req.url.endsWith('/messages')
    const events = buildEvents(anthropic, { chunks, thoughts, toolCalls, usage })
    // Send in 7-byte pieces, so lines and multi-byte characters get split.
    const bytes = Buffer.from(events.join(''))
    for (let i = 0; i < bytes.length; i += 7) {
      res.write(bytes.subarray(i, i + 7))
      if (i % 70 === 0) await new Promise((resolve) => setTimeout(resolve, 1))
    }
    if (hang) return
    if (errorAfter) res.write(`data: ${JSON.stringify({ type: 'error', error: { message: errorAfter } })}\n\n`)
    if (anthropic) {
      const delta = { type: 'message_delta', delta: { stop_reason: finish ?? 'end_turn' } }
      if (usage) delta.usage = { output_tokens: usage.output }
      res.write(`data: ${JSON.stringify(delta)}\n\n`)
    } else {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish ?? 'stop' }] })}\n\ndata: [DONE]\n\n`)
    }
    res.end()
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  /** Sends every provider's traffic here, keeping the host in the path. */
  provider.fetch = (url, init) => {
    const { host, pathname, search } = new URL(url)
    return fetch(`http://127.0.0.1:${port}/${host}${pathname}${search}`, init)
  }
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return provider
}

const line = (payload) => `data: ${JSON.stringify(payload)}\n\n`
const block = (payload) => `event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`

/** Turns one script into the bytes a real provider would stream. */
function buildEvents(anthropic, { chunks = [], thoughts = [], toolCalls = [], usage = null }) {
  const events = []
  if (anthropic) {
    if (usage) events.push(block({ type: 'message_start', message: { usage: { input_tokens: usage.input } } }))
    if (thoughts.length) {
      events.push(block({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }))
      for (const text of thoughts) events.push(block({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: text } }))
      events.push(block({ type: 'content_block_stop', index: 0 }))
    }
    for (const text of chunks) events.push(block({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }))
    toolCalls.forEach((call, index) => {
      const at = index + 1
      events.push(block({ type: 'content_block_start', index: at, content_block: { type: 'tool_use', id: `toolu_${index}`, name: call.name } }))
      events.push(block({ type: 'content_block_delta', index: at, delta: { type: 'input_json_delta', partial_json: call.arguments } }))
      events.push(block({ type: 'content_block_stop', index: at }))
    })
  } else {
    for (const text of thoughts) events.push(line({ choices: [{ delta: { reasoning_content: text } }] }))
    for (const text of chunks) events.push(line({ choices: [{ delta: { content: text } }] }))
    if (usage) events.push(line({ choices: [], usage: { prompt_tokens: usage.input, completion_tokens: usage.output } }))
    // Arguments arrive in pieces, and never say which call they belong to by themselves.
    toolCalls.forEach((call, index) => {
      const middle = Math.ceil(call.arguments.length / 2)
      events.push(line({ choices: [{ delta: { tool_calls: [{ index, id: `call_${index}`, function: { name: call.name, arguments: call.arguments.slice(0, middle) } }] } }] }))
      events.push(line({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: call.arguments.slice(middle) } }] } }] }))
    })
  }
  return events
}

export async function chatSetup(t, { fetcher, browser, screen, desktop } = {}) {
  const dataDir = tempDir()
  const provider = await fakeProvider(t)
  const events = []
  const listeners = new Set()
  const emit = (event) => {
    events.push(structuredClone(event))
    for (const listener of listeners) listener(event)
  }
  const store = new ChatStore(dataDir)
  const chat = new ChatService(store, new CredentialStore(dataDir, cipher), emit, fetcher ?? provider.fetch, browser ?? null, screen ?? null, desktop ?? null)

  /** Resolves with the conversation once its reply has finished. */
  const finished = (id) =>
    new Promise((resolve) => {
      const check = () => {
        const conversation = store.get(id)
        if (conversation && !conversation.busy) {
          listeners.delete(check)
          resolve(structuredClone(conversation))
        }
      }
      listeners.add(check)
      check()
    })
  return { chat, store, provider, events, dataDir, finished, listeners }
}
