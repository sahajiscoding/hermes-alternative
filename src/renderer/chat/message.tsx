import { memo, useDeferredValue, useState } from 'react'
import { Check, Copy, Pencil, RotateCcw } from 'lucide-react'
import type { ChatMessage } from '../../shared/types'
import { useCopy } from '../lib/copy'
import { cn } from '../lib/utils'
import { Button, IconButton, Problem } from '../ui'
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
}: {
  message: ChatMessage
  /** Just sent, as opposed to loaded from an earlier chat. */
  fresh: boolean
  canEdit: boolean
  onEdit: (id: string, text: string) => Promise<boolean>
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
      </div>
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-tint px-4 py-2.5 leading-relaxed whitespace-pre-wrap wrap-anywhere">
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
}: {
  message: ChatMessage
  model: string
  streaming: boolean
  last: boolean
  showThinking: boolean
  /** False on phones, which can’t reach the files on the PC. */
  canApprove: boolean
  onRetry?: () => void
  onApprove?: (stepId: string, approve: boolean) => void
  onUndo?: (stepId: string) => void
}) {
  // Lets typing and scrolling win over re-rendering a long reply on every chunk.
  const text = useDeferredValue(message.content)
  const thinking = useDeferredValue(message.thinking ?? '')
  const steps = message.steps ?? []
  const thinkingNow = streaming && !!thinking && !text
  return (
    <div className="group">
      <div className="mb-2 flex items-center gap-2.5 text-sm" title={new Date(message.createdAt).toLocaleString()}>
        <Wing beating={streaming} />
        <span className="truncate font-medium">{model}</span>
        {streaming && !message.content && <span className="shrink-0 text-muted">{thinkingNow ? 'is thinking' : 'is replying'}</span>}
        {message.cutOff === 'stopped' && <span className="shrink-0 text-muted">stopped early</span>}
      </div>
      {showThinking && thinking && <Thinking text={thinking} streaming={thinkingNow} />}
      {steps.length > 0 && <ToolSteps steps={steps} canApprove={canApprove} onApprove={onApprove} onUndo={onUndo} />}
      {text && <Markdown text={text} />}
      {message.error && <Problem className={cn(text && 'mt-3')}>{message.error}</Problem>}
      {message.cutOff === 'length' && (
        <p className="mt-3 text-sm text-muted">This reply reached the model’s length limit. Ask it to continue for the rest.</p>
      )}
      {!streaming && (
        <div className={cn('mt-1.5 -ml-2 flex', !last && revealed)}>
          {message.content && <CopyButton text={message.content} />}
          {onRetry && (
            <IconButton label="Try again" onClick={onRetry}>
              <RotateCcw />
            </IconButton>
          )}
        </div>
      )}
    </div>
  )
})
