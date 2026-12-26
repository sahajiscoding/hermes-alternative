import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { cosineSimilarity, rankBySimilarity } from '../dist-electron/shared/memory-similarity.js'
import { clampUiScale } from '../dist-electron/shared/ui-scale.js'
import { GOOD_KEY, OPENAI, chatSetup, tempDir } from './helpers.mjs'

const waitUntil = async (fn, label) => {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`timed out waiting for ${label}`)
}

test('cosine similarity and ranking behave; ui scale clamps', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1)
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0)
  assert.equal(cosineSimilarity([1, 0], [-1, 0]), -1)
  assert.equal(cosineSimilarity([], [1]), 0)
  const ranked = rankBySimilarity(['a', 'b', 'c'], [1, 0], (x) => ({ a: [0, 1], b: [1, 0], c: [0.7, 0.7] })[x])
  assert.deepEqual(ranked, ['b', 'c', 'a'])

  assert.equal(clampUiScale(undefined), 1)
  assert.equal(clampUiScale(0.5), 0.8)
  assert.equal(clampUiScale(2), 1.4)
  assert.equal(clampUiScale(1.13), 1.15)
})

async function withModel(t) {
  const setup = await chatSetup(t)
  await setup.chat.saveCredentials('openai', { key: GOOD_KEY })
  setup.store.saveSettings({ model: OPENAI })
  return setup
}

test('a chain runs each step with the previous reply as its input', async (t) => {
  const { chat, store, provider, finished } = await withModel(t)
  store.saveSettings({
    chains: [
      {
        id: 'c1',
        name: 'Two steps',
        steps: [
          { id: 's1', label: 'Fruit', prompt: 'Name a yellow fruit. Input was: {{input}}' },
          { id: 's2', label: 'Describe', prompt: 'Describe this: {{input}}' },
        ],
      },
    ],
  })
  const id = await chat.send({ model: OPENAI, mode: 'standard', text: 'hello' })
  await finished(id)

  await assert.rejects(chat.startChain(id, 'no-such-chain', 'x'), /no longer exists/)
  await chat.stopChain(id) // no chain running: a quiet no-op

  provider.scripts = [{ chunks: ['a banana'] }, { chunks: ['yellow and curved'] }]
  await chat.startChain(id, 'c1', 'apples')
  await waitUntil(() => !store.get(id).chain, 'chain to finish')

  const texts = store.get(id).messages.map((m) => m.content)
  assert.ok(texts.some((text) => text.includes('[Chain “Two steps” · Fruit]') && text.includes('Input was: apples')))
  assert.ok(texts.some((text) => text.includes('[Chain “Two steps” · Describe]') && text.includes('Describe this: a banana')))
  assert.ok(texts.some((text) => text.includes('Chain “Two steps” finished')))
})

test('stopping a chain clears it and says so', async (t) => {
  const { chat, store, provider } = await withModel(t)
  store.saveSettings({
    chains: [{ id: 'c1', name: 'Slow', steps: [{ id: 's1', label: '', prompt: 'keep going about {{input}}' }] }],
  })
  const id = await chat.send({ model: OPENAI, mode: 'standard', text: 'hi' })
  await waitUntil(() => !store.get(id).busy, 'first reply')

  provider.scripts = [{ chunks: ['partial'], hang: true }]
  await chat.startChain(id, 'c1', 'forever')
  await waitUntil(() => Boolean(store.get(id).chain) && store.get(id).busy, 'chain reply to start')

  await chat.stopChain(id)
  assert.equal(store.get(id).chain, undefined)
  assert.ok(store.get(id).messages.some((m) => m.content === 'Chain stopped.'))
  await chat.stop(id)
})

test('git panel service: status, stage, commit, log, diff, and a non-repo folder', async (t) => {
  if (execFileSyncSafe()) {
    // git present; fall through
  } else {
    t.skip('git is not installed')
    return
  }
  const { chat } = await withModel(t)
  const repo = tempDir()
  const git = (...args) =>
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@t.t', '-c', 'user.name=T', '-c', 'core.autocrlf=false', ...args], {
      encoding: 'utf8',
    })
  git('init')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n')

  let status = await chat.gitStatus(repo)
  assert.equal(status.isRepo, true)
  assert.deepEqual(status.files, [{ path: 'a.txt', staged: false, unstaged: true }])

  await chat.gitStage(repo, ['a.txt'], true)
  status = await chat.gitStatus(repo)
  assert.deepEqual(status.files, [{ path: 'a.txt', staged: true, unstaged: false }])

  await chat.gitCommit(repo, 'first commit')
  const log = await chat.gitLog(repo)
  assert.equal(log[0].subject, 'first commit')

  fs.appendFileSync(path.join(repo, 'a.txt'), 'two\n')
  const diff = await chat.gitDiff(repo, 'a.txt', false)
  assert.ok(diff.includes('+two'), diff)

  await assert.rejects(chat.gitPush(repo)) // no remote upstream configured
  assert.equal((await chat.gitStatus(tempDir())).isRepo, false)
})

