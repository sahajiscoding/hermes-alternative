import { spawn } from 'node:child_process'
import { ChatError, type ToolDefinition } from '../chat/providers.js'
import type { SearchProvider } from '../../shared/types.js'
import type { DesktopDriver } from '../chat/desktop.js'
import type { TerminalSessions } from '../chat/terminals.js'
import { extractPdfText } from './pdf.js'
import { semanticSearch, type Embedder } from './semantic.js'
import { MEMORY_PATH, SKILLS_DIR, skillSlug, type Change, type Workspace } from './workspace.js'

/**
 * Offered to every model that answers a desktop chat. A chat with a folder
 * gets all of them; a chat with no folder still gets the web tools, which
 * need no folder. Phones get none.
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
  {
    name: 'delegate',
    description:
      'Send a helper agent to look into one well-defined question — search the folder, read several files, compare approaches — while you keep working. The helper can only read (and fetch pages never; it stays in the folder), and reports back a summary you then use. Give it a precise, self-contained task. The user approves the handoff first.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'What the helper should find out, precisely enough to work alone.' },
      },
      required: ['task'],
    },
  },
  {
    name: 'web_fetch',
    description:
      'Read a web page as text — documentation, an article, an API response. Returns the readable text, capped. The user approves the address first. To interact with a page instead of just reading it, use the browser tools.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The http(s) address to read.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_open',
    description:
      'Open a page in the Hermes browser window — a real browser the user can watch, on the user’s own PC. Use it to search the web (open a search engine), open documentation, or work a site step by step with browser_snapshot, browser_click and browser_type. The user approves each action.',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', description: 'The http(s) address to open.' } },
      required: ['url'],
    },
  },
  {
    name: 'browser_snapshot',
    description:
      'Look at the page currently open in the Hermes browser: its text and a numbered list of the things that can be clicked or typed into. Read this before clicking or typing, and again after each action. Numbers refer to the most recent snapshot.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'browser_click',
    description:
      'Click something on the page in the Hermes browser, by its snapshot number (or a CSS selector). The user approves first. Snapshot again afterwards to see what changed.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Snapshot number, or a CSS selector.' },
      },
      required: ['target'],
    },
  },
  {
    name: 'browser_type',
    description:
      'Type into a field on the page in the Hermes browser, by its snapshot number (or a CSS selector). Set submit to true to press Enter afterwards, as after typing into a search box. The user approves first.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Snapshot number, or a CSS selector.' },
        text: { type: 'string', description: 'The text to put in the field.' },
        submit: { type: 'boolean', description: 'Press Enter when the text is in.' },
      },
      required: ['target', 'text'],
    },
  },
  {
    name: 'browser_screenshot',
    description:
      'Take a screenshot of the Hermes browser window and look at it yourself as an image. Use it when the page is visual — layout, canvas, a chart, a login screen — or when text alone is not enough to say what is on the page. The user approves first.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'app_screenshot',
    description:
      'Look at the user’s screen, or at one open window by part of its title (for example "Visual Studio Code"), as an image. Use it to see another app the user has open, then drive that app with run_command (launching it, or scripting it with PowerShell/SendKeys) — the user approves both. The user approves the screenshot first.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Part of a window’s title to capture. Leave out for the whole screen.' },
      },
    },
  },
  {
    name: 'create_image',
    description:
      'Generate an image from a text prompt and show it to the user. Uses the connected OpenAI-compatible provider’s image endpoint (an optional model override may be given). The user approves first.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What the image should show, in detail.' },
        model: { type: 'string', description: 'Image model to use, when the default doesn’t fit. Leave out normally.' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'web_search',
    description:
      'Search the web and return the top results (titles, addresses, snippets). Use it to find pages, then web_fetch or the browser to read them. Needs a Brave or Tavily key in Settings; the user approves each search.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to search for.' },
        count: { type: 'number', description: 'How many results. Leave out for a handful.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'desktop_launch',
    description:
      'Open an app on the user’s PC by name (for example "blender", "notepad", "code") or by full path, and return the controls of its window. The user approves first.',
    parameters: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'App name or full path to the executable.' },
      },
      required: ['app'],
    },
  },
  {
    name: 'desktop_snapshot',
    description:
      'List the numbered controls (buttons, fields, menus…) of the focused window, or of the window whose title contains target. Use this before desktop_click/desktop_type, like browser_snapshot. Areas with no controls (3D viewports, canvases) won’t appear — screenshot those instead.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Part of a window’s title. Leave out for the focused window.' },
        name: { type: 'string', description: 'Only list controls whose name contains this — find a button in a huge window. Numbers restart from the filtered list.' },
      },
    },
  },
  {
    name: 'desktop_click',
    description:
      'Click a control by its number from the last desktop_snapshot. Returns a fresh snapshot of the window afterwards.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'The number in brackets, e.g. "3".' },
      },
      required: ['target'],
    },
  },
  {
    name: 'desktop_type',
    description:
      'Put text into a control by its number from the last desktop_snapshot (sets its value, or clicks and types). submit presses Enter after.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'The number in brackets, e.g. "3".' },
        text: { type: 'string', description: 'What to put in the control.' },
        submit: { type: 'boolean', description: 'Press Enter afterwards.' },
      },
      required: ['target', 'text'],
    },
  },
  {
    name: 'desktop_hotkey',
    description:
      'Press a key combination in the focused app, like "ctrl+s", "alt+tab", "enter", "f5" or "ctrl+shift+t". This is how viewport apps are driven — Blender shortcuts, address-bar focus, and so on.',
    parameters: {
      type: 'object',
      properties: {
        keys: { type: 'string', description: 'Keys joined with +, e.g. "ctrl+s".' },
      },
      required: ['keys'],
    },
  },
  {
    name: 'desktop_click_xy',
    description:
      'Click the screen at normalized coordinates (0–1000 across the main display), for places desktop_snapshot can’t reach — a Blender viewport, a canvas, a game. Look first with app_screenshot, then click by sight.',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '0 (left) to 1000 (right).' },
        y: { type: 'number', description: '0 (top) to 1000 (bottom).' },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'desktop_scroll',
    description:
      'Scroll the mouse wheel up or down, at the center of the screen or at normalized coordinates. Handy for long documents and timelines.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down'] },
        amount: { type: 'number', description: 'Wheel notches. Leave out for a few.' },
        x: { type: 'number', description: 'Optional 0–1000 across the screen.' },
        y: { type: 'number', description: 'Optional 0–1000 down the screen.' },
      },
      required: ['direction'],
    },
  },
  {
    name: 'desktop_right_click',
    description:
      'Right-click a control by its snapshot number (target), or at normalized screen coordinates (x, y) — for context menus Hades-style. Menus appear in the app; screenshot to see them.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Snapshot number, e.g. "3".' },
        x: { type: 'number', description: '0–1000 across all displays.' },
        y: { type: 'number', description: '0–1000 down all displays.' },
      },
    },
  },
  {
    name: 'desktop_double_click',
    description:
      'Double-click a control by its snapshot number (target), or at normalized screen coordinates (x, y) — open a file, launch from a desktop icon, word-select in text.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Snapshot number, e.g. "3".' },
        x: { type: 'number', description: '0–1000 across all displays.' },
        y: { type: 'number', description: '0–1000 down all displays.' },
      },
    },
  },
  {
    name: 'desktop_drag',
    description:
      'Drag from one normalized screen point to another (0–1000) — move windows by their title bars, rearrange icons, scrub timelines, draw selection boxes.',
    parameters: {
      type: 'object',
      properties: {
        fromX: { type: 'number' },
        fromY: { type: 'number' },
        toX: { type: 'number' },
        toY: { type: 'number' },
      },
      required: ['fromX', 'fromY', 'toX', 'toY'],
    },
  },
  {
    name: 'desktop_close',
    description:
      'Ask an app to close, by part of its window title or its process name (like "notepad"). Apps with unsaved work may ask first — the user approves the call.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Window title part or app name.' },
      },
      required: ['target'],
    },
  },
  {
    name: 'desktop_wait',
    description:
      'Pause for a moment (milliseconds) while an app opens, renders, or a menu settles. Usually unnecessary — tools already return fresh snapshots — but useful after desktop_launch of a slow app.',
    parameters: {
      type: 'object',
      properties: {
        ms: { type: 'number', description: 'How long to wait, capped at 30 seconds.' },
      },
      required: ['ms'],
    },
  },
  {
    name: 'semantic_search',
    description:
      'Search this folder by meaning rather than exact text: “where do we handle payment retries?” finds the relevant code and docs even when the words differ. Returns file:line chunks; read_file the exact lines after. Needs an OpenAI-compatible provider with an embeddings endpoint.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What you’re looking for, in plain words.' },
        limit: { type: 'number', description: 'How many chunks to return. Leave out for a handful.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'edit_image',
    description:
      'Edit a picture from a text prompt: give “path” (a picture file in this folder) or leave it out to edit the latest image in this chat (a screenshot or generated picture). Returns the edited image inline. The user approves first.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to change, e.g. “make the sky sunset-orange”.' },
        path: { type: 'string', description: 'Picture file in the folder. Leave out to edit the chat’s latest image.' },
        model: { type: 'string', description: 'Image model override. Leave out normally.' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'transcribe_audio',
    description:
      'Transcribe an audio file from this folder (mp3, wav, m4a, ogg, flac, webm; up to 25 MB) to text through the connected provider. The user approves first.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Audio file in the folder.' },
        model: { type: 'string', description: 'Transcription model. Leave out for the default.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'orchestrate',
    description:
      'Fan a goal out to parallel helper workers, then synthesize their findings into one answer. Give “goal”, and optionally your own “tasks” (up to 6) — otherwise Hermes plans the subtasks itself. Workers explore read-only in parallel (3 at a time); you approve the whole run once. Best for broad questions — “audit this folder”, “compare these approaches”, “review every module” — not for one precise lookup (use delegate).',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'The overall goal the subtasks serve.' },
        tasks: {
          type: 'array',
          items: { type: 'string' },
          description: 'Your subtasks, up to 6. Leave out to have Hermes plan them.',
        },
        parallel: { type: 'boolean', description: 'Run workers side by side (default). False runs them one by one.' },
      },
      required: ['goal'],
    },
  },
  {
    name: 'terminal_start',
    description:
      'Open a named live shell in the folder that stays alive between calls — for dev servers, watchers and anything long-running. Give it a name like "server" or "tests" to talk to it later. An optional first command runs in it right away.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Session name to reuse later, such as "server".' },
        command: { type: 'string', description: 'Optional first line to run in the shell.' },
      },
    },
  },
  {
    name: 'terminal_write',
    description:
      'Send a line of input to a terminal opened with terminal_start. The user approves first — this runs commands.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The session name from terminal_start.' },
        input: { type: 'string', description: 'The line to send, such as a command or a Ctrl-C (\u0003).' },
      },
      required: ['name', 'input'],
    },
  },
  {
    name: 'terminal_read',
    description:
      'Read what a terminal printed since the last read (or since it started). Say whether it is still running and its exit code when it has ended.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'The session name from terminal_start.' } },
      required: ['name'],
    },
  },
  {
    name: 'terminal_kill',
    description: 'End a terminal session opened with terminal_start.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'The session name from terminal_start.' } },
      required: ['name'],
    },
  },
  {
    name: 'browser_close',
    description: 'Close the Hermes browser window. The user approves first.',
    parameters: { type: 'object', properties: {} },
  },
]

/** The tools that change a file on disk. Shown as a difference and undoable. */
/** The tools plan mode allows: look, read, search, and keep the plan. Nothing touches disk. */
export const READ_ONLY_TOOLS = new Set([
  'list_files',
  'glob_files',
  'read_file',
  'search_files',
  'update_todos',
  // Workers only explore read-only, so planning a fan-out is safe in plan mode too.
  'orchestrate',
])

