import { useState, useRef, type ReactNode } from 'react'
import { DropdownMenu } from 'radix-ui'
import { FileText, FileDown, Globe, Pencil, Pin, PinOff, Tags, Trash2 } from 'lucide-react'
import type { ConversationSummary } from '../../shared/types'
import { cn } from '../lib/utils'
import { Button, MenuItem, Modal, fieldClass, popupClass } from '../ui'

export interface ChatActions {
  onRename: (id: string, title: string) => void
  onPin: (id: string, pinned: boolean) => void
  onDelete: (chat: ConversationSummary) => void
  onTags: (id: string, tags: string[]) => void
  /** Exports one chat as Markdown or a web page. Absent on phones for PDF only. */
  onExport?: (id: string, format: 'md' | 'html') => void
  onExportPdf?: (id: string) => void
}

/** Rename, pin and delete. `children` is the button that opens it. */
export function ChatMenu({ chat, actions, onStartRename, children }: {
  chat: ConversationSummary
  actions: ChatActions
  onStartRename: () => void
  children: ReactNode
}) {
  const [tagsOpen, setTagsOpen] = useState(false)
  return (
    <>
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
          <MenuItem onSelect={() => setTagsOpen(true)}>
            <Tags /> Tags…
          </MenuItem>
          {actions.onExport && (
            <MenuItem onSelect={() => actions.onExport?.(chat.id, 'md')}>
              <FileText /> Export Markdown
            </MenuItem>
          )}
          {actions.onExport && (
            <MenuItem onSelect={() => actions.onExport?.(chat.id, 'html')}>
              <Globe /> Export HTML page
            </MenuItem>
          )}
          {actions.onExportPdf && (
            <MenuItem onSelect={() => actions.onExportPdf?.(chat.id)}>
              <FileDown /> Export PDF
            </MenuItem>
          )}
          <MenuItem onSelect={() => actions.onDelete(chat)} className="text-red [&_svg]:text-red">
            <Trash2 /> Delete
          </MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    <TagsModal chat={chat} open={tagsOpen} onClose={() => setTagsOpen(false)} onSave={(tags) => actions.onTags(chat.id, tags)} />
    </>
  )
}

/** Comma-separated tag editing for one chat. */
function TagsModal({ chat, open, onClose, onSave }: {
  chat: ConversationSummary
  open: boolean
  onClose: () => void
  onSave: (tags: string[]) => void
}) {
  const [draft, setDraft] = useState((chat.tags ?? []).join(', '))
  return (
    <Modal title="Chat tags" description={`Tags for “${chat.title}” — comma-separated. They show as filters above your chat list.`} open={open} onClose={onClose} className="max-w-md">
      {/* Remount per chat/open so the draft starts from the chat's tags. */}
      <TagsForm key={`${chat.id}:${open}`} initial={draft} onCancel={onClose} onSave={(tags) => { onSave(tags); onClose() }} />
    </Modal>
  )
}

function TagsForm({ initial, onCancel, onSave }: { initial: string; onCancel: () => void; onSave: (tags: string[]) => void }) {
  const [draft, setDraft] = useState(initial)
  return (
    <form
      className="mt-4"
      onSubmit={(event) => {
        event.preventDefault()
        onSave(draft.split(',').map((tag) => tag.trim()).filter(Boolean))
      }}
    >
      <input
        autoFocus
        aria-label="Tags, comma-separated"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder="work, ideas, trips"
        className={fieldClass}
      />
      <div className="mt-3 flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>Cancel</Button>
        <Button type="submit" kind="primary">Save tags</Button>
      </div>
    </form>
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
