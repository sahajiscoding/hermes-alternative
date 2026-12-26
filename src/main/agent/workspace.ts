import fs from 'node:fs'
import path from 'node:path'
import { ChatError } from '../chat/providers.js'
import type { SkillInfo } from '../../shared/types.js'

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
const MAX_GLOB = 400

/** Where this folder keeps what it has learned, like Hermes Agent's memory and skills. */
export const MEMORY_PATH = '.hermes/memory.md'
export const SKILLS_DIR = '.hermes/skills'

/** Project rule files a chat should start by reading, in the order they are offered. */
const CONTEXT_FILES = ['AGENTS.md', 'HERMES.md', 'CLAUDE.md']
const MAX_CONTEXT_FILE = 8_000
const MAX_CONTEXT_TOTAL = 24_000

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

  /** Raw bytes of a file in the folder (PDFs, audio, pictures), with the same containment as read(). */
  readBytes(file: unknown): Buffer {
    const full = this.resolve(file)
    const stat = statOf(full)
    if (!stat?.isFile()) throw new ChatError(`There’s no file at “${String(file)}”.`)
    return fs.readFileSync(full)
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

  /** Finds files by pattern, like Claude Code's Glob tool. */
  glob(pattern: unknown): string[] {
    const wanted = String(pattern ?? '').trim().replace(/\\/g, '/')
    if (!wanted) throw new ChatError('Say which files to look for, like “**/*.ts”.')
    if (wanted.includes('\0')) throw new ChatError('That pattern contains a null byte.')
    const matchesGlob = globToRegExp(wanted)
    const found: string[] = []
    const walk = (folder: string, depth: number) => {
      if (found.length >= MAX_GLOB || depth > 8) return
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(folder, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (found.length >= MAX_GLOB) return
        if (entry.isSymbolicLink()) continue
        const full = path.join(folder, entry.name)
        const shown = path.relative(this.root, full).split(path.sep).join('/')
        if (entry.isDirectory()) {
          if (SKIP.has(entry.name) || entry.name.startsWith('.')) continue
          walk(full, depth + 1)
        } else if (entry.isFile() && matchesGlob.test(shown)) {
          found.push(shown)
        }
      }
    }
    walk(this.root, 0)
    return found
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

  /**
   * Project rules plus what this folder has learned, gathered for the system prompt.
   * AGENTS.md / HERMES.md / CLAUDE.md first, then the learned memory. Capped, so a
   * huge file can't crowd the chat out.
   */
  contextFiles(): string {
    const parts: string[] = []
    let total = 0
    const take = (label: string, text: string) => {
      if (total >= MAX_CONTEXT_TOTAL || !text.trim()) return
      const clipped = text.slice(0, Math.min(MAX_CONTEXT_FILE, MAX_CONTEXT_TOTAL - total))
      parts.push(`## ${label}\n${clipped.trim()}`)
      total += clipped.length
    }
    for (const name of CONTEXT_FILES) {
      const text = this.readExisting(name)
      if (text !== null) take(name, text)
    }
    const memory = this.readExisting(MEMORY_PATH)
    if (memory !== null) take('Learned memory (.hermes/memory.md)', memory)
    return parts.join('\n\n')
  }

  /** The skills this folder has taught earlier sessions, name and one-line description. */
  skillsIndex(): { name: string; description: string }[] {
    return this.skills().map(({ name, description }) => ({ name, description }))
  }

  /** The folder's skills with their paths, for `/` commands that attach one. */
  skills(): SkillInfo[] {
    const dir = path.join(this.root, SKILLS_DIR)
    let folders: fs.Dirent[]
    try {
      folders = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return []
    }
    const skills: SkillInfo[] = []
    for (const folder of folders.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!folder.isDirectory()) continue
      const text = this.readExisting(`${SKILLS_DIR}/${folder.name}/SKILL.md`)
      if (text === null) continue
      const described = text.match(/^description:\s*(.+)$/m)?.[1]?.trim()
      const named = text.match(/^name:\s*(.+)$/m)?.[1]?.trim()
      skills.push({
        name: named || folder.name,
        description: described || 'A skill this folder taught earlier.',
        path: `${SKILLS_DIR}/${folder.name}/SKILL.md`,
      })
    }
    return skills
  }

  /** Appends one lesson to the folder's memory. Returns the change, so it can be shown and undone. */
  saveMemory(note: unknown): Change {
    const lesson = String(note ?? '').trim()
    if (!lesson) throw new ChatError('save_memory needs the lesson as “note”.')
    if (lesson.length > 4_000) throw new ChatError('That lesson is too long. Keep it to a line or two.')
    const before = this.readExisting(MEMORY_PATH)
    const stamp = new Date().toISOString().slice(0, 10)
    const entry = `- (${stamp}) ${lesson}`
    const after = before ? `${before.replace(/\s*$/, '')}\n${entry}\n` : `# What this folder has learned\n\n${entry}\n`
    const change = this.write(MEMORY_PATH, after)
    return { ...change, path: MEMORY_PATH }
  }

  /** Writes a reusable skill — the steps that worked — where later chats can find it. */
  createSkill(name: unknown, description: unknown, instructions: unknown): Change {
    const title = String(name ?? '').trim()
    if (!title) throw new ChatError('create_skill needs a “name”.')
    const slug = skillSlug(title)
    const steps = String(instructions ?? '').trim()
    if (!steps) throw new ChatError('create_skill needs the steps as “instructions”.')
    const about = String(description ?? '').trim() || title
    const pathShown = `${SKILLS_DIR}/${slug}/SKILL.md`
    return this.write(pathShown, skillFile(slug, about, title, steps))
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

/** Turns a skill title into the folder name it lives under. */
export function skillSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'skill'
  )
}

/** The file a skill is stored as: a name, a one-line description, then the steps. */
export function skillFile(slug: string, about: string, title: string, steps: string): string {
  return `---\nname: ${slug}\ndescription: ${about}\n---\n\n# ${title}\n\n${steps}\n`
}

/** "**" crosses folders, "*" stays in one, "?" is a single character. */
function globToRegExp(pattern: string): RegExp {
  let source = ''
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          source += '(?:.*/)?'
          i += 2
        } else {
          source += '.*'
          i++
        }
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') {
      source += '[^/]'
    } else if ('.+^${}()|[]\\'.includes(char)) {
      source += `\\${char}`
    } else {
      source += char
    }
  }
  return new RegExp(`^${source}$`)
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
