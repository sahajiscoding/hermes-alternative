import { useState } from 'react'
import { Brain, Check, ChevronRight, FileText, FolderOpen, Pencil, Search, Undo2, X } from 'lucide-react'
import type { ToolStep } from '../../shared/types'
import { lineDiff, onlyChanges } from '../lib/diff'
import { cn } from '../lib/utils'
import { Button } from '../ui'

/** What the model thought before it answered. Folded away once there is an answer. */
export function Thinking({ text, streaming }: { text: string; streaming: boolean }) {
  const [open, setOpen] = useState(false)
  // While it is still thinking there is nothing else to read, so it stays open.
  const shown = streaming || open
  return (
    <div className="mb-3 overflow-hidden rounded-xl border border-line bg-ground/60">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={shown}
        className="flex w-full items-center gap-2 px-3 py-2 text-sm text-muted hover:text-ink"
      >
        <Brain className={cn('size-4 shrink-0', streaming && 'animate-pulse text-blue')} />
        <span className="flex-1 text-left">{streaming ? 'Thinking…' : 'What it was thinking'}</span>
        <ChevronRight className={cn('size-4 shrink-0 transition-transform', shown && 'rotate-90')} />
      </button>
      {shown && (
        <p className="max-h-64 overflow-y-auto border-t border-line px-3 py-2.5 text-sm leading-relaxed whitespace-pre-wrap text-muted wrap-anywhere">
          {text}
        </p>
      )}
    </div>
  )
}

const ICONS: Record<string, typeof FileText> = {
  list_files: FolderOpen,
  read_file: FileText,
  search_files: Search,
  write_file: FileText,
  edit_file: Pencil,
}

const VERBS: Record<string, string> = {
  list_files: 'Looked at',
  read_file: 'Read',
  search_files: 'Searched for',
  write_file: 'Wrote',
  edit_file: 'Changed',
}

/** The files a reply touched, and any change still waiting for an answer. */
export function ToolSteps({
  steps,
  onApprove,
  onUndo,
  canApprove,
}: {
  steps: ToolStep[]
  onApprove?: (stepId: string, approve: boolean) => void
  onUndo?: (stepId: string) => void
  /** False on phones, which can’t reach the files on the PC. */
  canApprove: boolean
}) {
  return (
    <div className="mb-3 space-y-2">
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
  onApprove?: (stepId: string, approve: boolean) => void
  onUndo?: (stepId: string) => void
  canApprove: boolean
}) {
  const [open, setOpen] = useState(step.status === 'waiting')
  const Icon = ICONS[step.name] ?? FileText
  const name = step.path ?? (typeof step.input.path === 'string' ? step.input.path : undefined)
  const waiting = step.status === 'waiting' && isChange(step)
  const label = `${VERBS[step.name] ?? step.name} ${
    step.name === 'search_files' ? `“${String(step.input.query ?? '')}”` : (name ?? 'the folder')
  }`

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
        <Icon className={cn('size-4 shrink-0', waiting ? 'text-blue' : 'text-muted')} />
        <span className={cn('min-w-0 flex-1 truncate', step.status === 'failed' && 'text-red')}>
          {step.status === 'rejected' ? 'Not changed: ' : ''}
          {label}
          {step.undone && ' (undone)'}
        </span>
        {step.status === 'done' && !step.undone && <Check className="size-4 shrink-0 text-muted" />}
        {step.status === 'rejected' && <X className="size-4 shrink-0 text-muted" />}
        {step.status === 'failed' && <X className="size-4 shrink-0 text-red" />}
        <ChevronRight className={cn('size-4 shrink-0 text-muted transition-transform', open && 'rotate-90')} />
      </button>

      {open && (
        <div className="space-y-2 border-t border-line px-3 py-2.5">
          {isChange(step) && <Difference step={step} />}
          {!isChange(step) && step.result && (
            <pre className="max-h-56 overflow-auto text-xs leading-relaxed whitespace-pre-wrap text-muted wrap-anywhere">
              {step.result}
            </pre>
          )}
          {step.status === 'failed' && step.result && <p className="text-sm text-red">{step.result}</p>}
          {step.status === 'rejected' && <p className="text-sm text-muted">{step.result}</p>}
        </div>
      )}

      {waiting && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2.5">
          <p className="mr-auto text-sm">
            {canApprove ? 'Let this change be made?' : 'Approve this change in Hermes on your PC.'}
          </p>
          {canApprove && onApprove && (
            <>
              <Button className="h-8" onClick={() => onApprove(step.id, false)}>
                Don’t change it
              </Button>
              <Button kind="primary" className="h-8" onClick={() => onApprove(step.id, true)}>
                Make the change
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

const isChange = (step: ToolStep) => step.name === 'write_file' || step.name === 'edit_file'

const changedAFile = (step: ToolStep) => step.status === 'done' && (step.before !== undefined || step.created === true)

/** Shows what the file holds now and what it would hold afterwards. */
function Difference({ step }: { step: ToolStep }) {
  const [open, setOpen] = useState(step.status === 'waiting')
  const after = proposed(step)
  const before = step.created ? '' : (step.before ?? '')
  if (after === null) return null
  const lines = onlyChanges(lineDiff(before, after))
  const added = lines.filter((line) => line.kind === 'added').length
  const removed = lines.filter((line) => line.kind === 'removed').length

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
      {open && (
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
