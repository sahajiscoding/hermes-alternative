import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { DropdownMenu } from 'radix-ui'
import { ArrowUp, Check, ChevronDown, Square } from 'lucide-react'
import type { ChatMode } from '../../shared/types'
import { MODES, modeInfo } from '../lib/models'
import { cn } from '../lib/utils'
import { MenuItem, Stripe, popupClass } from '../ui'
import { pickerClass } from './model-picker'
import { MiniStamp, Stamp } from './stamp'

const touch = window.matchMedia('(pointer: coarse)').matches

interface Props {
  /** Dressed as an envelope with the mode's stamp on it, for the start of a chat. */
  envelope?: boolean
  initialText: string
  busy: boolean
  /** Why sending isn’t possible right now, if it isn’t. */
  blocked?: string
  mode: ChatMode
  modelPicker: ReactNode
  /** The folder this chat may work in, when there is one to show. */
  workspacePicker?: ReactNode
  onMode: (mode: ChatMode) => void
  onDraft: (text: string) => void
  onSend: (text: string) => Promise<boolean>
  onStop: () => void
}

export function Composer({
  envelope,
  initialText,
  busy,
  blocked,
  mode,
  modelPicker,
  workspacePicker,
  onMode,
  onDraft,
  onSend,
  onStop,
}: Props) {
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
      className={cn(
        'relative overflow-hidden rounded-2xl',
        envelope
          ? 'envelope shadow-xl shadow-black/15'
          : 'border border-line bg-raised shadow-sm transition-colors focus-within:border-blue',
      )}
    >
      {envelope && <Stamp key={mode} mode={mode} className="absolute top-3 right-3 h-20 rotate-3 animate-stick stamp-shadow sm:h-24" />}
      {busy && <Stripe className="absolute inset-x-0 top-0" />}
      <textarea
        ref={input}
        autoFocus={!touch}
        rows={envelope ? 4 : 1}
        aria-label="Message"
        placeholder={envelope ? modeInfo(mode).placeholder : 'Write a message'}
        value={text}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          // While composing (Hindi, Japanese…), Enter confirms the word. On touch keyboards it adds a line.
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || touch) return
          event.preventDefault()
          void send()
        }}
        className={cn(
          'block max-h-[40dvh] w-full resize-none bg-transparent px-4 pt-3.5 pb-1.5 leading-6 outline-none placeholder:text-muted',
          envelope && 'pr-24 text-lg/7 sm:pr-28',
        )}
      />
      <div className="flex items-center gap-1 p-2">
        {modelPicker}
        {/* A new chat has the stamps right below for this. */}
        {!envelope && <ModePicker mode={mode} onMode={onMode} />}
        {workspacePicker}
        <div className="ml-auto flex shrink-0 items-center gap-3">
          {busy ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop"
              title="Stop"
              className="grid size-9 place-items-center rounded-full border border-red/50 text-red transition-colors hover:bg-red/10 pointer-coarse:size-10"
            >
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!ready}
              aria-label="Send"
              title={blocked ?? 'Send'}
              className="grid size-9 place-items-center rounded-full bg-blue text-on-blue transition hover:brightness-110 active:scale-92 pointer-coarse:size-10 disabled:bg-hover disabled:text-muted"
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
      <DropdownMenu.Trigger aria-label={`Mode: ${modeInfo(mode).name}`} className={cn(pickerClass, 'shrink-0')}>
        <MiniStamp mode={mode} />
        <span className="max-sm:hidden">{modeInfo(mode).name}</span>
        <ChevronDown className="size-3.5 shrink-0" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side="top" align="start" sideOffset={8} collisionPadding={12} className={cn(popupClass, 'w-80 max-w-[calc(100vw-1.5rem)] p-1.5')}>
          {MODES.map(({ id, name, summary }) => (
            <MenuItem key={id} onSelect={() => onMode(id)} className="items-start gap-3">
              <Stamp mode={id} className="h-11! w-auto!" />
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
