import { useEffect, useRef, useState } from 'react'
import { AppWindow, ArrowUpDown, AudioLines, Bot, Brain, Camera, Check, ChevronRight, Clock, Command, Crosshair, Earth, Eye, FileText, Files, FolderOpen, Globe, ImagePlus, Keyboard, ListTodo, MousePointerClick, Move, Network, Pencil, Search, Sparkles, SquareMousePointer, Terminal, Undo2, X } from 'lucide-react'
import type { ToolStep } from '../../shared/types'
import { lineDiff, onlyChanges, type DiffLine } from '../lib/diff'
import { cn } from '../lib/utils'
import { Button } from '../ui'

/** What the model thought before it answered. Folded away once there is an answer. */
export function Thinking({ text, streaming }: { text: string; streaming: boolean }) {
  const [open, setOpen] = useState(false)
  // While it is still thinking there is nothing else to read, so it stays open.
  const shown = streaming || open
  const box = useRef<HTMLParagraphElement>(null)
  const [seconds, setSeconds] = useState(0)
  // Follow the newest thought as it arrives, and keep count of the quiet stretch.
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [text, shown])
  useEffect(() => {
    if (!streaming) return
    setSeconds(0)
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [streaming])
  return (
    <div className="mb-3 overflow-hidden rounded-xl border border-line bg-ground/60">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={shown}
        className="flex w-full items-center gap-2 px-3 py-2 text-sm text-muted hover:text-ink"
      >
        <Brain className={cn('size-4 shrink-0', streaming && 'animate-pulse text-blue')} />
        <span className="flex-1 text-left">
          {streaming ? `Thinking… ${seconds > 0 ? `${seconds}s` : ''}` : 'What it was thinking'}
        </span>
        <ChevronRight className={cn('size-4 shrink-0 transition-transform', shown && 'rotate-90')} />
      </button>
      {shown && (
        <p
          ref={box}
          className="max-h-64 overflow-y-auto border-t border-line px-3 py-2.5 text-sm leading-relaxed whitespace-pre-wrap text-muted wrap-anywhere"
        >
          {text}
        </p>
      )}
    </div>
  )
}

const ICONS: Record<string, typeof FileText> = {
  list_files: FolderOpen,
  glob_files: Files,
  read_file: FileText,
  search_files: Search,
  update_todos: ListTodo,
  run_command: Terminal,
  write_file: FileText,
  edit_file: Pencil,
  save_memory: Brain,
  create_skill: Sparkles,
  delegate: Bot,
  orchestrate: Network,
  web_fetch: Globe,
  browser_open: Globe,
  browser_snapshot: Eye,
  browser_click: MousePointerClick,
  browser_type: Keyboard,
  browser_screenshot: Camera,
  browser_close: X,
  app_screenshot: Camera,
  create_image: ImagePlus,
  web_search: Earth,
  desktop_launch: AppWindow,
  desktop_snapshot: Eye,
  desktop_click: MousePointerClick,
  desktop_type: Keyboard,
  desktop_hotkey: Command,
  desktop_click_xy: Crosshair,
  desktop_scroll: ArrowUpDown,
  desktop_right_click: SquareMousePointer,
  desktop_double_click: MousePointerClick,
  desktop_drag: Move,
  desktop_close: X,
  desktop_wait: Clock,
  semantic_search: Search,
  edit_image: ImagePlus,
  transcribe_audio: AudioLines,
}

