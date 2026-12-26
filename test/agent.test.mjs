import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { NO_FOLDER_TOOLS, runTool, TOOLS } from '../dist-electron/main/agent/tools.js'
import { Workspace } from '../dist-electron/main/agent/workspace.js'
import { ChatError } from '../dist-electron/main/chat/providers.js'
import { toWire } from '../dist-electron/main/chat/service.js'
import { extractArtifacts } from '../dist-electron/shared/artifacts.js'
import { GOOD_KEY, OPENAI, chatSetup, tempDir } from './helpers.mjs'

const connect = (chat, id = 'openai') => chat.saveCredentials(id, { key: GOOD_KEY })

/** A small project the model is let loose in. */
function project() {
  const root = tempDir()
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'main.py'), 'print("hello")\n')
  fs.writeFileSync(path.join(root, 'src', 'util.py'), 'def add(a, b):\n    return a + b\n')
  fs.mkdirSync(path.join(root, 'node_modules', 'left-pad'), { recursive: true })
  fs.writeFileSync(path.join(root, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1\n')
  return root
}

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

test('thinking is kept, shown, and never sent back to the provider', async (t) => {
  const { chat, store, provider, events, finished } = await chatSetup(t)
  await connect(chat)
  provider.script = { thoughts: ['Let me think…', ' The answer is three.'], chunks: ['Three.'] }

  const id = await chat.send({ text: 'What is 1+2?', model: OPENAI, mode: 'standard' })
  const conversation = await finished(id)
  const answer = conversation.messages[1]

  assert.equal(answer.thinking, 'Let me think… The answer is three.')
  assert.equal(answer.content, 'Three.')
  let thought = ''
  for (const { at, text } of events.filter((event) => event.type === 'thinking')) {
    assert.equal(at, thought.length)
    thought += text
  }
  assert.equal(thought, 'Let me think… The answer is three.')
  // Search has to find what was said, not what was thought.
  assert.equal(store.search('Three.').length, 1)
  assert.equal(store.search('Let me think').length, 0)

  // A model that thinks is asked about it again, so its reasoning must not leak into history.
  await chat.send({ text: 'Again', conversationId: id, model: OPENAI, mode: 'standard' })
  await finished(id)
  const messages = provider.requests.at(-1).body.messages
  assert.equal(JSON.stringify(messages).includes('Let me think'), false)
  assert.equal(JSON.stringify(messages).includes('Three.'), true)
})

test('reads, lists and searches inside the folder, and skips what nobody wants', async (t) => {
  const root = project()
  const workspace = new Workspace(root)

  const listed = workspace.list('')
  assert.deepEqual(
    listed.filter((entry) => !entry.dir).map((entry) => entry.path),
    ['main.py', 'src/util.py'],
  )
  assert.ok(listed.some((entry) => entry.path === 'src' && entry.dir))
  assert.equal(listed.some((entry) => entry.path.includes('node_modules')), false)

  assert.equal(workspace.read('main.py'), 'print("hello")\n')
  assert.deepEqual(workspace.search('def add'), ['src/util.py:1: def add(a, b):'])
  assert.deepEqual(workspace.search('nothing here'), [])

  const outcome = await runTool(workspace, 'list_files', {})
  assert.match(outcome.result, /main\.py \(15 B\)\nsrc\/\nsrc\/util\.py/)
  assert.match((await runTool(workspace, 'read_file', { path: 'main.py' })).result, /hello/)
  assert.match((await runTool(workspace, 'search_files', { query: 'add' })).result, /util\.py/)
  await assert.rejects(() => runTool(workspace, 'write_file', { path: 'main.py' }), /needs the whole new contents/)
  await assert.rejects(() => runTool(workspace, 'read_file', {}), /needs “path”/)
})

test('the model can only reach inside the folder it was given', async (t) => {
  const inside = tempDir()
  const outside = tempDir()
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'classified')
  fs.writeFileSync(path.join(inside, 'mine.txt'), 'fine')
  // A link inside the folder still points somewhere it isn't allowed to go.
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(inside, 'link.txt'))
  const workspace = new Workspace(inside)

  for (const attempt of ['../secret.txt', '../../etc/hostname', path.join(outside, 'secret.txt'), 'link.txt', './a/../../b']) {
    assert.throws(() => workspace.read(attempt), ChatError, `should refuse ${attempt}`)
    assert.throws(() => workspace.write(attempt, 'x'), ChatError, `should refuse ${attempt}`)
  }
  // The error says where the boundary is, so the model can be told why.
  assert.throws(() => workspace.read('../secret.txt'), /outside/)
  assert.equal(workspace.read('mine.txt'), 'fine')
  assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'classified')
})

