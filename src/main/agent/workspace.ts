import fs from 'node:fs'
import path from 'node:path'
import { ChatError } from '../chat/providers.js'

/** Folders nobody wants listed or searched. */
const SKIP = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-electron',
  'dist-pack',
  'build',
  'out',
  'coverage',
  '.next',
  '.venv',
  '__pycache__',
  '.cache',
])

const MAX_READ = 60_000
const MAX_LIST = 400
const MAX_HITS = 60
const MAX_SEARCH_BYTES = 1_000_000

export interface FileEntry {
  path: string
  dir: boolean
  size?: number
}

/** What a write did, so it can be shown as a difference and undone afterwards. */
export interface Change {
  path: string
  before?: string
  created?: boolean
}

/** The part of this PC a chat is allowed to read and change. */
export class Workspace {
  readonly root: string

  constructor(root: string) {
    try {
      this.root = fs.realpathSync(root)
      if (!fs.statSync(this.root).isDirectory()) throw new Error('not a folder')
    } catch {
      throw new ChatError(`That folder can’t be opened: ${root}`)
    }
  }

  get name(): string {
    return path.basename(this.root)
  }

  /** Turns a path the model asked for into a real one, or refuses it. */
  private resolve(relative: unknown): string {
    const raw = String(relative ?? '').trim()
    if (raw.includes('\0')) throw new ChatError('That path contains a null byte.')
    const full = path.resolve(this.root, raw || '.')
    // A symlink inside the folder can still point out of it, so compare real paths.
    const real = realPathOf(full)
    const inside = path.relative(this.root, real)
    if (inside.startsWith('..') || path.isAbsolute(inside)) {
      throw new ChatError(`“${raw}” is outside ${this.name}. Hermes can only touch files inside the folder you picked.`)
    }
    return real
  }

  /** Refuses changes to a repository's own bookkeeping. */
  private resolveForWrite(relative: unknown): { full: string; shown: string } {
    const full = this.resolve(relative)
    const inside = path.relative(this.root, full)
    if (inside.split(path.sep)[0] === '.git') throw new ChatError('Hermes won’t change files inside .git.')
    return { full, shown: inside.split(path.sep).join('/') }
  }

  list(dir?: unknown): FileEntry[] {
    const start = this.resolve(dir ?? '.')
    if (!fs.existsSync(start)) throw new ChatError(`There’s no folder at “${String(dir)}”.`)
    const found: FileEntry[] = []
    const walk = (folder: string, depth: number) => {
      if (found.length >= MAX_LIST || depth > 6) return
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(folder, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (found.length >= MAX_LIST) return
        if (entry.isSymbolicLink()) continue
        const full = path.join(folder, entry.name)
        const shown = path.relative(this.root, full).split(path.sep).join('/')
        if (entry.isDirectory()) {
          if (SKIP.has(entry.name) || entry.name.startsWith('.')) continue
          found.push({ path: shown, dir: true })
          walk(full, depth + 1)
        } else if (entry.isFile()) {
          found.push({ path: shown, dir: false, size: fs.statSync(full).size })
        }
      }
    }
    if (fs.statSync(start).isDirectory()) walk(start, 0)
    else found.push({ path: path.relative(this.root, start).split(path.sep).join('/'), dir: false })
    return found
  }

  read(file: unknown): string {
    const full = this.resolve(file)
    const stat = statOf(full)
    if (!stat) throw new ChatError(`There’s no file at “${String(file)}”.`)
    if (stat.isDirectory()) throw new ChatError(`“${String(file)}” is a folder. Use list_files to see inside it.`)
    const text = readText(full)
    return text.length > MAX_READ ? `${text.slice(0, MAX_READ)}\n\n…cut off here. The file is ${text.length} characters long.` : text
  }

  /** What a file holds right now, or null when it isn't there. Used to show a change before it happens. */
  readExisting(file: unknown): string | null {
    const full = this.resolve(file)
    const stat = statOf(full)
    if (!stat?.isFile()) return null
    const text = readText(full)
    return text.length > MAX_READ ? text.slice(0, MAX_READ) : text
  }