const VERBS: Record<string, string> = {
  list_files: 'Looked at',
  glob_files: 'Found files matching',
  read_file: 'Read',
  search_files: 'Searched for',
  update_todos: 'Planned',
  run_command: 'Ran',
  write_file: 'Wrote',
  edit_file: 'Changed',
  save_memory: 'Saved a lesson to',
  create_skill: 'Created a skill',
  delegate: 'Asked a helper to',
  orchestrate: 'Orchestrated',
  web_fetch: 'Fetched',
  browser_open: 'Opened',
  browser_snapshot: 'Looked at',
  browser_click: 'Clicked',
  browser_type: 'Typed into',
  browser_screenshot: 'Screenshotted',
  browser_close: 'Closed',
  app_screenshot: 'Looked at',
  create_image: 'Made an image',
  web_search: 'Searched the web for',
  desktop_launch: 'Opened',
  desktop_snapshot: 'Looked at the controls in',
  desktop_click: 'Clicked',
  desktop_type: 'Typed into',
  desktop_hotkey: 'Pressed',
  desktop_click_xy: 'Clicked the screen at',
  desktop_scroll: 'Scrolled',
  desktop_right_click: 'Right-clicked',
  desktop_double_click: 'Double-clicked',
  desktop_drag: 'Dragged',
  desktop_close: 'Closed',
  desktop_wait: 'Waited',
  semantic_search: 'Searched by meaning in',
  edit_image: 'Edited an image',
  transcribe_audio: 'Transcribed',
}

/** The files a reply touched, and any change still waiting for an answer. */
export function ToolSteps({
  steps,
  messageId,
  onApprove,
  onUndo,
  onUndoTurn,
  canApprove,
}: {
  steps: ToolStep[]
  messageId?: string
  onApprove?: (stepId: string, approve: boolean, content?: string) => void
  onUndo?: (stepId: string) => void
  /** Puts back every file this one reply changed. Absent on phones. */
  onUndoTurn?: (messageId: string) => void
  /** False on phones, which can’t reach the files on the PC. */
  canApprove: boolean
}) {
  const undoable = steps.filter((step) => changedAFile(step) && !step.undone).length
  return (
    <div className="mb-3 space-y-2">
      {onUndoTurn && messageId && undoable > 0 && (
        <div className="flex justify-end">
          <Button kind="quiet" className="h-7 px-2 text-xs" onClick={() => onUndoTurn(messageId)}>
            <Undo2 className="size-3.5" /> Undo all changes in this reply ({undoable})
          </Button>
        </div>
      )}
      {steps.map((step) => (
        <Step key={step.id} step={step} onApprove={onApprove} onUndo={onUndo} canApprove={canApprove} />
      ))}
    </div>
  )
}

