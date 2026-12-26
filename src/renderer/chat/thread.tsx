import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ListChecks, Minimize2 } from 'lucide-react'
import type { ArtifactFile } from '../../shared/artifacts'
import type { Conversation, ProviderState } from '../../shared/types'
import { modelName } from '../lib/models'
import { Button } from '../ui'
import { AssistantMessage, UserMessage } from './message'

interface Props {
  conversation: Conversation
  providers: ProviderState[]
  /** False hides what a model thought, at the user's request in Settings. */
  showThinking: boolean
  /** False on phones, which can’t reach the files on the PC. */
  canApprove: boolean
  onEdit: (messageId: string, text: string) => Promise<boolean>
  onRetry: () => void
  onApprove: (stepId: string, approve: boolean) => void
  onUndo?: (stepId: string) => void
  /** Saves a reply's files into a folder the user picks. Absent on phones, and while busy. */
  onSaveFiles?: (files: ArtifactFile[]) => void
  /** Folds older turns into a summary. Desktop only; absent on phones. */
  onCompact?: () => void
}

/** Mount with the conversation id as `key`, so each one starts at its newest message. */
export function Thread({ conversation, providers, showThinking, canApprove, onEdit, onRetry, onApprove, onUndo, onSaveFiles, onCompact }: Props) {
  const { messages, busy } = conversation
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [away, setAway] = useState(false)
  // Sending the first message is what opens a new chat, so allow for that head start.
  const [openedAt] = useState(() => Date.now() - 1500)

  const toEnd = () => {
    following.current = true
    setAway(false)
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }

  // Follow the reply as it grows, unless the reader has scrolled up.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (following.current) scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
    })
    observer.observe(content.current!)
    observer.observe(scroller.current!)
    return () => observer.disconnect()
  }, [])

  // A new question always brings the reader back down.
  const lastQuestion = messages.findLast(({ role }) => role === 'user')?.id
  const canCompact = !busy && messages.length > 5 && (conversation.compactedCount ?? 0) < messages.length - 4
  useEffect(toEnd, [lastQuestion])

  const top = useRef(0)
  const onScroll = () => {
    const { scrollTop, scrollHeight, clientHeight } = scroller.current!
    const atEnd = scrollHeight - scrollTop - clientHeight < 60
    // Only scrolling up means "stop following". Growing content also fires this event.
    if (atEnd) following.current = true
    else if (scrollTop < top.current) following.current = false
    top.current = scrollTop
    setAway(!atEnd && !following.current)
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto">
        <div ref={content} className="mx-auto flex max-w-3xl flex-col gap-7 px-4 pt-6 pb-8 sm:px-6">
          {(conversation.plan || conversation.summary || canCompact) && (
            <div className="space-y-2">
              {conversation.plan && (
                <p className="flex items-center gap-2 text-sm text-blue">
                  <ListChecks className="size-4 shrink-0" />
                  Plan mode — Hermes reads and proposes, but won’t change files or run commands.
                </p>
              )}
              {conversation.summary && (
                <details className="rounded-2xl border border-line bg-raised px-4 py-3 text-sm">
                  <summary className="cursor-pointer text-muted">
                    Earlier turns compacted into a summary{conversation.compactedCount ? ` (${conversation.compactedCount} messages)` : ''} — Hermes carries this forward.
                  </summary>
                  <p className="mt-2 leading-relaxed whitespace-pre-wrap">{conversation.summary}</p>
                </details>
              )}
              {canCompact && onCompact && (
                <Button onClick={onCompact} className="gap-1.5" title="Replace the older turns with a summary, so long chats stay within the model's reach">
                  <Minimize2 className="size-4" />
                  Compact earlier turns
                </Button>
              )}
            </div>
          )}
          {messages.map((message, index) => {
            const last = index === messages.length - 1
            return message.role === 'user' ? (
              <UserMessage key={message.id} message={message} fresh={message.createdAt > openedAt} canEdit={!busy} onEdit={onEdit} />
            ) : (
              <AssistantMessage
                key={message.id}
                message={message}
                model={message.model ? modelName(message.model, providers) : 'Assistant'}
                streaming={busy && last}
                last={last}
                showThinking={showThinking}
                canApprove={canApprove}
                onRetry={last && !busy ? onRetry : undefined}
                onApprove={onApprove}
                onUndo={onUndo}
                onSaveFiles={busy ? undefined : onSaveFiles}
              />
            )
          })}
          {!busy && messages.at(-1)?.role === 'user' && (
            <div className="flex items-center gap-3 text-sm text-muted">
              Hermes closed before this was answered.
              <Button onClick={onRetry}>Get a reply</Button>
            </div>
          )}
        </div>
      </div>
      {away && (
        <Button onClick={toEnd} className="absolute inset-x-0 bottom-3 mx-auto w-fit animate-pop rounded-full shadow-lg">
          <ArrowDown className="size-4" />
          Newest
        </Button>
      )}
      <p role="status" className="sr-only">
        {busy ? 'Hermes is replying' : messages.at(-1)?.role === 'assistant' ? 'Reply finished' : ''}
      </p>
    </div>
  )
}
