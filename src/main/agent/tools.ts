import { spawn } from 'node:child_process'
import { ChatError, type ToolDefinition } from '../chat/providers.js'
import { MEMORY_PATH, SKILLS_DIR, skillSlug, type Change, type Workspace } from './workspace.js'

/**
 * Offered to every model that answers a chat with a folder. Nothing else is.
 *
 * The shape follows the coding agents this app learned from — Claude Code's
 * read/glob/grep/bash/edit and plan, OpenCode's permission modes, and
 * Hermes Agent's memory and skills — trimmed to what a desktop chat can
 * offer safely: file tools stay inside the folder, and anything that
 * changes something needs the user's say-so unless auto-approve is on.
 */
export const TOOLS: ToolDefinition[] = [
  {
    name: 'list_files',
    description: 'List the files and folders inside the folder for this chat. Paths are relative to it.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Folder to list. Leave out to list everything.' },
      },
    },
  },
  {
    name: 'glob_files',
    description:
      'Find files by pattern, such as "**/*.ts", "src/*.py" or "README.md". "**" crosses folders. Returns each matching path.',
    parameters: {
      type: 'object',
      properties: { pattern: { type: 'string', description: 'The pattern to match file paths against.' } },
      required: ['pattern'],
    },
  },
  {
    name: 'read_file',
    description: 'Read one file from the folder for this chat. Read a file before changing it.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Path of the file, relative to the folder.' } },
      required: ['path'],
    },
  },
  {
    name: 'search_files',
    description: 'Look for plain text in the files of this folder. Returns file, line number and the line.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The text to look for. Not a pattern.' },
        path: { type: 'string', description: 'Folder to search in. Leave out to search everything.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'update_todos',
    description:
      'Write down the plan for a task with several steps, and keep it current as you finish each one. Each item has "content" and a "status" of pending, in_progress or done.',
    parameters: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          description: 'The steps, in order.',
          items: {
            type: 'object',
            properties: {
              content: { type: 'string', description: 'What this step does.' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'done'], description: 'Where it has got to.' },
            },
            required: ['content', 'status'],
          },
        },
      },
      required: ['todos'],
    },
  },
  {
    name: 'run_command',
    description:
      'Run one shell command on the user’s PC, starting in this chat’s folder — builds, tests, git, and installs such as "npm install <package>" or "pip install <package>". Returns what it printed. The user sees the command and approves it first, unless auto-approve is on.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command to run, exactly as typed in a terminal.' },
        timeout_s: { type: 'number', description: 'Give up after this many seconds. Leave out unless a build or install needs longer.' },
      },
      required: ['command'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a file, or replace everything in it. The user sees the change and approves it first.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path of the file, relative to the folder.' },
        content: { type: 'string', description: 'Everything the file should contain afterwards.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Change one exact piece of text in a file. The text to replace must appear once. The user approves the change first.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path of the file, relative to the folder.' },
        find: { type: 'string', description: 'The exact text to replace, including indentation.' },
        replace: { type: 'string', description: 'What to put there instead.' },
      },
      required: ['path', 'find', 'replace'],
    },
  },
  {
    name: 'save_memory',
    description:
      'Save one lesson this folder taught you — a gotcha, a convention, what worked — to its memory, where later chats will read it. Keep it to a line or two.',
    parameters: {
      type: 'object',
      properties: { note: { type: 'string', description: 'The lesson, in your own words.' } },
      required: ['note'],
    },
  },
  {
    name: 'create_skill',
    description:
      'Turn steps that worked into a named skill in this folder, so later chats can reuse them. Give the steps as plain instructions.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short name for the skill, such as "Cut a release".' },
        description: { type: 'string', description: 'One line: when this skill applies.' },
        instructions: { type: 'string', description: 'The steps, in order, with the commands and gotchas.' },
      },
      required: ['name', 'instructions'],
    },
  },
]

/** The tools that change a file on disk. Shown as a difference and undoable. */
/** The tools plan mode allows: look, read, search, and keep the plan. Nothing touches disk. */
export const READ_ONLY_TOOLS = new Set(['list_files', 'glob_files', 'read_file', 'search_files', 'update_todos'])

export const CHANGES_FILES = new Set(['write_file', 'edit_file', 'save_memory', 'create_skill'])

/** Everything that touches the PC, and so waits for the user — unless auto-approve is on. */
export const PERMISSION_TOOLS = new Set([...CHANGES_FILES, 'run_command'])

export interface ToolOutcome extends Partial<Change> {
  /** What goes back to the model. */
  result: string
}

interface Todo {
  content: string
  status: 'pending' | 'in_progress' | 'done'
}