function Step({
  step,
  onApprove,
  onUndo,
  canApprove,
}: {
  step: ToolStep
  onApprove?: (stepId: string, approve: boolean, content?: string) => void
  onUndo?: (stepId: string) => void
  canApprove: boolean
}) {
  const [open, setOpen] = useState(step.status === 'waiting')
  /** File body rebuilt from the hunks the user kept; undefined means "as proposed". */
  const [editedContent, setEditedContent] = useState<string | undefined>(undefined)
  const Icon = ICONS[step.name] ?? FileText
  const name = step.path ?? (typeof step.input.path === 'string' ? step.input.path : undefined)
  const waiting = step.status === 'waiting' && (PERMISSION_NAMES.has(step.name) || step.needsApproval === true)
  const label =
    step.name === 'search_files'
      ? `Searched for “${String(step.input.query ?? '')}”`
      : step.name === 'run_command'
        ? `Ran ${String(step.input.command ?? '')}`
        : step.name === 'save_memory'
          ? 'Saved a lesson to memory'
          : step.name === 'create_skill'
            ? `Created the skill “${String(step.input.name ?? '')}”`
            : step.name === 'delegate'
              ? `Helper: “${String(step.input.task ?? '')}”`
            : step.name === 'orchestrate'
              ? `Orchestrating: “${String(step.input.goal ?? '')}”`
              : step.name === 'browser_open' || step.name === 'web_fetch'
                ? `${VERBS[step.name]} ${hostOf(String(step.input.url ?? ''))}`
                : step.name === 'browser_click' || step.name === 'browser_type'
                  ? `${VERBS[step.name]} ${String(step.input.target ?? 'the page')}`
                  : step.name === 'browser_snapshot'
                    ? 'Looked at the browser page'
                    : step.name === 'browser_screenshot'
                      ? 'Took a screenshot of the browser'
                      : step.name === 'browser_close'
                        ? 'Closed the browser window'
                        : step.name === 'app_screenshot'
                          ? `Looked at ${String(step.input.target ?? 'the screen')}`
                          : step.name === 'create_image'
                            ? `“${String(step.input.prompt ?? '')}”`
                            : step.name === 'web_search'
                              ? `“${String(step.input.query ?? '')}”`
                              : step.name === 'desktop_launch'
                                ? String(step.input.app ?? 'an app')
                                : step.name === 'desktop_snapshot'
                                  ? String(step.input.target ?? 'the focused window')
                                  : step.name === 'desktop_click' || step.name === 'desktop_type'
                                    ? `[${String(step.input.target ?? '?')}]`
                                    : step.name === 'desktop_hotkey'
                                      ? String(step.input.keys ?? '')
                                      : step.name === 'desktop_click_xy'
                                        ? `${String(step.input.x ?? '?')}, ${String(step.input.y ?? '?')}`
                                        : step.name === 'desktop_scroll'
                                          ? String(step.input.direction ?? '')
                                          : step.name === 'desktop_right_click' || step.name === 'desktop_double_click'
                                            ? step.input.target != null
                                              ? `[${String(step.input.target)}]`
                                              : `${String(step.input.x ?? '?')}, ${String(step.input.y ?? '?')}`
                                            : step.name === 'desktop_drag'
                                              ? `from ${String(step.input.fromX ?? '?')}, ${String(step.input.fromY ?? '?')} to ${String(step.input.toX ?? '?')}, ${String(step.input.toY ?? '?')}`
                                              : step.name === 'desktop_close'
                                                ? String(step.input.target ?? '')
                                                : step.name === 'desktop_wait'
                                                  ? `${String(step.input.ms ?? '')} ms`
                                                  : step.name === 'semantic_search'
                                                    ? `“${String(step.input.query ?? '')}”`
                                                    : step.name === 'edit_image'
                                                      ? `“${String(step.input.prompt ?? '')}”`
                                                      : step.name === 'transcribe_audio'
                                                        ? String(step.input.path ?? '')
                              : step.name.startsWith('mcp_')
                                ? step.name.replace(/^mcp_/, '').replace(/_/g, ' ')
                        : `${VERBS[step.name] ?? step.name} ${name ?? 'the folder'}`

  return (
    <div
      className={cn(
        'overflow-hidden rounded-xl border',
        waiting ? 'border-blue bg-raised' : 'border-line bg-ground/60',
      )}
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm"
      >
        <Icon className={cn('size-4 shrink-0', waiting || step.status === 'running' ? 'animate-pulse text-blue' : 'text-muted')} />
        <span className={cn('min-w-0 flex-1 truncate', step.status === 'failed' && 'text-red')}>
          {step.status === 'rejected'
            ? step.name === 'run_command'
              ? 'Didn’t run: '
              : step.name.startsWith('browser_') ||
                  step.name === 'delegate' ||
                  step.name === 'orchestrate' ||
                  step.name === 'web_fetch' ||
                  step.name === 'web_search' ||
                  step.name === 'app_screenshot' ||
                  step.name === 'create_image' ||
                  step.name === 'edit_image' ||
                  step.name === 'transcribe_audio' ||
                  step.name.startsWith('desktop_') ||
                  step.name.startsWith('mcp_')
                ? 'Not done: '
                : 'Not changed: '
            : ''}
          {label}
          {step.undone && ' (undone)'}
        </span>
        {step.auto && (
          <span className="shrink-0 rounded-full bg-blue/10 px-1.5 py-0.5 text-[11px] font-medium text-blue" title="Ran without asking, because auto-approve is on">
            Auto
          </span>
        )}
        {step.edited && (
          <span className="shrink-0 rounded-full bg-blue/10 px-1.5 py-0.5 text-[11px] font-medium text-blue" title="You chose which parts of this change were applied">
            Edited
          </span>
        )}
        {step.status === 'done' && !step.undone && <Check className="size-4 shrink-0 text-muted" />}
        {step.status === 'rejected' && <X className="size-4 shrink-0 text-muted" />}
        {step.status === 'failed' && <X className="size-4 shrink-0 text-red" />}
        <ChevronRight className={cn('size-4 shrink-0 text-muted transition-transform', open && 'rotate-90')} />
      </button>

      {open && (
        <div className="space-y-2 border-t border-line px-3 py-2.5">
          {isChange(step) && <Difference step={step} onEditedContent={waiting ? setEditedContent : undefined} />}
          {step.name === 'update_todos' && <Todos step={step} />}
          {!isChange(step) && step.name !== 'update_todos' && step.result && (
            <pre className="max-h-56 overflow-auto text-xs leading-relaxed whitespace-pre-wrap text-muted wrap-anywhere">
              {step.result}
            </pre>
          )}
          {step.image && (
            <img src={step.image} alt="Browser screenshot" className="max-h-64 w-auto rounded-lg border border-line" />
          )}
          {step.status === 'failed' && step.result && <p className="text-sm text-red">{step.result}</p>}
          {step.status === 'rejected' && <p className="text-sm text-muted">{step.result}</p>}
        </div>
      )}

      {waiting && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2.5">
          <p className="mr-auto text-sm">
            {canApprove ? approvalWords(step).question : 'Approve this in Hermes on your PC.'}
          </p>
          {canApprove && onApprove && (
            <>
              <Button className="h-8" onClick={() => onApprove(step.id, false)}>
                {approvalWords(step).no}
              </Button>
              <Button
                kind="primary"
                className="h-8"
                onClick={() => {
                  if (editedContent === undefined) {
                    onApprove(step.id, true)
                  } else {
                    // Everything unticked: the file stays as it is, which is a refusal.
                    const beforeText = step.created ? '' : (step.before ?? '')
                    if (editedContent === beforeText) onApprove(step.id, false)
                    else onApprove(step.id, true, editedContent)
                  }
                }}
              >
                {editedContent !== undefined ? 'Apply selected' : approvalWords(step).yes}
              </Button>
            </>
          )}
        </div>
      )}

      {!waiting && canApprove && onUndo && !step.undone && changedAFile(step) && (
        <div className="border-t border-line px-3 py-2">
          <Button kind="quiet" className="h-8 px-2" onClick={() => onUndo(step.id)}>
            <Undo2 className="size-4" />
            {step.created ? 'Delete this new file' : 'Put the file back'}
          </Button>
        </div>
      )}
    </div>
  )
}

