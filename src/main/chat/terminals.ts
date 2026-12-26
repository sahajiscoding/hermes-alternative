import { spawn, type ChildProcess } from 'node:child_process'

/**
 * Named, long-lived shells the agent can talk to across turns — a dev
 * server in one, a test watcher in another — instead of one-shot commands
 * that die when they return. Output accumulates in a capped buffer;
 * `read` hands back only what arrived since the last read.
 */

const MAX_BUFFER = 256_000

interface Session {
  name: string
  cwd: string
  shell: string
  proc: ChildProcess | null
  buffer: string
  readAt: number
  exitCode: number | null
}

export interface TerminalInfo {
  name: string
  running: boolean
  shell: string
}

export class TerminalSessions {
  private readonly sessions = new Map<string, Session>()
  private counter = 0

  constructor(private readonly shellOverride?: string) {}

  private shell(): string {
    if (this.shellOverride) return this.shellOverride
    if (process.platform === 'win32') return 'powershell.exe'
    return process.env.SHELL || '/bin/bash'
  }

  /** Opens a session (or returns the named one if it is already open). */
  start(name: string | undefined, cwd: string): TerminalInfo {
    const wanted = (name ?? '').trim()
    if (wanted) {
      const existing = this.sessions.get(wanted)
      if (existing) return this.info(existing)
    }
    const label = wanted || `term-${++this.counter}`
    const shell = this.shell()
    const proc = spawn(shell, [], { cwd, shell: false, windowsHide: true, env: process.env })
    const session: Session = { name: label, cwd, shell, proc, buffer: '', readAt: 0, exitCode: null }
    const collect = (chunk: Buffer) => this.append(session, chunk.toString('utf8'))
    proc.stdout?.on('data', collect)
    proc.stderr?.on('data', collect)
    proc.once('error', (error) => {
      this.append(session, `\n[shell failed to start: ${error.message}]\n`)
      session.proc = null
    })
    proc.once('close', (code) => {
      session.exitCode = code
      session.proc = null
    })
    this.sessions.set(label, session)
    return this.info(session)
  }

  write(name: string, input: string): void {
    const session = this.require(name)
    if (!session.proc?.stdin) throw new Error(`Terminal “${session.name}” is not running.`)
    session.proc.stdin.write(input.endsWith('\n') ? input : `${input}\n`)
  }

  read(name: string): { output: string; running: boolean; exitCode: number | null } {
    const session = this.require(name)
    const output = session.buffer.slice(session.readAt)
    session.readAt = session.buffer.length
    return { output, running: session.proc !== null, exitCode: session.exitCode }
  }

  /** The whole buffer without consuming it (the terminal drawer polls this). */
  peek(name: string): { output: string; running: boolean; exitCode: number | null } {
    const session = this.require(name)
    return { output: session.buffer, running: session.proc !== null, exitCode: session.exitCode }
  }

  /** Every session, open or finished, for the terminal drawer. */
  list(): TerminalInfo[] {
    return [...this.sessions.values()].map((session) => this.info(session))
  }

  kill(name: string): void {
    const session = this.sessions.get((name ?? '').trim())
    if (!session) return
    session.proc?.kill()
    session.proc = null
  }

  killAll(): void {
    for (const session of this.sessions.values()) session.proc?.kill()
    this.sessions.clear()
  }

  names(): string[] {
    return [...this.sessions.keys()]
  }

  private info(session: Session): TerminalInfo {
    return { name: session.name, running: session.proc !== null, shell: session.shell }
  }

  private append(session: Session, text: string): void {
    session.buffer += text
    if (session.buffer.length > MAX_BUFFER) {
      const cut = session.buffer.length - MAX_BUFFER
      session.buffer = session.buffer.slice(cut)
      session.readAt = Math.max(0, session.readAt - cut)
    }
  }

  private require(name: string): Session {
    const session = this.sessions.get((name ?? '').trim())
    if (!session) {
      const known = [...this.sessions.keys()].join(', ') || '(none)'
      throw new Error(`No terminal named “${name}”. Open one with terminal_start first. Sessions: ${known}.`)
    }
    return session
  }
}