/** Runs one tool. Throws a ChatError whose message the model and the user can both read. */
export async function runTool(
  workspace: Workspace,
  name: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  onOutput?: (outputSoFar: string) => void,
): Promise<ToolOutcome> {
  if (name === 'list_files') {
    const entries = workspace.list(input.path)
    if (entries.length === 0) return { path: String(input.path ?? '.'), result: 'That folder is empty.' }
    const lines = entries.map((entry) => (entry.dir ? `${entry.path}/` : `${entry.path} (${size(entry.size)})`))
    return { path: String(input.path ?? '.'), result: lines.join('\n') }
  }

  if (name === 'glob_files') {
    const pattern = need(input.pattern, 'pattern')
    const found = workspace.glob(pattern)
    return { result: found.length ? found.join('\n') : `No files match “${pattern}”.` }
  }

  if (name === 'read_file') {
    const path = need(input.path, 'path')
    return { path, result: workspace.read(path) }
  }

  if (name === 'search_files') {
    const query = need(input.query, 'query')
    const hits = workspace.search(query, input.path)
    return { result: hits.length ? hits.join('\n') : `Nothing here contains “${query}”.` }
  }

  if (name === 'update_todos') {
    const todos = readTodos(input.todos)
    const lines = todos.map((todo) => `${todo.status === 'done' ? '[done]' : todo.status === 'in_progress' ? '[in progress]' : '[pending]'} ${todo.content}`)
    return { result: `Plan updated.\n${lines.join('\n')}` }
  }

  if (name === 'run_command') {
    const command = need(input.command, 'command')
    return { result: await runCommand(workspace, command, timeoutOf(input.timeout_s), signal, onOutput) }
  }

  if (name === 'write_file') {
    const path = need(input.path, 'path')
    if (typeof input.content !== 'string') throw new ChatError('write_file needs the whole new contents of the file as "content".')
    const change = workspace.write(path, input.content)
    return { ...change, result: `Wrote ${change.path} (${input.content.length} characters).` }
  }

  if (name === 'edit_file') {
    const path = need(input.path, 'path')
    const find = need(input.find, 'find')
    if (typeof input.replace !== 'string') throw new ChatError('edit_file needs the new text as "replace".')
    const change = workspace.edit(path, find, input.replace)
    return { ...change, result: `Changed ${change.path}.` }
  }

  if (name === 'save_memory') {
    const change = workspace.saveMemory(input.note)
    return { ...change, result: `Saved to this folder’s memory: ${String(input.note).trim()}` }
  }

  if (name === 'create_skill') {
    const change = workspace.createSkill(input.name, input.description, input.instructions)
    return { ...change, result: `Created the skill “${String(input.name).trim()}” at ${change.path}. Later chats in this folder will find it.` }
  }

  throw new ChatError(`There’s no tool called “${name}”.`)
}

/**
 * The file a step is about to change, worked out before approval so the user
 * can be shown the difference. Tools that keep their file in one place —
 * memory and skills — name it here.
 */
export function targetPath(name: string, input: Record<string, unknown>): string | undefined {
  if (name === 'save_memory') return MEMORY_PATH
  if (name === 'create_skill') {
    const title = typeof input.name === 'string' ? input.name.trim() : ''
    return title ? `${SKILLS_DIR}/${skillSlug(title)}/SKILL.md` : undefined
  }
  const path = typeof input.path === 'string' ? input.path.trim() : ''
  return path || undefined
}

const MAX_OUTPUT = 60_000
const MAX_TIMEOUT_S = 600
const DEFAULT_TIMEOUT_S = 120

/**
 * Runs a command in the chat's folder and hands back everything it printed.
 * Stopping the reply, or running out of time, ends the command too.
 */
function runCommand(workspace: Workspace, command: string, timeoutS: number, signal?: AbortSignal, onOutput?: (outputSoFar: string) => void): Promise<string> {
  if (signal?.aborted) return Promise.reject(new Error('stopped'))
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, {
      shell: true,
      cwd: workspace.root,
      windowsHide: true,
      env: process.env,
    })
    let output = ''
    let truncated = false
    let timedOut = false
    const collect = (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      if (output.length < MAX_OUTPUT) output += text.slice(0, MAX_OUTPUT - output.length)
      else truncated = true
      // Live output, so a long install or test run shows what it is doing.
      onOutput?.(output)
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)

    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutS * 1000)
    const onAbort = () => child.kill()
    signal?.addEventListener('abort', onAbort, { once: true })
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    child.once('error', (error) => {
      done()
      reject(new ChatError(`“${command}” couldn’t be started: ${error.message}`))
    })
    child.once('close', (code) => {
      done()
      if (signal?.aborted) return reject(new Error('stopped'))
      const body = output.trim()
      const notes: string[] = []
      if (code !== 0) notes.push(`(exit code ${code ?? 'unknown'}${timedOut ? ' — stopped after running out of time' : ''})`)
      if (truncated) notes.push('…the rest was cut off.')
      resolve([`$ ${command}`, body, ...notes].filter(Boolean).join('\n'))
    })
  })
}

function readTodos(value: unknown): Todo[] {
  if (!Array.isArray(value) || value.length === 0) throw new ChatError('update_todos needs a list of steps as “todos”.')
  return value.slice(0, 50).map((entry) => {
    const todo = (entry ?? {}) as Record<string, unknown>
    const content = typeof todo.content === 'string' ? todo.content.trim() : ''
    if (!content) throw new ChatError('Every step in the plan needs what it does, as “content”.')
    const status = todo.status === 'done' || todo.status === 'in_progress' ? todo.status : 'pending'
    return { content, status }
  })
}

function timeoutOf(value: unknown): number {
  const seconds = typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_TIMEOUT_S
  return Math.min(Math.max(seconds, 1), MAX_TIMEOUT_S)
}

function need(value: unknown, name: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw new ChatError(`This tool needs “${name}”.`)
  return text
}

function size(bytes?: number): string {
  if (bytes === undefined) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
