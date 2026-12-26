import { memo, useDeferredValue, useEffect, useMemo, useState } from 'react'
import { Check, Copy, FileText, FolderDown, GitFork, Pencil, RotateCcw, Square, Volume2 } from 'lucide-react'
import { extractArtifacts } from '../../shared/artifacts'
import { estimateCost, formatCost } from '../../shared/pricing'
import type { ArtifactFile, ChatMessage, PricePer1M, ToolStep } from '../../shared/types'
import { useCopy } from '../lib/copy'
import { cn } from '../lib/utils'
import { Button, IconButton, Modal, Problem, fieldClass } from '../ui'
import type { ApplyCodeDraft } from './markdown'
import { Markdown } from './markdown'
import { Thinking, ToolSteps } from './tool-steps'
import { Wing } from './wing'

function CopyButton({ text }: { text: string }) {
  const [copied, copy] = useCopy()
  return (
    <IconButton label={copied ? 'Copied' : 'Copy'} onClick={() => copy(text)}>
      {copied ? <Check /> : <Copy />}
    </IconButton>
  )
}

// Hidden until pointed at or focused. Touch screens have no hover, so there they stay visible.
const revealed =
  'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100'

export const UserMessage = memo(function UserMessage({
  message,
  fresh,
  canEdit,
  onEdit,
  onFork,
}: {
  message: ChatMessage
  /** Just sent, as opposed to loaded from an earlier chat. */
  fresh: boolean
  canEdit: boolean
  onEdit: (id: string, text: string) => Promise<boolean>
  /** Branch a copy of the chat from this message onward. Absent while a reply is running. */
  onFork?: (id: string) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)

  if (draft !== null) {
    const save = async () => {
      if (draft.trim() && (await onEdit(message.id, draft))) setDraft(null)
    }
    return (
      <div className="rounded-2xl border border-blue bg-raised p-3.5 shadow-sm">
        <textarea
          autoFocus
          aria-label="Edit message"
          value={draft}
          rows={Math.min(12, draft.split('\n').length + 1)}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setDraft(null)
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void save()
          }}
          className="w-full resize-none bg-transparent outline-none"
        />
        <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
          <p className="mr-auto text-xs text-muted">Everything after this message will be replaced.</p>
          <Button onClick={() => setDraft(null)}>Cancel</Button>
          <Button kind="primary" disabled={!draft.trim() || !canEdit} onClick={save}>
            Send again
          </Button>
        </div>
      </div>
    )
  }

  return (
    // The buttons sit beside the message, or below it on touch screens, where they are always visible.
    <div className={cn('group flex items-center justify-end gap-1 pointer-coarse:flex-col-reverse pointer-coarse:items-end', fresh && 'animate-rise')}>
      <div className={cn('flex shrink-0', revealed)}>
        <CopyButton text={message.content} />
        {canEdit && (
          <IconButton label="Edit" onClick={() => setDraft(message.content)}>
            <Pencil />
          </IconButton>
        )}
        {onFork && (
          <IconButton label="Fork chat from here" onClick={() => onFork(message.id)}>
            <GitFork />
          </IconButton>
        )}
      </div>
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-tint px-4 py-2.5 leading-relaxed whitespace-pre-wrap wrap-anywhere">
        {message.attachments && message.attachments.length > 0 && (
          <div className={cn('flex flex-wrap gap-1.5', message.content && 'mb-2')}>
            {message.attachments.map((att, index) =>
              att.kind === 'image' && att.dataUrl ? (
                <img key={index} src={att.dataUrl} alt={att.name} className="max-h-44 max-w-full rounded-lg border border-line/60 object-contain" />
              ) : (
                <span key={index} className="inline-flex items-center gap-1.5 rounded-lg bg-surface/80 px-2 py-1 text-xs">
                  <FileText className="size-3.5 shrink-0 text-muted" />
                  {att.name}
                </span>
              ),
            )}
          </div>
        )}
        {message.content}
      </div>
    </div>
  )
})