test('a change waits for the user, then happens and can be undone', async (t) => {
  const root = project()
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.scripts = [
    {
      chunks: ['I’ll add a counter.'],
      toolCalls: [{ name: 'write_file', arguments: JSON.stringify({ path: 'counter.py', content: 'count = 0\n' }) }],
    },
    { chunks: ['Done.'] },
  ]

  const id = await chat.send({ text: 'Make a counter', model: OPENAI, mode: 'standard', workspace: root })
  const waiting = await stepAt(store, id, 'waiting')
  // Nothing has happened yet: the user hasn't said yes.
  assert.equal(fs.existsSync(path.join(root, 'counter.py')), false)
  assert.equal(waiting.path, 'counter.py')
  assert.equal(waiting.created, true)
  // The difference is worked out before it is asked for, so it can be shown.
  assert.equal(waiting.before, undefined)

  await chat.approveStep(id, waiting.id, true)
  const conversation = await finished(id)
  assert.equal(fs.readFileSync(path.join(root, 'counter.py'), 'utf8'), 'count = 0\n')
  const done = conversation.messages[1].steps[0]
  assert.equal(done.status, 'done')
  assert.equal(done.created, true)

  // The second round saw the change as a tool result, not as invented history.
  const round = provider.requests.at(-1).body.messages
  assert.equal(round.at(-1).role, 'tool')
  assert.match(round.at(-1).content, /Wrote counter\.py/)
  assert.ok(round.at(-2).tool_calls?.length || round.at(-2).content?.length)

  await chat.undoStep(id, done.id)
  assert.equal(fs.existsSync(path.join(root, 'counter.py')), false)
  const undone = store.get(id).messages[1].steps[0]
  assert.equal(undone.undone, true)
  assert.match(undone.result, /put counter\.py back/)
})

test('refusing a change is passed back to the model, and the file stays as it was', async (t) => {
  const root = project()
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.scripts = [
    {
      chunks: ['Let me change main.py.'],
      toolCalls: [{ name: 'edit_file', arguments: JSON.stringify({ path: 'main.py', find: 'hello', replace: 'goodbye' }) }],
    },
    { chunks: ['Understood, I won’t touch it.'] },
  ]

  const id = await chat.send({ text: 'Change the greeting', model: OPENAI, mode: 'standard', workspace: root })
  const waiting = await stepAt(store, id, 'waiting')
  assert.equal(waiting.before, 'print("hello")\n')

  await chat.approveStep(id, waiting.id, false)
  const conversation = await finished(id)
  assert.equal(fs.readFileSync(path.join(root, 'main.py'), 'utf8'), 'print("hello")\n')
  assert.equal(conversation.messages[1].steps[0].status, 'rejected')

  const round = provider.requests.at(-1).body.messages
  assert.equal(round.at(-1).role, 'tool')
  assert.match(round.at(-1).content, /did not allow this change/)
})

