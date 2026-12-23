import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { DropdownMenu } from 'radix-ui'
import { ArrowUp, Check, ChevronDown, Square } from 'lucide-react'
import type { ChatMode } from '../../shared/types'
import { MODES, modeName } from '../lib/models'
import { cn } from '../lib/utils'
import { MenuItem, Stripe, popupClass } from '../ui'
import { pickerClass } from './model-picker'

const touch = window.matchMedia('(pointer: coarse)').matches

interface Props {
  initialText: string
  busy: boolean
  /** Why sending isn’t possible right now, if it isn’t. */
  blocked?: string
  mode: ChatMode
  modelPicker: ReactNode
  onMode: (mode: ChatMode) => void
  onDraft: (text: string) => void
  onSend: (text: string) => Promise<boolean>
  onStop: () => void
}

export function Composer({ initialText, busy, blocked, mode, modelPicker, onMode, onDraft, onSend, onStop }: Props) {
  const [text, setText] = useState(initialText)
  const [sending, setSending] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const area = input.current!
    area.style.height = 'auto'
    area.style.height = `${area.scrollHeight}px`
  }, [text])

  const change = (value: string) => {
    setText(value)
    onDraft(value)
  }

  const ready = Boolean(text.trim()) && !busy && !blocked && !sending
  const send = async () => {
    if (!ready) return
    setSending(true)
    const sent = await onSend(text.trim())
    setSending(false)
    // A failed send leaves the text where it was.
    if (sent) change('')
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
      className="relative overflow-hidden rounded-xl border border-line bg-raised shadow-sm transition-colors focus-within:border-blue"
    >
      {busy && <Stripe className="absolute inset-x-0 top-0" />}
      <textarea
        ref={input}
        autoFocus={!touch}
        rows={1}
        aria-label="Message"
        placeholder="Write a message"
        value={text}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          // While composing (Hindi, Japanese…), Enter confirms the word. On touch keyboards it adds a line.
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || touch) return
          event.preventDefault()
          void send()
        }}
        className="block max-h-[40dvh] w-full resize-none bg-transparent px-4 pt-3.5 pb-1.5 leading-6 outline-none placeholder:text-muted"
      />
      <div className="flex items-center gap-1 p-2">
        {modelPicker}
        <ModePicker mode={mode} onMode={onMode} />
        <div className="ml-auto flex shrink-0 items-center gap-3">
          {busy ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop"
              title="Stop"
              className="grid size-9 place-items-center rounded-lg border border-red/50 text-red hover:bg-red/10"
            >
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!ready}
              aria-label="Send"
              title={blocked ?? 'Send'}
              className="grid size-9 place-items-center rounded-lg bg-blue text-on-blue transition hover:brightness-110 disabled:bg-hover disabled:text-muted"
            >
              <ArrowUp className="size-4.5" />
            </button>
          )}
        </div>
      </div>
    </form>
  )
}

function ModePicker({ mode, onMode }: { mode: ChatMode; onMode: (mode: ChatMode) => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger aria-label={`Mode: ${modeName(mode)}`} className={cn(pickerClass, 'shrink-0')}>
        {modeName(mode)}
        <ChevronDown className="size-3.5 shrink-0" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side="top" align="start" sideOffset={8} collisionPadding={12} className={cn(popupClass, 'w-80 max-w-[calc(100vw-1.5rem)] p-1.5')}>
          {MODES.map(({ id, name, summary }) => (
            <MenuItem key={id} onSelect={() => onMode(id)} className="items-start">
              <span className="flex-1">
                <span className="block font-medium">{name}</span>
                <span className="block text-muted">{summary}</span>
              </span>
              {id === mode && <Check className="mt-0.5 text-blue!" />}
            </MenuItem>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
