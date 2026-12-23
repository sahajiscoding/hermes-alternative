import { useEffect, useRef, useState } from 'react'
import { ArrowDown } from 'lucide-react'
import type { Conversation, ProviderState } from '../../shared/types'
import { modelName } from '../lib/models'
import { Button } from '../ui'
import { AssistantMessage, UserMessage } from './message'

interface Props {
  conversation: Conversation
  providers: ProviderState[]
  onEdit: (messageId: string, text: string) => Promise<boolean>
  onRetry: () => void
}

/** Mount with the conversation id as `key`, so each one starts at its newest message. */
export function Thread({ conversation, providers, onEdit, onRetry }: Props) {
  const { messages, busy } = conversation
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [away, setAway] = useState(false)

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
        <div ref={content} className="mx-auto flex max-w-3xl flex-col gap-4 px-4 pt-6 pb-8 sm:px-6">
          {messages.map((message, index) => {
            const last = index === messages.length - 1
            return message.role === 'user' ? (
              <UserMessage key={message.id} message={message} canEdit={!busy} onEdit={onEdit} />
            ) : (
              <AssistantMessage
                key={message.id}
                message={message}
                model={message.model ? modelName(message.model, providers) : 'Assistant'}
                streaming={busy && last}
                last={last}
                onRetry={last && !busy ? onRetry : undefined}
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
        <Button onClick={toEnd} className="absolute bottom-3 left-1/2 -translate-x-1/2 animate-pop shadow-lg">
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
