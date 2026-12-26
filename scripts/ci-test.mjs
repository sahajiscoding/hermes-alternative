// Runs `npm test` and, on failure, re-emits each failing TAP test as a
// GitHub Actions error annotation so the failure is readable from the
// check-runs API (the raw step log lives on a host that is sometimes
// unreachable). Success path is a transparent pass-through.
import { spawn } from 'node:child_process'

const command = process.platform === 'win32' ? 'npm test' : 'npm test'
const proc = spawn(command, { shell: true, stdio: ['ignore', 'pipe', 'pipe'] })
let out = ''
const onData = (stream) => (chunk) => {
  const text = chunk.toString()
  out += text
  stream.write(text)
}
proc.stdout.on('data', onData(process.stdout))
proc.stderr.on('data', onData(process.stderr))
const code = await new Promise((resolve) => {
  proc.on('error', () => resolve(1))
  proc.on('close', (c) => resolve(c ?? 1))
})

if (code !== 0) {
  const lines = out.split('\n')
  const escape = (value) => value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  let emitted = 0
  for (let i = 0; i < lines.length && emitted < 8; i++) {
    if (/^not ok /.test(lines[i])) {
      const name = lines[i].replace(/^not ok \d+ - /, '').trim()
      const detail = lines
        .slice(i + 1, i + 12)
        .map((line) => line.trim())
        .filter(Boolean)
        .join(' ')
        .slice(0, 900)
      console.log(`::error::FAILED TEST: ${escape(name)} :: ${escape(detail)}`)
      emitted++
    }
  }
  if (!emitted) {
    const tail = lines.filter(Boolean).slice(-14).join(' ').slice(0, 1000)
    console.log(`::error::npm test failed without a TAP failure line. Tail: ${escape(tail)}`)
  }
}
process.exit(code)