  /** Plain text search. Returns "file:line: the line" for each hit. */
  search(query: unknown, dir?: unknown): string[] {
    const needle = String(query ?? '')
    if (!needle.trim()) throw new ChatError('Say what to look for.')
    const under = this.resolve(dir ?? '.')
    const lowered = needle.toLowerCase()
    const hits: string[] = []
    const walk = (folder: string, depth: number) => {
      if (hits.length >= MAX_HITS || depth > 8) return
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(folder, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (hits.length >= MAX_HITS) return
        if (entry.isSymbolicLink()) continue
        const full = path.join(folder, entry.name)
        if (entry.isDirectory()) {
          if (SKIP.has(entry.name) || entry.name.startsWith('.')) continue
          walk(full, depth + 1)
        } else if (entry.isFile()) {
          const stat = statOf(full)
          if (!stat || stat.size > MAX_SEARCH_BYTES) continue
          const text = readText(full)
          if (text.includes('\u0000')) continue
          const shown = path.relative(this.root, full).split(path.sep).join('/')
          const lines = text.split(/\r?\n/)
          for (let i = 0; i < lines.length && hits.length < MAX_HITS; i++) {
            if (lines[i].toLowerCase().includes(lowered)) hits.push(`${shown}:${i + 1}: ${lines[i].trim().slice(0, 200)}`)
          }
        }
      }
    }
    if (fs.existsSync(under) && fs.statSync(under).isDirectory()) walk(under, 0)
    else throw new ChatError(`There’s no folder at “${String(dir ?? '.')}”.`)
    return hits
  }

  /** Creates the file, or replaces what is in it. */
  write(file: unknown, content: unknown): Change {
    const { full, shown } = this.resolveForWrite(file)
    const text = String(content ?? '')
    if (text.length > MAX_READ) throw new ChatError('That file would be too large to write in one go.')
    const existing = statOf(full)
    if (existing?.isDirectory()) throw new ChatError(`“${shown}” is a folder.`)
    const before = existing?.isFile() ? readText(full) : undefined
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, text, 'utf8')
    return before === undefined ? { path: shown, created: true } : { path: shown, before }
  }

  /** Replaces one exact piece of text, which keeps edits small and easy to check. */
  edit(file: unknown, find: unknown, replace: unknown): Change {
    const { full, shown } = this.resolveForWrite(file)
    const stat = statOf(full)
    if (!stat?.isFile()) throw new ChatError(`There’s no file at “${shown}”. Use write_file to create it.`)
    const before = readText(full)
    const needle = String(find ?? '')
    if (!needle) throw new ChatError('Say which text to replace.')
    const first = before.indexOf(needle)
    if (first < 0) throw new ChatError(`That text isn’t in ${shown}. Read the file again and copy the exact lines.`)
    if (before.indexOf(needle, first + needle.length) >= 0) {
      throw new ChatError(`That text appears more than once in ${shown}. Include the lines around it so it matches once.`)
    }
    const after = before.slice(0, first) + String(replace ?? '') + before.slice(first + needle.length)
    fs.writeFileSync(full, after, 'utf8')
    return { path: shown, before }
  }

  /** Puts a file back as it was. `before` null removes a file that was created. */
  undo(file: unknown, before: string | null): void {
    const { full } = this.resolveForWrite(file)
    if (before === null) {
      fs.rmSync(full, { force: true })
      return
    }
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, before, 'utf8')
  }
}

/** Resolves as much of the path as exists, so a file that isn't there yet still gets checked. */
function realPathOf(target: string): string {
  let head = target
  const rest: string[] = []
  for (;;) {
    try {
      return path.join(fs.realpathSync(head), ...rest.reverse())
    } catch {
      const parent = path.dirname(head)
      if (parent === head) return target
      rest.push(path.basename(head))
      head = parent
    }
  }
}

function statOf(target: string): fs.Stats | null {
  try {
    return fs.statSync(target)
  } catch {
    return null
  }
}

function readText(file: string, fallback = ''): string {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return fallback
  }
}

/** Opens a folder the user picked. Throws a ChatError that can be shown as it is. */
export function openWorkspace(root: string): Workspace {
  return new Workspace(root)
}
