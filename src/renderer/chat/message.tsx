import { memo, useDeferredValue, useState } from 'react'
import { Check, Copy, Pencil, RotateCcw } from 'lucide-react'
import type { ChatMessage } from '../../shared/types'
import { useCopy } from '../lib/copy'
import { cn } from '../lib/utils'
import { Button, IconButton, Problem, Stripe } from '../ui'
import { Markdown } from './markdown'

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
  canEdit,
  onEdit,
}: {
  message: ChatMessage
  canEdit: boolean
  onEdit: (id: string, text: string) => Promise<boolean>
}) {
  const [draft, setDraft] = useState<string | null>(null)

  if (draft !== null) {
    const save = async () => {
      if (draft.trim() && (await onEdit(message.id, draft))) setDraft(null)
    }
    return (
      <div className="rounded-xl border border-blue bg-raised p-3">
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
    <div className="group flex flex-col items-end">
      <div className="max-w-[88%] rounded-xl rounded-br-sm bg-tint px-3.5 py-2.5 whitespace-pre-wrap wrap-anywhere">
        {message.content}
      </div>
      <div className={cn('mt-0.5 flex', revealed)}>
        <CopyButton text={message.content} />
        {canEdit && (
          <IconButton label="Edit" onClick={() => setDraft(message.content)}>
            <Pencil />
          </IconButton>
        )}
      </div>
    </div>
  )
})

export const AssistantMessage = memo(function AssistantMessage({
  message,
  model,
  streaming,
  last,
  onRetry,
}: {
  message: ChatMessage
  model: string
  streaming: boolean
  last: boolean
  onRetry?: () => void
}) {
  // Lets typing and scrolling win over re-rendering a long reply on every chunk.
  const text = useDeferredValue(message.content)
  return (
    <div className="group">
      {text && <Markdown text={text} />}
      {streaming && (
        <div className="mt-3 flex items-center gap-3 text-sm text-muted">
          <Stripe className="w-16 rounded-full" />
          {!message.content && `Waiting for ${model}`}
        </div>
      )}
      {message.error && <Problem className={cn(text && 'mt-3')}>{message.error}</Problem>}
      {message.cutOff === 'length' && (
        <p className="mt-3 text-sm text-muted">This reply reached the model’s length limit. Ask it to continue for the rest.</p>
      )}
      {!streaming && (
        <div className={cn('mt-1.5 -ml-2 flex min-h-8 items-center', !last && revealed)}>
          {message.content && <CopyButton text={message.content} />}
          {onRetry && (
            <IconButton label="Try again" onClick={onRetry}>
              <RotateCcw />
            </IconButton>
          )}
          <span className="ml-2 truncate text-xs text-muted" title={new Date(message.createdAt).toLocaleString()}>
            {model}
            {message.cutOff === 'stopped' && ', stopped early'}
          </span>
        </div>
      )}
    </div>
  )
})