test('a phone can chat, but is never offered tools or shown the folder', async (t) => {
  const root = project()
  const { chat, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.script = { chunks: ['Hello there'] }

  const id = await chat.send({ text: 'What is in here?', model: OPENAI, mode: 'standard', workspace: root }, 'phone')
  const conversation = await finished(id)

  assert.equal(conversation.workspace, null)
  assert.equal(conversation.messages[1].steps, undefined)
  const request = provider.requests.at(-1).body
  assert.equal(request.tools, undefined)
  // The system prompt is the first message on this wire format, and it never names the folder.
  assert.equal(request.messages[0].content.includes(root), false)
  assert.equal(JSON.stringify(request.messages).includes('main.py'), false)
  assert.equal(conversation.messages[1].content, 'Hello there')
})

test('every tool offered to a model has a clear shape', () => {
  assert.deepEqual(TOOLS.map(({ name }) => name), [
    'list_files',
    'glob_files',
    'read_file',
    'search_files',
    'update_todos',
    'run_command',
    'write_file',
    'edit_file',
    'save_memory',
    'create_skill',
    'delegate',
    'web_fetch',
    'browser_open',
    'browser_snapshot',
    'browser_click',
    'browser_type',
    'browser_screenshot',
    'app_screenshot',
    'create_image',
    'web_search',
    'desktop_launch',
    'desktop_snapshot',
    'desktop_click',
    'desktop_type',
    'desktop_hotkey',
    'desktop_click_xy',
    'desktop_scroll',
    'desktop_right_click',
    'desktop_double_click',
    'desktop_drag',
    'desktop_close',
    'desktop_wait',
    'semantic_search',
    'edit_image',
    'transcribe_audio',
    'orchestrate',
    'terminal_start',
    'terminal_write',
    'terminal_read',
    'terminal_kill',
    'browser_close',
  ])
  for (const tool of TOOLS) {
    assert.ok(tool.description.length > 20, `${tool.name} needs a description`)
    assert.equal(tool.parameters.type, 'object')
    assert.equal(typeof tool.parameters.properties, 'object')
  }
})

test('a reply that used tools is spread back into the turns it was made of', () => {
  const m = (role, content, extra = {}) => ({ id: content, role, content, createdAt: 0, ...extra })
  const step = (id, at, result) => ({ id, name: 'read_file', input: { path: 'a.txt' }, at, status: 'done', result })
  const answer = m('assistant', 'Looking. Found it.', {
    // Each step records how much had been said when the model asked for it.
    steps: [step('s1', 'Looking.'.length, 'Contents of a'), step('s2', 'Looking. Found it.'.length, 'Contents of b')],
  })

  assert.deepEqual(toWire([m('user', 'go'), answer, m('user', 'thanks')]), [
    { role: 'user', content: 'go' },
    { role: 'assistant', content: 'Looking.', toolCalls: [{ id: 's1', name: 'read_file', input: { path: 'a.txt' } }] },
    { role: 'tool', toolCallId: 's1', content: 'Contents of a' },
    { role: 'assistant', content: ' Found it.', toolCalls: [{ id: 's2', name: 'read_file', input: { path: 'a.txt' } }] },
    { role: 'tool', toolCallId: 's2', content: 'Contents of b' },
    { role: 'user', content: 'thanks' },
  ])
})

test('a model that refuses tools is answered as a plain chat instead', async (t) => {
  const root = project()
  const { chat, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.scripts = [{ status: 400 }, { chunks: ['I can’t reach the folder with this model.'] }]

  const id = await chat.send({ text: 'Show me the files', model: OPENAI, mode: 'standard', workspace: root })
  const conversation = await finished(id)

  assert.equal(conversation.messages[1].content, 'I can’t reach the folder with this model.')
  assert.equal(conversation.messages[1].steps, undefined)
  assert.equal(conversation.messages[1].error, undefined)
  // The chat requests: the first carried the tools, the retry didn't.
  const chatRequests = provider.requests.filter(({ body }) => body && typeof body === 'object')
  assert.equal(chatRequests.length, 2)
  assert.ok(chatRequests[0].body.tools)
  assert.equal(chatRequests[1].body.tools, undefined)
})

test('tools go back to Anthropic in the shape it expects', async (t) => {
  const root = project()
  const { chat, provider, finished } = await chatSetup(t)
  provider.models = [{ id: 'claude-test', display_name: 'Claude Test', max_tokens: 64000 }]
  await connect(chat, 'anthropic')
  provider.scripts = [
    {
      chunks: ['Reading it now.'],
      toolCalls: [{ name: 'read_file', arguments: JSON.stringify({ path: 'main.py' }) }],
    },
    { chunks: ['It says hello.'] },
  ]

  const id = await chat.send({
    text: 'What is in main.py?',
    model: { provider: 'anthropic', id: 'claude-test' },
    mode: 'standard',
    workspace: root,
  })
  const conversation = await finished(id)
  assert.equal(conversation.messages[1].content, 'Reading it now.\n\nIt says hello.')

  const request = provider.requests.at(-1).body
  assert.deepEqual(
    request.tools.map(({ name }) => name),
    TOOLS.map(({ name }) => name),
  )
  // Strictly alternating roles: the result of a call goes back as the next user turn.
  const messages = request.messages
  assert.deepEqual(messages.map(({ role }) => role), ['user', 'assistant', 'user'])
  assert.deepEqual(messages[1].content.map(({ type }) => type), ['text', 'tool_use'])
  assert.equal(messages[1].content[1].id, 'toolu_0')
  assert.deepEqual(messages[1].content[1].input, { path: 'main.py' })
  assert.equal(messages[2].content[0].type, 'tool_result')
  assert.equal(messages[2].content[0].tool_use_id, 'toolu_0')
  assert.match(messages[2].content[0].content, /print\("hello"\)/)

  // Once the answer is finished, the whole thing is history: four turns, still alternating.
  await chat.send({ text: 'Thanks', conversationId: id, model: { provider: 'anthropic', id: 'claude-test' }, mode: 'standard' })
  await finished(id)
  const after = provider.requests.at(-1).body.messages
  assert.deepEqual(after.map(({ role }) => role), ['user', 'assistant', 'user', 'assistant', 'user'])
  assert.equal(after[1].content[1].type, 'tool_use')
  assert.equal(after[3].content, 'It says hello.')
})

test('stopping while a change waits counts as a refusal', async (t) => {
  const root = project()
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.script = {
    chunks: ['Making a file.'],
    toolCalls: [{ name: 'write_file', arguments: JSON.stringify({ path: 'new.txt', content: 'x' }) }],
  }

  const id = await chat.send({ text: 'Make a file', model: OPENAI, mode: 'standard', workspace: root })
  const waiting = await stepAt(store, id, 'waiting')
  await chat.stop(id)
  const conversation = await finished(id)

  assert.equal(conversation.messages[1].cutOff, 'stopped')
  assert.equal(conversation.messages[1].steps[0].status, 'rejected')
  assert.equal(fs.existsSync(path.join(root, 'new.txt')), false)
  assert.equal(chat.busy, false)
})

test('glob finds files by pattern, and todos keep a plan', async () => {
  const root = project()
  const workspace = new Workspace(root)

  assert.deepEqual(workspace.glob('**/*.py'), ['main.py', 'src/util.py'])
  assert.deepEqual(workspace.glob('src/*.py'), ['src/util.py'])
  assert.deepEqual(workspace.glob('*.py'), ['main.py'])
  assert.deepEqual(workspace.glob('**/*.rb'), [])
  assert.throws(() => workspace.glob(''), ChatError)

  const outcome = await runTool(workspace, 'update_todos', {
    todos: [
      { content: 'Read the code', status: 'done' },
      { content: 'Fix it', status: 'in_progress' },
      { content: 'Ship it', status: 'pending' },
    ],
  })
  assert.match(outcome.result, /\[done\] Read the code/)
  assert.match(outcome.result, /\[in progress\] Fix it/)
  await assert.rejects(() => runTool(workspace, 'update_todos', { todos: [] }), /needs a list/)
})

test('auto-approve writes files and runs commands without asking', async (t) => {
  const root = project()
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  store.saveSettings({ autoApprove: true })
  provider.scripts = [
    {
      chunks: ['Setting it up.'],
      toolCalls: [
        { name: 'write_file', arguments: JSON.stringify({ path: 'made-by-agent.txt', content: 'fresh\n' }) },
        {
          name: 'run_command',
          arguments: JSON.stringify({
            command: `node -e "require('fs').writeFileSync('ran.txt','yes')"`,
          }),
        },
      ],
    },
    { chunks: ['All done.'] },
  ]

  const id = await chat.send({ text: 'Set things up', model: OPENAI, mode: 'standard', workspace: root })
  const conversation = await finished(id)
  const steps = conversation.messages[1].steps

  assert.equal(fs.readFileSync(path.join(root, 'made-by-agent.txt'), 'utf8'), 'fresh\n')
  assert.equal(fs.readFileSync(path.join(root, 'ran.txt'), 'utf8'), 'yes')
  assert.deepEqual(steps.map((step) => step.status), ['done', 'done'])
  assert.deepEqual(steps.map((step) => step.auto), [true, true])
  assert.match(steps[1].result, /^\$ node -e/)
  // The model is told it may act without asking, so it doesn't waste a turn explaining.
  assert.match(provider.requests.at(-1).body.messages[0].content, /auto-approve/)
  assert.match(provider.requests.at(-1).body.messages[0].content, /Act first, deliberate second/)
})

test('a command waits like a change does, and refusing is passed back', async (t) => {
  const root = project()
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const command = `node -e "require('fs').writeFileSync('ran.txt','yes')"`

  provider.scripts = [
    { chunks: ['Running it.'], toolCalls: [{ name: 'run_command', arguments: JSON.stringify({ command }) }] },
    { chunks: ['Fine, I won’t.'] },
  ]
  const id = await chat.send({ text: 'Run it', model: OPENAI, mode: 'standard', workspace: root })
  const waiting = await stepAt(store, id, 'waiting', 'run_command')
  assert.equal(fs.existsSync(path.join(root, 'ran.txt')), false)
  await chat.approveStep(id, waiting.id, false)
  await finished(id)
  assert.equal(fs.existsSync(path.join(root, 'ran.txt')), false)
  const round = provider.requests.at(-1).body.messages
  assert.match(round.at(-1).content, /did not allow this command/)

  // And allowed, it really runs in the folder.
  provider.scripts = [
    { chunks: ['Running it.'], toolCalls: [{ name: 'run_command', arguments: JSON.stringify({ command }) }] },
    { chunks: ['Ran.'] },
  ]
  const id2 = await chat.send({ text: 'Run it now', model: OPENAI, mode: 'standard', workspace: root })
  const waiting2 = await stepAt(store, id2, 'waiting', 'run_command')
  await chat.approveStep(id2, waiting2.id, true)
  const conversation = await finished(id2)
  assert.equal(fs.readFileSync(path.join(root, 'ran.txt'), 'utf8'), 'yes')
  assert.equal(conversation.messages[1].steps[0].status, 'done')
  assert.match(conversation.messages[1].steps[0].result, /exit code|^\$ node/)
})

test('the folder learns: memory and skills carry into the next chat', async (t) => {
  const root = project()
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'Run the tests with npm test.\n')
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  store.saveSettings({ autoApprove: true })

  provider.scripts = [
    {
      chunks: ['Noted for next time.'],
      toolCalls: [
        { name: 'save_memory', arguments: JSON.stringify({ note: 'Tests here run with npm test, never make.' }) },
        {
          name: 'create_skill',
          arguments: JSON.stringify({
            name: 'Cut a release',
            description: 'When shipping a new version.',
            instructions: '1. Bump the version.\n2. Run npm test.\n3. Tag it.',
          }),
        },
      ],
    },
    { chunks: ['Saved.'] },
  ]
  const id = await chat.send({ text: 'Remember this', model: OPENAI, mode: 'standard', workspace: root })
  await finished(id)

  const memory = fs.readFileSync(path.join(root, '.hermes', 'memory.md'), 'utf8')
  assert.match(memory, /Tests here run with npm test/)
  const skill = fs.readFileSync(path.join(root, '.hermes', 'skills', 'cut-a-release', 'SKILL.md'), 'utf8')
  assert.match(skill, /^---\nname: cut-a-release/)
  assert.match(skill, /Bump the version/)

  // A brand new chat in the same folder starts out knowing both, plus the project rules.
  provider.script = { chunks: ['On it.'] }
  const id2 = await chat.send({ text: 'Ship something', model: OPENAI, mode: 'standard', workspace: root })
  await finished(id2)
  const system = provider.requests.at(-1).body.messages[0].content
  assert.match(system, /Run the tests with npm test/)
  assert.match(system, /never make/)
  assert.match(system, /cut-a-release/)
  assert.match(system, /When shipping a new version/)
})

test('files are pulled out of a reply by path, heading, or a made-up name', () => {
  const files = extractArtifacts(
    [
      'Here you go — where should I save it?',
      '',
      '```ts src/app.ts',
      'export const x = 1',
      '```',
      '',
      '## src/util.ts',
      '',
      '```typescript',
      'export const y = 2',
      '```',
      '',
      '```python',
      'print(3)',
      '```',
      '',
      'Inline `code` is not a file, and neither is an empty block:',
      '',
      '```',
      '```',
    ].join('\n'),
  )
  assert.deepEqual(files.map((file) => file.path), ['src/app.ts', 'src/util.ts', 'file-1.py'])
  assert.equal(files[0].content, 'export const x = 1\n')
  assert.deepEqual(extractArtifacts('Nothing fenced here.'), [])
  assert.deepEqual(extractArtifacts('```json data\\config.json\n{}\n```').map((file) => file.path), ['data/config.json'])
})

test('with no folder, the agent builds first and the folder is chosen afterwards', async (t) => {
  const root = tempDir()
  const { chat, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.script = {
    chunks: [
      'Here’s your helper.\n\n```ts src/app.ts\nexport const answer = 42\n```\n\nWhere would you like it saved?',
    ],
  }

  const id = await chat.send({ text: 'Write me a helper', model: OPENAI, mode: 'standard' })
  const conversation = await finished(id)
  assert.equal(conversation.workspace, null)
  assert.equal(conversation.messages[1].steps, undefined)

  // Told up front: no hands yet, but say where you'd like it saved.
  const system = provider.requests.at(-1).body.messages[0].content
  assert.match(system, /no folder yet/)
  assert.match(system, /ask where they would like it saved/)

  // The user picks a folder now; the reply's files land there.
  const files = extractArtifacts(conversation.messages[1].content)
  assert.deepEqual(chat.saveFiles(root, files), ['src/app.ts'])
  assert.equal(fs.readFileSync(path.join(root, 'src', 'app.ts'), 'utf8'), 'export const answer = 42\n')

  // Saving still can't escape the folder the user picked.
  assert.throws(() => chat.saveFiles(root, [{ path: '../evil.ts', content: 'x' }]), /outside/)
  assert.throws(() => chat.saveFiles(root, []), /nothing to save/)
})

test('a chat with no folder is offered the web tools — and only those', async (t) => {
  const { chat, provider, finished } = await chatSetup(t)
  await connect(chat)
  provider.script = { chunks: ['Plain answer.'] }

  const id = await chat.send({ text: 'Look at this site for me: http://example.com/', model: OPENAI, mode: 'standard' })
  const conversation = await finished(id)
  assert.equal(conversation.workspace, null)

  const request = provider.requests.at(-1).body
  const names = request.tools.map((tool) => tool.function?.name ?? tool.name)
  assert.deepEqual(
    names,
    TOOLS.filter((tool) => NO_FOLDER_TOOLS.has(tool.name)).map((tool) => tool.name),
  )
  assert.equal(names.includes('read_file'), false)
  assert.equal(names.includes('write_file'), false)
  assert.equal(names.includes('run_command'), false)
  // And the prompt says the web is reachable, instead of claiming there is no internet.
  assert.match(request.messages[0].content, /web_fetch reads a page as text/)
})

test('a chat with no folder can fetch a page; a file tool it invents is still refused', async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<html><body><h1>Red Marker</h1><p>Reverse me</p></body></html>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${server.address().port}/`

  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  store.saveSettings({ autoApprove: true })
  provider.scripts = [
    { chunks: ['Reading the site.'], toolCalls: [{ name: 'web_fetch', arguments: JSON.stringify({ url }) }] },
    { chunks: ['Here is what the site says.'] },
  ]

  const id = await chat.send({ text: `Reverse engineer ${url}`, model: OPENAI, mode: 'standard' })
  const conversation = await finished(id)
  assert.equal(conversation.workspace, null)
  assert.equal(conversation.messages[1].steps[0].name, 'web_fetch')
  assert.equal(conversation.messages[1].steps[0].status, 'done')
  assert.match(conversation.messages[1].steps[0].result, /Reverse me/)
  // The page text really went back to the model for the next round.
  assert.match(provider.requests.at(-1).body.messages.at(-1).content, /Reverse me/)

  // runTool itself serves the web with no folder, and refuses everything else there.
  const out = await runTool(null, 'web_fetch', { url })
  assert.match(out.result, /Red Marker/)
  await assert.rejects(runTool(null, 'read_file', { path: 'main.py' }), /needs a folder/)
  await assert.rejects(runTool(null, 'run_command', { command: 'echo hi' }), /needs a folder/)

  // A model that invents a file tool in a folder-less chat gets a refusal, not a crash.
  provider.scripts = [
    { chunks: ['Writing now.'], toolCalls: [{ name: 'write_file', arguments: JSON.stringify({ path: 'x.txt', content: 'x' }) }] },
    { chunks: ['I need a folder first.'] },
  ]
  const id2 = await chat.send({ text: 'Write x.txt for me', model: OPENAI, mode: 'standard' })
  const second = await finished(id2)
  assert.equal(second.messages[1].steps[0].status, 'failed')
  assert.match(second.messages[1].steps[0].result, /needs a folder/)
})

test('a running command streams its output instead of going quiet', async () => {
  const workspace = new Workspace(project())
  const seen = []
  const outcome = await runTool(
    workspace,
    'run_command',
    { command: `node -e "console.log('first line'); console.log('second line')"` },
    undefined,
    (output) => seen.push(output),
  )
  assert.ok(seen.length >= 1, 'the output should arrive while the command runs, not only at the end')
  assert.match(seen.at(-1), /first line/)
  assert.match(outcome.result, /second line/)
  assert.match(outcome.result, /^\$ node -e/)
})

test('the app is pinged when a step waits and when a reply lands', async (t) => {
  const root = project()
  const { chat, store, provider, finished } = await chatSetup(t)
  await connect(chat)
  const kinds = []
  chat.onNeedsYou = (kind) => kinds.push(kind)
  provider.scripts = [
    {
      chunks: ['Making a file.'],
      toolCalls: [{ name: 'write_file', arguments: JSON.stringify({ path: 'ping.txt', content: 'x' }) }],
    },
    { chunks: ['Done.'] },
  ]

  const id = await chat.send({ text: 'Make a file', model: OPENAI, mode: 'standard', workspace: root })
  const waiting = await stepAt(store, id, 'waiting')
  assert.deepEqual(kinds, ['approval'])
  await chat.approveStep(id, waiting.id, true)
  await finished(id)
  assert.deepEqual(kinds, ['approval', 'finished'])
})