/** Mirrors the main process's PERMISSION_TOOLS: steps that wait for the user's say-so. */
const PERMISSION_NAMES = new Set([
  'write_file',
  'edit_file',
  'save_memory',
  'create_skill',
  'run_command',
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
  'edit_image',
  'transcribe_audio',
])

/** The words for asking before a step happens, by what kind of step it is. */
function approvalWords(step: ToolStep): { question: string; yes: string; no: string } {
  if (step.name === 'run_command') return { question: 'Run this on your PC?', yes: 'Run it', no: 'Don’t run it' }
  if (step.name === 'delegate') return { question: 'Send a helper to look into this?', yes: 'Send the helper', no: 'Don’t send it' }
  if (step.name === 'orchestrate') return { question: 'Fan this goal out to parallel helper workers?', yes: 'Orchestrate it', no: 'Don’t orchestrate' }
  if (step.name.startsWith('browser_'))
    return { question: 'Let Hermes do this in its browser window?', yes: 'Allow it', no: 'Don’t allow it' }
  if (step.name === 'web_fetch') return { question: 'Fetch this page?', yes: 'Fetch it', no: 'Don’t fetch it' }
  if (step.name === 'web_search') return { question: 'Search the web for this?', yes: 'Search', no: 'Don’t search' }
  if (step.name === 'app_screenshot')
    return { question: 'Let Hermes look at your screen?', yes: 'Show it', no: 'Don’t show it' }
  if (step.name === 'create_image') return { question: 'Generate this image?', yes: 'Make it', no: 'Don’t make it' }
  if (step.name.startsWith('mcp_'))
    return { question: 'Let Hermes use this tool server?', yes: 'Allow it', no: 'Don’t allow it' }
  if (step.name === 'desktop_launch') return { question: 'Open this app?', yes: 'Open it', no: 'Don’t open it' }
  if (step.name === 'desktop_snapshot')
    return { question: 'Let Hermes read this window’s controls?', yes: 'Show them', no: 'Don’t show them' }
  if (step.name === 'desktop_close') return { question: 'Close this app?', yes: 'Close it', no: 'Don’t close it' }
  if (step.name.startsWith('desktop_'))
    return { question: 'Let Hermes do this in your app?', yes: 'Allow it', no: 'Don’t allow it' }
  if (step.name === 'edit_image') return { question: 'Edit this image?', yes: 'Edit it', no: 'Don’t edit it' }
  if (step.name === 'transcribe_audio') return { question: 'Transcribe this audio?', yes: 'Transcribe', no: 'Don’t transcribe' }
  return { question: 'Let this change be made?', yes: 'Make the change', no: 'Don’t change it' }
}

