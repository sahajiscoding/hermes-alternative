import { ChatError, type ToolDefinition } from '../chat/providers.js'
import type { Change, Workspace } from './workspace.js'

/** Offered to every model that answers a chat with a folder. Nothing else is. */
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
]

/** The tools that change something on disk, and so need the user's say-so. */
export const CHANGES_FILES = new Set(['write_file', 'edit_file'])

export interface ToolOutcome extends Partial<Change> {
  /** What goes back to the model. */
  result: string
}

/** Runs one tool. Throws a ChatError whose message the model and the user can both read. */
export function runTool(workspace: Workspace, name: string, input: Record<string, unknown>): ToolOutcome {
  if (name === 'list_files') {
    const entries = workspace.list(input.path)
    if (entries.length === 0) return { path: String(input.path ?? '.'), result: 'That folder is empty.' }
    const lines = entries.map((entry) => (entry.dir ? `${entry.path}/` : `${entry.path} (${size(entry.size)})`))
    return { path: String(input.path ?? '.'), result: lines.join('\n') }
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

  throw new ChatError(`There’s no tool called “${name}”.`)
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
