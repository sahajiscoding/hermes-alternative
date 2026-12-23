import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { CHAT_METHODS, DESKTOP_METHODS } from '../dist-electron/shared/types.js'

// Electron runs a sandboxed preload as a plain script with a small `require`.
// If this file stops loading that way, the app opens without its bridge.
test('the preload script loads as CommonJS and exposes every call', async () => {
  const source = fs.readFileSync(new URL('../dist-electron/preload/preload.cjs', import.meta.url), 'utf8')
  const exposed = {}
  const replies = { stop: { value: 'done' }, send: { error: 'nope' } }
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
    ipcRenderer: { invoke: async (_channel, method) => replies[method], on() {}, removeListener() {} },
  }
  const require = (id) => {
    if (id !== 'electron') throw new Error(`module not found: ${id}`)
    return electron
  }
  vm.runInNewContext(source, { require, exports: {}, module: {}, console })

  assert.deepEqual(Object.keys(exposed.hermes).sort(), [...CHAT_METHODS, ...DESKTOP_METHODS, 'subscribe'].sort())
  assert.equal(await exposed.hermes.stop('x'), 'done')
  await assert.rejects(exposed.hermes.send({}), /nope/)
})