/** The host part of a URL, for step labels. The raw text when it isn't one. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

const isChange = (step: ToolStep) =>
  step.name === 'write_file' || step.name === 'edit_file' || step.name === 'save_memory' || step.name === 'create_skill'

const changedAFile = (step: ToolStep) => step.status === 'done' && (step.before !== undefined || step.created === true)

/** The plan a reply set itself, with each step ticked off as it went. */
function Todos({ step }: { step: ToolStep }) {
  const todos = Array.isArray(step.input.todos) ? (step.input.todos as { content?: unknown; status?: unknown }[]) : []
  if (todos.length === 0) return null
  return (
    <ul className="space-y-1.5">
      {todos.map((todo, index) => (
        <li key={index} className="flex items-start gap-2 text-sm">
          {todo.status === 'done' ? (
            <Check className="mt-0.5 size-4 shrink-0 text-blue" />
          ) : (
            <span className="mt-1.5 size-2.5 shrink-0 rounded-full border border-current text-muted max-sm:size-2" />
          )}
          <span className={todo.status === 'done' ? 'text-muted line-through' : todo.status === 'in_progress' ? 'font-medium' : 'text-muted'}>
            {String(todo.content ?? '')}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Splits diff lines into hunks: runs of changes separated by untouched lines. */
function hunksOf(ops: DiffLine[]): DiffLine[][] {
  const hunks: DiffLine[][] = []
  let current: DiffLine[] | null = null
  for (const line of ops) {
    if (line.kind === 'same') {
      current = null
      continue
    }
    if (!current) {
      current = []
      hunks.push(current)
    }
    current.push(line)
  }
  return hunks
}

/** Rebuilds the file with only the kept hunks applied. */
function applyHunks(ops: DiffLine[], rejected: ReadonlySet<number>): string {
  const out: string[] = []
  let hunk = -1
  let inChange = false
  for (const line of ops) {
    if (line.kind === 'same') {
      inChange = false
      out.push(line.text)
      continue
    }
    if (!inChange) {
      hunk++
      inChange = true
    }
    if (line.kind === 'added' && !rejected.has(hunk)) out.push(line.text)
    if (line.kind === 'removed' && rejected.has(hunk)) out.push(line.text)
  }
  return out.join('\n')
}

/** Shows what the file holds now and what it would hold afterwards. */
function Difference({
  step,
  onEditedContent,
}: {
  step: ToolStep
  /** While waiting, reports the file rebuilt from the unticked hunks (undefined = as proposed). */
  onEditedContent?: (content: string | undefined) => void
}) {
  const [open, setOpen] = useState(step.status === 'waiting')
  const [rejected, setRejected] = useState<ReadonlySet<number>>(new Set())
  const after = proposed(step)
  const before = step.created ? '' : (step.before ?? '')
  if (after === null) return null
  const interactive =
    step.status === 'waiting' && (step.name === 'write_file' || step.name === 'edit_file')
  const ops = lineDiff(before, after)

  // Report the rebuilt content whenever the kept set changes. `ops` is stable
  // for one step (before/proposed don't move while it waits).
  useEffect(() => {
    if (!interactive || !onEditedContent) return
    onEditedContent(rejected.size ? applyHunks(ops, rejected) : undefined)
  }, [rejected, interactive, onEditedContent])

  const lines = onlyChanges(ops)
  const added = lines.filter((line) => line.kind === 'added').length
  const removed = lines.filter((line) => line.kind === 'removed').length
  const hunks = hunksOf(ops)
  const toggle = (index: number) =>
    setRejected((prev) => {
      const next = new Set(prev)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })

  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} className="flex items-center gap-2 text-xs text-muted hover:text-ink">
        <span className="font-mono">
          {step.path ?? ''}
          {added > 0 && <span className="ml-2 text-blue">+{added}</span>}
          {removed > 0 && <span className="ml-1 text-red">−{removed}</span>}
        </span>
        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
      </button>
      {open && interactive && hunks.length > 1 && (
        <div className="mt-1.5 space-y-2">
          <p className="text-xs text-muted">Untick a change to leave that part of the file as it is.</p>
          {hunks.map((hunk, hunkIndex) => (
            <div key={hunkIndex} className="rounded-lg border border-line bg-surface">
              <label className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={!rejected.has(hunkIndex)}
                  onChange={() => toggle(hunkIndex)}
                  className="size-4 accent-blue"
                />
                Change {hunkIndex + 1}
                <span className="font-mono text-blue">+{hunk.filter((l) => l.kind === 'added').length}</span>
                <span className="font-mono text-red">−{hunk.filter((l) => l.kind === 'removed').length}</span>
              </label>
              <pre className="max-h-56 overflow-auto px-2 pb-2 text-xs leading-relaxed">
                {hunk.map((line, index) => (
                  <div
                    key={index}
                    className={cn(
                      'px-2 whitespace-pre-wrap wrap-anywhere',
                      line.kind === 'added' && 'bg-blue/10',
                      line.kind === 'removed' && 'bg-red/10 text-red',
                      rejected.has(hunkIndex) && 'opacity-40',
                    )}
                  >
                    <span className="mr-2 inline-block w-2 text-muted select-none">
                      {line.kind === 'added' ? '+' : '−'}
                    </span>
                    {line.text || ' '}
                  </div>
                ))}
              </pre>
            </div>
          ))}
        </div>
      )}
      {open && (!interactive || hunks.length <= 1) && (
        <pre className="mt-1.5 max-h-72 overflow-auto rounded-lg border border-line bg-surface text-xs leading-relaxed">
          {lines.map((line, index) =>
            line.kind === 'gap' ? (
              <div key={index} className="px-2 py-0.5 text-muted select-none">
                …
              </div>
            ) : (
              <div
                key={index}
                className={cn(
                  'px-2 whitespace-pre-wrap wrap-anywhere',
                  line.kind === 'added' && 'bg-blue/10',
                  line.kind === 'removed' && 'bg-red/10 text-red',
                )}
              >
                <span className="mr-2 inline-block w-2 text-muted select-none">
                  {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}
                </span>
                {line.text || ' '}
              </div>
            ),
          )}
        </pre>
      )}
    </div>
  )
}

/** What the file would look like once this step has run. */
function proposed(step: ToolStep): string | null {
  if (step.name === 'write_file') return typeof step.input.content === 'string' ? step.input.content : null
  if (step.name === 'save_memory') {
    const note = typeof step.input.note === 'string' ? step.input.note.trim() : ''
    if (!note) return null
    const stamp = new Date().toISOString().slice(0, 10)
    const entry = `- (${stamp}) ${note}`
    const before = step.before ?? ''
    return before ? `${before.replace(/\s*$/, '')}\n${entry}\n` : `# What this folder has learned\n\n${entry}\n`
  }
  if (step.name === 'create_skill') {
    const title = typeof step.input.name === 'string' ? step.input.name.trim() : ''
    const steps = typeof step.input.instructions === 'string' ? step.input.instructions.trim() : ''
    if (!title || !steps) return null
    const slug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'skill'
    const about = typeof step.input.description === 'string' && step.input.description.trim() ? step.input.description.trim() : title
    return `---\nname: ${slug}\ndescription: ${about}\n---\n\n# ${title}\n\n${steps}\n`
  }
  if (step.name === 'edit_file') {
    const before = step.before ?? ''
    const find = typeof step.input.find === 'string' ? step.input.find : ''
    const replace = typeof step.input.replace === 'string' ? step.input.replace : ''
    if (!find) return null
    const at = before.indexOf(find)
    return at < 0 ? before : before.slice(0, at) + replace + before.slice(at + find.length)
  }
  return null
}