export const CHANGES_FILES = new Set(['write_file', 'edit_file', 'save_memory', 'create_skill'])

/**
 * The tools that need no folder: reading the outside world, working the
 * Hermes browser, and keeping a todo list. A chat that hasn't picked a
 * folder can still do all of these — every call that touches the outside
 * world still waits for the user's approval.
 */
export const NO_FOLDER_TOOLS = new Set([
  'update_todos',
  'web_fetch',
  'web_search',
  'browser_open',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_screenshot',
  'browser_close',
])

/**
 * Everything that touches the PC or the outside world, and so waits for the
 * user — unless auto-approve is on. browser_snapshot is the one exception:
 * it only reads the page the user is already watching in the Hermes window.
 */
export const PERMISSION_TOOLS = new Set([
  ...CHANGES_FILES,
  'run_command',
  'terminal_start',
  'terminal_write',
  'web_fetch',
  'delegate',
  'orchestrate',
  'browser_open',
  'browser_click',
  'browser_type',
  'browser_screenshot',
  'browser_close',
  'app_screenshot',
  'create_image',
  'web_search',
  'edit_image',
  'transcribe_audio',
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
])

export interface ToolOutcome extends Partial<Change> {
  /** What goes back to the model. */
  result: string
}

interface Todo {
  content: string
  status: 'pending' | 'in_progress' | 'done'
}

