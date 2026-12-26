// Starts the real app and checks that its window shows the chat, connected to the main process.
// Run `npm run build` first. Give it the path of an installed Hermes Alternative.exe to check that instead.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const PORT = 9333
const DEADLINE = Date.now() + 60_000
const installed = process.argv[2]
const command = installed ? [installed] : [(await import('electron')).default, '.']

// Stands in for a model. The second reply never ends, so that it can be stopped.
let replies = 0
const model = http.createServer((request, response) => {
  if (request.url.endsWith('/models')) return response.end(JSON.stringify({ data: [{ id: 'test-model' }] }))
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `Reply number ${++replies}` } }] })}\n\n`)
  if (replies === 1) response.end('data: [DONE]\n\n')
})
await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${model.address().port}/v1`

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-smoke-'))
const app = spawn(command[0], [...command.slice(1), `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`], { stdio: 'inherit' })
app.on('exit', (code) => {
  if (!done) fail(`The app quit early (exit code ${code}).`)
})

let done = false
let pageError = ''
function fail(message) {
  // GitHub shows lines that start like this on the pull request.
  const detail = pageError ? ` Page: ${pageError.replaceAll('%', '').replaceAll('\n', ' ')}` : ''
  console.error(process.env.GITHUB_ACTIONS ? `::error::${message.replaceAll('\n', '%0A')}${detail.replaceAll('\n', '%0A')}` : message + detail)
  done = true
  app.kill()
  process.exit(1)
}

async function until(what, attempt) {
  for (;;) {
    const result = await attempt().catch(() => undefined)
    if (result) return result
    if (Date.now() > DEADLINE) fail(`Timed out waiting for ${what}.`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

const target = await until('the window', async () => {
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  return targets.find(({ type, url }) => type === 'page' && url.endsWith('index.html'))
})

const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }))
let id = 0
const evaluate = (expression) =>
  new Promise((resolve, reject) => {
    const call = ++id
    const onMessage = ({ data }) => {
      const message = JSON.parse(data)
      if (message.id !== call) return
      socket.removeEventListener('message', onMessage)
      const problem = message.result?.exceptionDetails ?? message.error
      if (problem) reject(new Error(JSON.stringify(problem)))
      else resolve(message.result.result.value)
    }
    socket.addEventListener('message', onMessage)
    socket.send(JSON.stringify({ id: call, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
  })
// Remember the first page error, so a renderer crash says what it was.
socket.addEventListener('message', ({ data }) => {
  try {
    const message = JSON.parse(data)
    if (message.method === 'Runtime.exceptionThrown') {
      pageError = JSON.stringify(message.params.exceptionDetails?.exception?.description ?? message.params).slice(0, 400)
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      pageError = `${pageError} | ${JSON.stringify(message.params.args).slice(0, 300)}`.slice(0, 500)
    }
  } catch {}
})
socket.send(JSON.stringify({ id: 0, method: 'Runtime.enable', params: {} }))

try {
  const text = await until('the chat to appear', async () => {
    const running = await evaluate('document.body.innerText').catch(() => undefined)
    if (running?.includes('Connect a model')) return running
    const html = await evaluate('document.body.innerHTML.slice(0, 400)').catch(() => '')
    if (html) pageError = `${pageError} HTML: ${html}`.slice(0, 700)
    return undefined
  })
  assert.match(text, /Connect a model to start chatting/)
  const state = await evaluate('window.hermes.getState()')
  assert.equal(state.surface, 'desktop')
  assert.equal(state.update.currentVersion, JSON.parse(fs.readFileSync('package.json', 'utf8')).version)
  if (process.platform === 'win32') {
    // The window has no title bar of its own, so the page must leave room for Windows' buttons.
    const bar = await evaluate(`(() => {
      const header = document.querySelector('header')
      return {
        height: header.offsetHeight,
        room: parseFloat(getComputedStyle(header).paddingRight),
        buttons: innerWidth - navigator.windowControlsOverlay.getTitlebarAreaRect().right,
      }
    })()`)
    assert.ok(bar.buttons > 0, 'Windows’ own buttons are missing')
    assert.ok(bar.room >= bar.buttons, `The top bar runs under Windows’ buttons: ${JSON.stringify(bar)}`)
    assert.equal(bar.height, 44)
  }
  await evaluate("window.hermes.updateSettings({ theme: 'light' })")
  await until('a settings change to reach the window', () => evaluate("document.documentElement.dataset.theme === 'light'"))

  const provider = await evaluate(`window.hermes.saveCredentials('custom', { key: 'secret', baseUrl: '${baseUrl}' })`)
  assert.equal(provider.connected, true)
  const options = "{ model: { provider: 'custom', id: 'test-model' }, mode: 'standard' }"
  const chat = await evaluate(`window.hermes.send({ text: 'Hello', ...${options} })`)
  const answer = () => evaluate(`window.hermes.getConversation('${chat}').then(({ busy, messages }) => ({ busy, ...messages.at(-1) }))`)
  const first = await until('a reply', async () => { const reply = await answer(); return !reply.busy && reply })
  assert.equal(first.error, undefined)
  assert.equal(first.content, 'Reply number 1')

  await evaluate(`window.hermes.regenerate('${chat}', ${options})`)
  await until('the second reply to start', async () => (await answer()).content)
  await evaluate(`window.hermes.stop('${chat}')`)
  const second = await until('the reply to stop', async () => { const reply = await answer(); return !reply.busy && reply })
  assert.equal(second.content, 'Reply number 2')
  assert.equal(second.cutOff, 'stopped')
  assert.ok(!fs.readFileSync(path.join(profile, 'data', 'credentials.json'), 'utf8').includes('secret'))

  console.log(`${installed ? 'The installed app' : 'The app'} opened, answered a message, stopped a reply and stored its key encrypted.`)
} catch (error) {
  fail(error.message)
}
done = true
app.kill()
process.exit(0)
