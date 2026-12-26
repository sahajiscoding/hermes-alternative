import fs from 'node:fs'
import path from 'node:path'

/** One line in the audit log: what Hermes did, when, and (for tools) whether the user approved it. */
export interface AuditEntry {
  at: number
  type: string
  conversationId?: string
  tool?: string
  path?: string
  status?: string
  detail?: string
}

const MAX_LINES = 2000

/**
 * An append-only JSON-lines record of tool executions, approvals, undos and
 * daemon events, kept in the data folder so a long autonomous run can be
 * reviewed after the fact. Best-effort by design: auditing must never break
 * the thing it is auditing, so every failure is swallowed.
 */
export class AuditLog {
  private readonly file: string
  private lines = 0

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'audit.jsonl')
    try {
      this.lines = fs.existsSync(this.file)
        ? fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean).length
        : 0
    } catch {
      this.lines = 0
    }
  }

  record(entry: Omit<AuditEntry, 'at'> & { at?: number }): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.appendFileSync(this.file, JSON.stringify({ at: Date.now(), ...entry }) + '\n', 'utf8')
      this.lines++
      if (this.lines > MAX_LINES) this.trim()
    } catch {
      // The log is a witness, not a load-bearing wall.
    }
  }

  /** Keeps only the newest MAX_LINES entries. */
  private trim(): void {
    try {
      const lines = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean)
      const kept = lines.slice(-MAX_LINES)
      fs.writeFileSync(this.file, kept.join('\n') + '\n', 'utf8')
      this.lines = kept.length
    } catch {
      // Next record retries.
    }
  }

  read(): string {
    try {
      return fs.existsSync(this.file) ? fs.readFileSync(this.file, 'utf8') : ''
    } catch {
      return ''
    }
  }
}
