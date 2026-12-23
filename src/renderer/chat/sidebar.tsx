import { useEffect, useRef, useState, type RefObject } from 'react'
import { DropdownMenu } from 'radix-ui'
import { Ellipsis, Pencil, Pin, PinOff, Search, SquarePen, Trash2, X } from 'lucide-react'
import type { ConversationSummary } from '../../shared/types'
import icon from '../assets/icon.svg'
import type { Client } from '../client'
import { cn } from '../lib/utils'
import { Button, Confirm, IconButton, MenuItem, Stripe, popupClass } from '../ui'

interface Props {
  client: Client
  conversations: ConversationSummary[]
  openId: string | null
  search: RefObject<HTMLInputElement | null>
  onOpen: (id: string) => void
  onNew: () => void
  onClose: () => void
  run: (action: Promise<unknown>) => Promise<boolean>
  footer: React.ReactNode
}

export function Sidebar({ client, conversations, openId, search, onOpen, onNew, onClose, run, footer }: Props) {
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Set<string> | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<ConversationSummary | null>(null)

  useEffect(() => {
    if (!query.trim()) return setFound(null)
    let current = true
    const timer = setTimeout(() => {
      void run(
        client.searchConversations(query).then((results) => {
          if (current) setFound(new Set(results.map(({ id }) => id)))
        }),
      )
    }, 150)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [client, query, run])

  const visible = found ? conversations.filter(({ id }) => found.has(id)) : conversations

  return (
    <nav aria-label="Conversations" className="flex h-full flex-col">
      <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
        <img src={icon} alt="" className="size-7" />
        <span className="text-lg font-semibold">Hermes</span>
        <IconButton label="Close" onClick={onClose} className="ml-auto md:hidden">
          <X />
        </IconButton>
      </div>
      <div className="space-y-2 px-3 pb-2">
        <Button onClick={onNew} className="w-full justify-start px-3">
          <SquarePen className="size-4" />
          New chat
        </Button>
        <label className="flex h-9 items-center gap-2 rounded-lg px-3 text-muted focus-within:bg-surface focus-within:outline-2 focus-within:outline-blue">
          <Search className="size-4 shrink-0" />
          <input
            ref={search}
            type="search"
            aria-label="Search chats"
            placeholder="Search chats"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.key === 'Escape' && setQuery('')}
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-muted pointer-coarse:text-base"
          />
        </label>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {groups(visible).map(([label, entries]) => (
          <section key={label} aria-label={label}>
            <h2 className="px-3 pt-3 pb-1 text-xs text-muted">{label}</h2>
            <ul>
              {entries.map((entry) => (
                <li key={entry.id}>
                  {renaming === entry.id ? (
                    <RenameField
                      title={entry.title}
                      onDone={(title) => {
                        setRenaming(null)
                        if (title && title !== entry.title) void run(client.renameConversation(entry.id, title))
                      }}
                    />
                  ) : (
                    <Row
                      entry={entry}
                      open={entry.id === openId}
                      onOpen={() => onOpen(entry.id)}
                      onRename={() => setRenaming(entry.id)}
                      onPin={() => void run(client.setPinned(entry.id, !entry.pinned))}
                      onDelete={() => setDeleting(entry)}
                    />
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
        {visible.length === 0 && (
          <p className="px-3 py-3 text-sm text-muted">{found ? 'No chat contains that.' : 'Your chats will be listed here.'}</p>
        )}
      </div>

      <div className="space-y-1 border-t border-line p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</div>

      <Confirm
        open={deleting !== null}
        title="Delete this chat?"
        description={`“${deleting?.title}” will be deleted for good.`}
        action="Delete chat"
        onConfirm={() => void run(client.deleteConversation(deleting!.id))}
        onClose={() => setDeleting(null)}
      />
    </nav>
  )
}

function Row({
  entry,
  open,
  onOpen,
  onRename,
  onPin,
  onDelete,
}: {
  entry: ConversationSummary
  open: boolean
  onOpen: () => void
  onRename: () => void
  onPin: () => void
  onDelete: () => void
}) {
  return (
    <div className={cn('group flex items-center rounded-lg pr-1 hover:bg-hover has-data-[state=open]:bg-hover', open && 'bg-hover')}>
      <button
        type="button"
        onClick={onOpen}
        aria-current={open ? 'true' : undefined}
        title={entry.title}
        className={cn('min-w-0 flex-1 rounded-lg px-3 py-1.5 text-left text-sm pointer-coarse:py-2.5', open && 'font-medium')}
      >
        <span className="block truncate">{entry.title}</span>
      </button>
      {entry.busy && <Stripe className="mx-1 w-5 shrink-0 rounded-full" />}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <IconButton
            label={`Options for ${entry.title}`}
            className="size-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
          >
            <Ellipsis />
          </IconButton>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          {/* Renaming moves focus into the text field, so the menu mustn't pull it back. */}
          <DropdownMenu.Content align="start" sideOffset={4} onCloseAutoFocus={(event) => event.preventDefault()} className={cn(popupClass, 'min-w-40 p-1.5')}>
            <MenuItem onSelect={onRename}>
              <Pencil /> Rename
            </MenuItem>
            <MenuItem onSelect={onPin}>
              {entry.pinned ? <PinOff /> : <Pin />} {entry.pinned ? 'Unpin' : 'Pin'}
            </MenuItem>
            <MenuItem onSelect={onDelete} className="text-red [&_svg]:text-red">
              <Trash2 /> Delete
            </MenuItem>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )
}

function RenameField({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  // Escape removes the field, which also fires blur. Only the first of them counts.
  const done = useRef(false)
  const finish = (value: string | null) => {
    if (done.current) return
    done.current = true
    onDone(value)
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
      className="w-full rounded-lg bg-surface px-3 py-1.5 text-sm outline-2 -outline-offset-2 outline-blue pointer-coarse:text-base"
    />
  )
}

const DAY = 86_400_000

function groups(conversations: ConversationSummary[]): [string, ConversationSummary[]][] {
  const today = new Date().setHours(0, 0, 0, 0)
  const labelFor = ({ pinned, updatedAt }: ConversationSummary) => {
    if (pinned) return 'Pinned'
    if (updatedAt >= today) return 'Today'
    if (updatedAt >= today - DAY) return 'Yesterday'
    if (updatedAt >= today - 7 * DAY) return 'Last 7 days'
    return 'Older'
  }
  const result = new Map<string, ConversationSummary[]>()
  for (const entry of conversations) {
    const label = labelFor(entry)
    result.set(label, [...(result.get(label) ?? []), entry])
  }
  return [...result]
}