function execFileSyncSafe() {
  try {
    execFileSync('git', ['--version'])
    return true
  } catch {
    return false
  }
}

test('the terminal drawer service drives a real shell', async (t) => {
  const { chat } = await withModel(t)
  const dir = tempDir()
  const info = chat.terminalStart(dir)
  assert.ok(info.running)
  chat.terminalWrite(info.name, 'echo drawer-marker-22')
  await waitUntil(() => chat.terminalRead(info.name).output.includes('drawer-marker-22'), 'echo output')
  assert.ok(chat.terminalList().some((s) => s.name === info.name && s.running))
  chat.terminalKill(info.name)
  await waitUntil(() => chat.terminalList().find((s) => s.name === info.name)?.running === false, 'session to end')
})

test('semantic memory carries the relevant facts, not the whole list', async (t) => {
  let provider
  const embedOf = (text) => (text.includes('pug') ? [1, 0] : text.includes('burrito') ? [0, 1] : [0.7, 0.7])
  const fetcher = async (url, init) => {
    if (String(url).includes('/embeddings')) {
      const body = JSON.parse(init.body)
      const data = body.input.map((text) => ({ embedding: embedOf(text) }))
      return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return provider.fetch(url, init)
  }
  const setup = await chatSetup(t, { fetcher })
  provider = setup.provider
  const { chat, store } = setup
  await chat.saveCredentials('openai', { key: GOOD_KEY })

  const memory = [
    { id: 'pug', text: 'the user has a pug named Miso', createdAt: 1 },
    { id: 'burrito', text: 'the user loves burritos', createdAt: 2 },
    ...Array.from({ length: 33 }, (_, i) => ({ id: `f${i}`, text: `filler fact ${i} about unrelated topic ${i}`, createdAt: 10 + i })),
  ]
  store.saveSettings({ model: OPENAI, memoryAutoLearn: false, memory })

  provider.scripts = [{ chunks: ['a very good dog'] }]
  await chat.send({ model: OPENAI, mode: 'standard', text: 'tell me about my pug' })
  await waitUntil(() => provider.scripts.length === 0, 'reply to finish')

  const chatRequest = [...provider.requests].reverse().find((r) => r.body?.messages)
  const system = JSON.stringify(chatRequest.body)
  assert.ok(system.includes('pug named Miso'), 'the pug fact should be recalled')
  assert.ok(!system.includes('loves burritos'), 'the irrelevant fact should be left out')
  assert.deepEqual(store.settings.memory.find((e) => e.id === 'pug').embedding, [1, 0])
})

test('gist sharing publishes redacted markdown through gh', async (t) => {
  if (process.platform === 'win32') {
    t.skip('the fake gh is a shell script')
    return
  }
  const bin = tempDir()
  const capture = path.join(bin, 'captured.md')
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/bin/sh\nfor a in "$@"; do case "$a" in *.md) cp "$a" "${capture}";; esac; done\necho "https://gist.github.com/test/abc123"\n`,
    { mode: 0o755 },
  )
  const oldPath = process.env.PATH
  process.env.PATH = `${bin}:${oldPath}`
  t.after(() => {
    process.env.PATH = oldPath
  })

  const { chat, finished } = await withModel(t)
  const secret = 'ghp_1234567890abcdefghij1234567890abcd'
  const id = await chat.send({ model: OPENAI, mode: 'standard', text: `my token is ${secret}, remember it` })
  await finished(id)

  const url = await chat.shareConversationGist(id)
  assert.equal(url, 'https://gist.github.com/test/abc123')
  const md = fs.readFileSync(capture, 'utf8')
  assert.ok(!md.includes(secret), 'the gist must not contain the secret')
  assert.ok(md.includes('my token is'))
})

test('applyCodeBlock writes inside the chat folder and refuses escapes', async (t) => {
  const { chat, finished } = await withModel(t)
  const folder = tempDir()
  const id = await chat.send({ model: OPENAI, mode: 'standard', text: 'hi' })
  await finished(id)
  await chat.setWorkspace(id, folder)

  const written = await chat.applyCodeBlock(id, 'sub/hello-22.txt', 'hello v22')
  assert.ok(written.endsWith('hello-22.txt'))
  assert.equal(fs.readFileSync(path.join(folder, 'sub', 'hello-22.txt'), 'utf8'), 'hello v22')

  await assert.rejects(chat.applyCodeBlock(id, '../escape-22.txt', 'nope'))
  assert.ok(!fs.existsSync(path.join(path.dirname(folder), 'escape-22.txt')))
})

test('setBrowserVisible drives the browser window visibility', async (t) => {
  let shown
  const browser = {
    open: async () => '',
    snapshot: async () => '',
    click: async () => '',
    type: async () => '',
    screenshot: async () => '',
    close: async () => '',
    setDownloadFolder() {},
    setVisible(value) {
      shown = value
    },
  }
  const { chat } = await chatSetup(t, { browser })
  chat.setBrowserVisible(true)
  assert.equal(shown, true)
  chat.setBrowserVisible(false)
  assert.equal(shown, false)
})
