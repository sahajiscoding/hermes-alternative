import assert from 'node:assert/strict'
import test from 'node:test'
import { Updater, isNewer } from '../dist-electron/main/updater.js'

const github = (status, body) => async () => new Response(JSON.stringify(body ?? {}), { status })
const release = (tag) => github(200, { tag_name: tag, html_url: `https://example.test/${tag}`, body: '- Fixed things' })

function setup(fetcher, installer = null) {
  const states = []
  const updater = new Updater('1.1.0', installer, (state) => states.push(state), fetcher)
  return { updater, states }
}

test('compares versions as numbers', () => {
  assert.ok(isNewer('1.10.0', '1.9.9'))
  assert.ok(isNewer('2.0.0', '1.99.99'))
  assert.ok(!isNewer('1.1.0', '1.1.0'))
  assert.ok(!isNewer('1.0.5', '1.1.0'))
})

test('says so when the app is current', async () => {
  const { updater, states } = setup(release('v1.1.0'))
  await updater.check()
  assert.deepEqual(states.map((s) => s.phase), ['checking', 'current'])
  assert.ok(updater.state.checkedAt)
})

test('downloads and installs when this build can update itself', async () => {
  let installed = false
  const { updater, states } = setup(release('v1.2.0'), {
    check: async () => '1.2.0',
    download: async (onProgress) => [0.2, 40.4, 40.6, 100].forEach(onProgress),
    install: () => (installed = true),
  })
  await updater.check()
  assert.equal(updater.state.phase, 'available')
  assert.equal(updater.state.canInstall, true)
  assert.equal(updater.state.notes, '- Fixed things')

  await updater.download()
  assert.deepEqual(states.filter((s) => s.phase === 'downloading').map((s) => s.percent), [0, 40, 100])
  assert.equal(updater.state.phase, 'ready')
  updater.install()
  assert.ok(installed)
})

test('falls back to the download page', async (t) => {
  t.mock.method(console, 'error', () => {})
  const broken = { check: async () => Promise.reject(new Error('Cannot find latest.yml')) }
  for (const installer of [null, broken]) {
    const { updater } = setup(release('v1.2.0'), installer)
    await updater.check()
    assert.equal(updater.state.phase, 'available')
    assert.equal(updater.state.canInstall, false)
    assert.equal(updater.state.releaseUrl, 'https://example.test/v1.2.0')
  }
})

test('a flaky download is retried once, automatically', async () => {
  let attempts = 0
  const { updater } = setup(release('v1.2.0'), {
    check: async () => '1.2.0',
    download: async () => {
      if (++attempts === 1) throw new Error('ECONNRESET')
    },
  })
  await updater.check()
  await updater.download()
  assert.equal(attempts, 2)
  assert.equal(updater.state.phase, 'ready')
})

test('a download that fails twice says why, and can still be retried by hand', async (t) => {
  t.mock.method(console, 'error', () => {})
  let attempts = 0
  let broken = true
  const { updater } = setup(release('v1.2.0'), {
    check: async () => '1.2.0',
    download: async () => {
      attempts++
      if (broken) throw new Error('net::ERR_INTERNET_DISCONNECTED')
    },
  })
  await updater.check()
  await updater.download()
  assert.equal(attempts, 2)
  assert.equal(updater.state.phase, 'available')
  assert.match(updater.state.error, /didn’t finish \(net::ERR_INTERNET_DISCONNECTED\)/)
  broken = false
  await updater.download()
  assert.equal(updater.state.phase, 'ready')
})

test('background failures stay quiet, requested ones don’t', async () => {
  const offline = async () => {
    throw new TypeError('fetch failed')
  }
  const { updater, states } = setup(offline)
  await updater.check({ background: true })
  assert.deepEqual(states, [])
  await updater.check()
  assert.equal(updater.state.phase, 'error')
  assert.match(updater.state.error, /Couldn’t reach GitHub/)
})
