import { useRef, type ReactNode } from 'react'
import { DropdownMenu } from 'radix-ui'
import { Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import type { ConversationSummary } from '../../shared/types'
import { cn } from '../lib/utils'
import { MenuItem, popupClass } from '../ui'

export interface ChatActions {
  onRename: (id: string, title: string) => void
  onPin: (id: string, pinned: boolean) => void
  onDelete: (chat: ConversationSummary) => void
}

/** Rename, pin and delete. `children` is the button that opens it. */
export function ChatMenu({ chat, actions, onStartRename, children }: {
  chat: ConversationSummary
  actions: ChatActions
  onStartRename: () => void
  children: ReactNode
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{children}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        {/* Renaming moves focus into the text field, so the menu mustn't pull it back. */}
        <DropdownMenu.Content align="start" sideOffset={4} collisionPadding={8} onCloseAutoFocus={(event) => event.preventDefault()} className={cn(popupClass, 'min-w-40 p-1.5')}>
          <MenuItem onSelect={onStartRename}>
            <Pencil /> Rename
          </MenuItem>
          <MenuItem onSelect={() => actions.onPin(chat.id, !chat.pinned)}>
            {chat.pinned ? <PinOff /> : <Pin />} {chat.pinned ? 'Unpin' : 'Pin'}
          </MenuItem>
          <MenuItem onSelect={() => actions.onDelete(chat)} className="text-red [&_svg]:text-red">
            <Trash2 /> Delete
          </MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/** Calls `onDone` once, with the new name or with null if nothing should change. */
export function RenameField({ title, onDone, className }: { title: string; onDone: (title: string | null) => void; className?: string }) {
  // Escape removes the field, which also fires blur. Only the first of them counts.
  const done = useRef(false)
  const finish = (value: string | null) => {
    if (done.current) return
    done.current = true
    onDone(value && value !== title ? value : null)
  }
  return (
    <input
      autoFocus
      aria-label="Chat name"
      defaultValue={title}
      maxLength={120}
      onFocus={(event) => event.target.select()}
      onBlur={(event) => finish(event.target.value.trim())}
      onKeyDown={(event) => {
        if (event.key === 'Enter') finish(event.currentTarget.value.trim())
        if (event.key === 'Escape') finish(null)
      }}
      className={cn(
        'no-drag w-full rounded-lg bg-surface px-3 py-1.5 text-sm outline-2 -outline-offset-2 outline-blue pointer-coarse:text-base',
        className,
      )}
    />
  )
}