/** Runs one tool. Throws a ChatError whose message the model and the user can both read. */
export interface RunToolDeps {
  /** Web search setup, when the user has saved a key. */
  search?: { provider: SearchProvider; key: string }
  fetchFn?: typeof fetch
  /** Native app control for desktop_* tools, when this build has it. */
  desktop?: DesktopDriver
  /** Embeddings for semantic_search, when the provider offers them. */
  embed?: Embedder
  /** Live terminal sessions for terminal_* tools, when wired. */
  terminals?: TerminalSessions
}

export async function runTool(
  workspace: Workspace | null,
  name: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  onOutput?: (outputSoFar: string) => void,
  deps?: RunToolDeps,
): Promise<ToolOutcome> {
  // A chat with no folder can still read the web; everything else needs the
  // folder's boundaries, so a call that reaches here without one is refused.
  // Handling the folder-less tools up front also narrows `workspace` to a
  // real folder for everything below.
  if (!workspace) {
    if (name === 'web_fetch') {
      return { result: await fetchPageText(need(input.url, 'url')) }
    }
    if (name === 'web_search') {
      return { result: await searchWeb(need(input.query, 'query'), input.count, deps) }
    }
    if (name === 'update_todos') {
      const todos = readTodos(input.todos)
      const lines = todos.map((todo) => `${todo.status === 'done' ? '[done]' : todo.status === 'in_progress' ? '[in progress]' : '[pending]'} ${todo.content}`)
      return { result: `Plan updated.\n${lines.join('\n')}` }
    }
    throw new ChatError('That needs a folder — pick one with the folder button and this chat can do it.')
  }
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
    if (/\.pdf$/i.test(path)) {
      const text = extractPdfText(workspace.readBytes(path))
      if (!text) {
        throw new ChatError(
          `“${path}” has no readable text layer (it may be scanned images). OCR it with run_command, or tell the user it can’t be read as text.`,
        )
      }
      return { path, result: text.length > 30_000 ? `${text.slice(0, 30_000)}\n\n…cut off here. The PDF’s text is ${text.length} characters long; read a page range with run_command if you need more.` : text }
    }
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

  if (name === 'terminal_start') {
    const terminals = deps?.terminals
    if (!terminals) throw new ChatError('Terminal sessions are not available in this chat.')
    const given = typeof input.name === 'string' ? input.name.trim() : ''
    const info = terminals.start(given || undefined, workspace.root)
    const command = typeof input.command === 'string' ? input.command.trim() : ''
    if (command) terminals.write(info.name, command)
    const others = terminals.names().filter((entry) => entry !== info.name)
    const lines = [
      `Terminal “${info.name}” ${info.running ? 'started' : 'is not running'} (${info.shell}).`,
      command ? `Sent: ${command}` : '',
      others.length ? `Other sessions: ${others.join(', ')}.` : '',
      'Use terminal_read to see what it prints.',
    ]
    return { result: lines.filter(Boolean).join('\n') }
  }
  if (name === 'terminal_write') {
    const terminals = deps?.terminals
    if (!terminals) throw new ChatError('Terminal sessions are not available in this chat.')
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    const text = typeof input.input === 'string' ? input.input : ''
    if (!name) throw new ChatError('terminal_write needs a “name”.')
    if (!text) throw new ChatError('terminal_write needs “input” to send.')
    terminals.write(name, text)
    return { result: `Sent to “${name}”: ${text.split('\n')[0].slice(0, 120)}` }
  }
  if (name === 'terminal_read') {
    const terminals = deps?.terminals
    if (!terminals) throw new ChatError('Terminal sessions are not available in this chat.')
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name) throw new ChatError('terminal_read needs a “name”.')
    const { output, running, exitCode } = terminals.read(name)
    const lines = [output.trim() ? output : '(nothing new printed)']
    if (!running) lines.push(`(terminal “${name}” has ended, exit code ${exitCode ?? 'unknown'})`)
    return { result: lines.join('\n') }
  }
  if (name === 'terminal_kill') {
    const terminals = deps?.terminals
    if (!terminals) throw new ChatError('Terminal sessions are not available in this chat.')
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name) throw new ChatError('terminal_kill needs a “name”.')
    if (!terminals.names().includes(name)) {
      throw new ChatError(`No terminal named “${name}”. Sessions: ${terminals.names().join(', ') || '(none)'}.`)
    }
    terminals.kill(name)
    return { result: `Terminal “${name}” closed.` }
  }
  if (name === 'run_command') {
    const command = need(input.command, 'command')
    return { result: await runCommand(workspace, command, timeoutOf(input.timeout_s), signal, onOutput) }
  }

  if (name === 'web_fetch') {
    return { result: await fetchPageText(need(input.url, 'url')) }
  }

  if (name === 'web_search') {
    return { result: await searchWeb(need(input.query, 'query'), input.count, deps) }
  }

  if (name === 'semantic_search') {
    if (!deps?.embed) {
      throw new ChatError(
        'Semantic search needs embeddings from an OpenAI-compatible provider (OpenAI, OpenRouter, a local server…). Claude models have no embeddings endpoint — switch models, or use search_files for exact text.',
      )
    }
    return { result: await semanticSearch(workspace.root, need(input.query, 'query'), deps.embed, typeof input.limit === 'number' ? input.limit : 8) }
  }

  if (name.startsWith('desktop_')) {
    const desktop = deps?.desktop
    if (!desktop) throw new ChatError('Controlling apps directly is not available in this build.')
    if (name === 'desktop_launch') return { result: await desktop.launch(need(input.app, 'app')) }
    if (name === 'desktop_snapshot') {
      return {
        result: await desktop.snapshot(
          typeof input.target === 'string' && input.target.trim() ? input.target : undefined,
          typeof input.name === 'string' && input.name.trim() ? input.name : undefined,
        ),
      }
    }
    if (name === 'desktop_click') return { result: await desktop.click(need(input.target, 'target')) }
    if (name === 'desktop_type') {
      return { result: await desktop.type(need(input.target, 'target'), need(input.text, 'text'), input.submit === true) }
    }
    if (name === 'desktop_hotkey') return { result: await desktop.hotkey(need(input.keys, 'keys')) }
    if (name === 'desktop_click_xy') {
      return { result: await desktop.clickXY(numberOr(input.x, 'x'), numberOr(input.y, 'y')) }
    }
    if (name === 'desktop_scroll') {
      return {
        result: await desktop.scroll(
          input.direction === 'up' ? 'up' : 'down',
          typeof input.amount === 'number' ? input.amount : 3,
          typeof input.x === 'number' ? input.x : undefined,
          typeof input.y === 'number' ? input.y : undefined,
        ),
      }
    }
    if (name === 'desktop_right_click') return { result: await desktop.rightClick(spotOf(input)) }
    if (name === 'desktop_double_click') return { result: await desktop.doubleClick(spotOf(input)) }
    if (name === 'desktop_drag') {
      return {
        result: await desktop.drag(
          numberOr(input.fromX, 'fromX'),
          numberOr(input.fromY, 'fromY'),
          numberOr(input.toX, 'toX'),
          numberOr(input.toY, 'toY'),
        ),
      }
    }
    if (name === 'desktop_close') return { result: await desktop.close(need(input.target, 'target')) }
    if (name === 'desktop_wait') return { result: await desktop.wait(numberOr(input.ms, 'ms')) }
    throw new ChatError(`There’s no tool called “${name}”.`)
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

/** A click spot from tool input: a snapshot number, or coordinates. */
function spotOf(input: Record<string, unknown>): { target?: string; x?: number; y?: number } {
  return {
    target: typeof input.target === 'string' && input.target.trim() ? input.target : undefined,
    x: typeof input.x === 'number' ? input.x : undefined,
    y: typeof input.y === 'number' ? input.y : undefined,
  }
}

/** A numeric tool argument, or a plain-spoken refusal the model can act on. */
function numberOr(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ChatError(`“${name}” needs to be a number.`)
  }
  return value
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

/** Link-local addresses that answer for cloud credentials. Never fetched, approved or not. */
const METADATA_HOSTS = new Set(['169.254.169.254', '100.100.100.200', 'metadata.google.internal'])

/** Reads one web page as text. Capped, timed out, and refused for anything that is not a readable page. */
async function fetchPageText(rawUrl: string): Promise<string> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new ChatError(`“${rawUrl}” is not a web address.`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ChatError('web_fetch only opens http and https pages.')
  }
  if (METADATA_HOSTS.has(url.hostname)) {
    throw new ChatError('Refusing to fetch a cloud metadata address.')
  }
  let response: Response
  try {
    response = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Hermes/1.x', accept: 'text/html,application/xhtml+xml,text/plain,application/json' },
      signal: AbortSignal.timeout(20_000),
    })
  } catch (error) {
    throw new ChatError(`Could not reach ${url.hostname}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const finalUrl = new URL(response.url || url.href)
  if (METADATA_HOSTS.has(finalUrl.hostname)) throw new ChatError('Refusing to fetch a cloud metadata address.')
  if (!response.ok) throw new ChatError(`The page at ${finalUrl.hostname} answered ${response.status} ${response.statusText}.`)
  const type = response.headers.get('content-type') ?? ''
  const body = await response.text().catch(() => '')
  let text: string
  if (/html/i.test(type) || /^\s*(<!doctype|<html)/i.test(body)) {
    text = htmlToText(body)
  } else if (/^(text\/|application\/(json|xml))/.test(type)) {
    text = body
  } else {
    throw new ChatError(`That address returned ${type || 'a file'}, not a page that can be read as text. Open it with browser_open to look at it in the Hermes browser.`)
  }
  const trimmed = text.replace(/\s+/g, ' ').trim()
  const capped = trimmed.length > 30_000 ? `${trimmed.slice(0, 29_700)}\n… (the rest was cut off)` : trimmed
  return `From ${finalUrl.href}:\n\n${capped || '(the page had no readable text)'}`
}

/** Rough readable text out of a page: scripts and styles dropped, tags unwrapped, entities decoded. */
function htmlToText(html: string): string {
  const decoded = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&amp;/g, '&')
  return decoded
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

/** Brave or Tavily, whichever the user set up. Results come back as a readable list. */
async function searchWeb(query: string, countInput: unknown, deps?: RunToolDeps): Promise<string> {
  const search = deps?.search
  if (!search?.key) {
    throw new ChatError(
      'Web search isn’t set up yet. The user can add a Brave or Tavily API key under Settings → General.',
    )
  }
  const doFetch = deps?.fetchFn ?? fetch
  const count = Math.min(10, Math.max(1, Math.floor(typeof countInput === 'number' && countInput > 0 ? countInput : 5)))
  try {
    if (search.provider === 'tavily') {
      const response = await doFetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ api_key: search.key, query, max_results: count, include_answer: true }),
        signal: AbortSignal.timeout(20_000),
      })
      if (!response.ok) throw new ChatError(`Web search answered ${response.status}. Check the key under Settings → General.`)
      const data = (await response.json()) as {
        answer?: string
        results?: { title?: string; url?: string; content?: string }[]
      }
      const lines = (data.results ?? []).map(
        (result, index) =>
          `${index + 1}. ${result.title ?? '(untitled)'}\n   ${result.url ?? ''}${result.content ? `\n   ${result.content.trim().slice(0, 300)}` : ''}`,
      )
      const body = [data.answer?.trim() ? `Answer: ${data.answer.trim()}` : '', ...lines].filter(Boolean).join('\n')
      return `Web results for “${query}”:\n\n${body || '(no results)'}`.slice(0, 24_000)
    }
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`
    const response = await doFetch(url, {
      headers: { 'x-subscription-token': search.key, accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok) throw new ChatError(`Web search answered ${response.status}. Check the key under Settings → General.`)
    const data = (await response.json()) as {
      web?: { results?: { title?: string; url?: string; description?: string }[] }
    }
    const lines = (data.web?.results ?? []).map(
      (result, index) =>
        `${index + 1}. ${result.title ?? '(untitled)'}\n   ${result.url ?? ''}${result.description ? `\n   ${result.description.trim().slice(0, 300)}` : ''}`,
    )
    return `Web results for “${query}”:\n\n${lines.join('\n') || '(no results)'}`.slice(0, 24_000)
  } catch (error) {
    if (error instanceof ChatError) throw error
    throw new ChatError(`Web search failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}