export const AssistantMessage = memo(function AssistantMessage({
  message,
  model,
  streaming,
  last,
  showThinking,
  canApprove,
  onRetry,
  onApprove,
  onUndo,
  onUndoTurn,
  onSaveFiles,
  onFork,
  onApplyCode,
  pricing,
}: {
  message: ChatMessage
  model: string
  streaming: boolean
  last: boolean
  showThinking: boolean
  /** False on phones, which can’t reach the files on the PC. */
  canApprove: boolean
  onRetry?: () => void
  /** Branch a copy of the chat ending at this reply. Absent while a reply is running. */
  onFork?: () => void
  onApprove?: (stepId: string, approve: boolean, content?: string) => void
  onUndo?: (stepId: string) => void
  onUndoTurn?: (messageId: string) => void
  /** Ask where this reply’s files should live, then save them there. Absent on phones. */
  onSaveFiles?: (files: ArtifactFile[]) => void
  /** Per-model price overrides, for the estimated cost beside the token count. */
  onApplyCode?: (draft: ApplyCodeDraft) => void
  pricing?: Record<string, PricePer1M>
}) {
  // Lets typing and scrolling win over re-rendering a long reply on every chunk.
  const text = useDeferredValue(message.content)
  const thinking = useDeferredValue(message.thinking ?? '')
  const steps = message.steps ?? []
  const artifacts = useMemo(() => extractArtifacts(message.content), [message.content])
  const [saving, setSaving] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  useEffect(() => () => window.speechSynthesis?.cancel(), [])
  const toggleSpeech = () => {
    const synth = window.speechSynthesis
    if (speaking) {
      synth.cancel()
      setSpeaking(false)
      return
    }
    const utterance = new SpeechSynthesisUtterance(spokenText(message.content))
    utterance.lang = navigator.language
    utterance.onend = () => setSpeaking(false)
    utterance.onerror = () => setSpeaking(false)
    synth.cancel()
    synth.speak(utterance)
    setSpeaking(true)
  }
  const cost = message.model ? estimateCost(message.model, message.usage, pricing) : undefined
  const [names, setNames] = useState<string[]>([])
  const canSave = !streaming && !!onSaveFiles && artifacts.length > 0 && !message.error
  const thinkingNow = streaming && !!thinking && !text
  const activeStep = [...steps].reverse().find((step) => step.status === 'waiting' || step.status === 'running')
  const activity = activeStep
    ? activityOf(activeStep)
    : thinkingNow
      ? 'is thinking'
      : 'is replying'
  return (
    <div className="group">
      <div className="mb-2 flex items-center gap-2.5 text-sm" title={new Date(message.createdAt).toLocaleString()}>
        <Wing beating={streaming} />
        <span className="truncate font-medium">{model}</span>
        {streaming && (activeStep || !message.content) && (
          <span className="min-w-0 truncate text-muted">{activity}</span>
        )}
        {message.cutOff === 'stopped' && <span className="shrink-0 text-muted">stopped early</span>}
        {message.usage && (message.usage.inputTokens != null || message.usage.outputTokens != null) && (
          <span
            className="shrink-0 text-xs text-muted tabular-nums"
            title={`Tokens this reply used — ${message.usage.inputTokens?.toLocaleString() ?? '?'} in, ${message.usage.outputTokens?.toLocaleString() ?? '?'} out${cost != null ? ` · about ${formatCost(cost)} at listed prices` : ''}`}
          >
            {message.usage.inputTokens != null && `${shortNumber(message.usage.inputTokens)} in`}
            {message.usage.inputTokens != null && message.usage.outputTokens != null && ' · '}
            {message.usage.outputTokens != null && `${shortNumber(message.usage.outputTokens)} out`}
            {cost != null && ` · ≈ ${formatCost(cost)}`}
          </span>
        )}
      </div>
      {showThinking && thinking && <Thinking text={thinking} streaming={thinkingNow} />}
      {steps.length > 0 && (
        <ToolSteps
          steps={steps}
          messageId={message.id}
          canApprove={canApprove}
          onApprove={onApprove}
          onUndo={onUndo}
          onUndoTurn={onUndoTurn}
        />
      )}
      {text && <Markdown text={text} onApplyCode={onApplyCode} />}
      {message.error && <Problem className={cn(text && 'mt-3')}>{message.error}</Problem>}
      {message.cutOff === 'length' && (
        <p className="mt-3 text-sm text-muted">This reply reached the model’s length limit. Ask it to continue for the rest.</p>
      )}
      {!streaming && (
        <div className={cn('mt-1.5 -ml-2 flex items-center gap-1', !last && revealed)}>
          {message.content && <CopyButton text={message.content} />}
          {'speechSynthesis' in window && message.content && (
            <IconButton label={speaking ? 'Stop reading' : 'Read aloud'} onClick={toggleSpeech}>
              {speaking ? <Square className="fill-current" /> : <Volume2 />}
            </IconButton>
          )}
          {canSave && (
            <Button
              className="h-8 gap-1.5"
              title="Choose a folder and save this reply’s files there"
              onClick={() => {
                setNames(artifacts.map((file) => file.path))
                setSaving(true)
              }}
            >
              <FolderDown className="size-4" />
              {artifacts.length === 1 ? 'Save this file…' : `Save ${artifacts.length} files…`}
            </Button>
          )}
          {onRetry && (
            <IconButton label="Try again" onClick={onRetry}>
              <RotateCcw />
            </IconButton>
          )}
          {onFork && (
            <IconButton label="Fork chat from here" onClick={onFork}>
              <GitFork />
            </IconButton>
          )}
        </div>
      )}
      <Modal
        title="Where should this go?"
        description="Choose a folder next and these files are saved there. Rename them first if you like — folders in a name are made for you. Afterwards this chat can work in that folder directly."
        open={saving}
        onClose={() => setSaving(false)}
        className="max-w-lg"
      >
        <div className="mt-4 space-y-2">
          {artifacts.map((file, index) => (
            <div key={index} className="flex items-center gap-2">
              <input
                aria-label={`Name for file ${index + 1}`}
                value={names[index] ?? ''}
                onChange={(event) => setNames(names.map((name, at) => (at === index ? event.target.value : name)))}
                className={cn(fieldClass, 'min-w-0 flex-1 font-mono text-sm')}
              />
              <span className="shrink-0 text-xs text-muted">{file.content.length} chars</span>
            </div>
          ))}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => setSaving(false)}>Cancel</Button>
          <Button
            kind="primary"
            disabled={names.length !== artifacts.length || names.some((name) => !name.trim())}
            onClick={() => {
              setSaving(false)
              onSaveFiles?.(artifacts.map((file, index) => ({ ...file, path: names[index].trim() })))
            }}
          >
            Choose folder & save
          </Button>
        </div>
      </Modal>
    </div>
  )
})

/** What the reply is doing right now, in a phrase — shown instead of a bare spinner. */
function activityOf(step: ToolStep): string {
  switch (step.name) {
    case 'run_command':
      return `is running “${String(step.input.command ?? '')}”`
    case 'list_files':
      return 'is looking around the folder'
    case 'glob_files':
      return 'is finding files'
    case 'read_file':
      return `is reading ${String(step.input.path ?? 'a file')}`
    case 'search_files':
      return `is searching for “${String(step.input.query ?? '')}”`
    case 'update_todos':
      return 'is planning the work'
    case 'write_file':
      return `is writing ${String(step.input.path ?? 'a file')}`
    case 'edit_file':
      return `is changing ${String(step.input.path ?? 'a file')}`
    case 'save_memory':
      return 'is saving a lesson'
    case 'create_skill':
      return 'is writing up a skill'
    default:
      return 'is working'
  }
}


/** 1,234 → "1.2k", so a token count fits beside the model name. */
function shortNumber(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(value)
}

/** A reply as plain speech: code blocks are mentioned, not read out line by line. */
function spokenText(content: string): string {
  return content
    .replace(/```[\s\S]*?```/g, ' (a code block is omitted) ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' (an image) ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_>~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
