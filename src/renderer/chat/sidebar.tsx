import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { Ellipsis, Search, SquarePen, X } from 'lucide-react'
import type { ConversationSummary, Project } from '../../shared/types'
import icon from '../assets/icon.svg'
import type { Client } from '../client'
import { cn } from '../lib/utils'
import { IconButton, Shortcut, Stripe } from '../ui'
import { ChatMenu, RenameField, type ChatActions } from './chat-menu'

interface Props {
  client: Client
  conversations: ConversationSummary[]
  openId: string | null
  search: RefObject<HTMLInputElement | null>
  actions: ChatActions
  onOpen: (id: string) => void
  onNew: () => void
  onClose: () => void
  run: (action: Promise<unknown>) => Promise<boolean>
  footer: ReactNode
  /** Projects chats can belong to; enables the project filter chips. */
  projects?: Project[]
}

export function Sidebar({ client, conversations, openId, search, actions, onOpen, onNew, onClose, run, footer, projects = [] }: Props) {
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Set<string> | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [projectFilter, setProjectFilter] = useState<string | null>(null)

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

  const allTags = [...new Set(conversations.flatMap((chat) => chat.tags ?? []))].sort()
  const visible = (found ? conversations.filter(({ id }) => found.has(id)) : conversations).filter(
    (chat) =>
      (!tagFilter || chat.tags?.includes(tagFilter)) && (!projectFilter || chat.projectId === projectFilter),
  )

  return (
    <nav aria-label="Conversations" className="flex h-full flex-col">
      <div className="flex items-center gap-2.5 px-4 pt-3 pb-2 md:hidden">
        <img src={icon} alt="" className="size-7" />
        <span className="text-lg font-semibold">Hermes</span>
        <IconButton label="Close" onClick={onClose} className="ml-auto">
          <X />
        </IconButton>
      </div>
      <div className="space-y-0.5 px-2 pt-1 pb-2">
        <button
          type="button"
          onClick={onNew}
          aria-current={openId ? undefined : 'true'}
          className={cn(
            'group flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium transition-colors hover:bg-hover pointer-coarse:h-11 pointer-coarse:text-base',
            !openId && 'bg-hover',
          )}
        >
          <SquarePen className="size-4 text-blue" />
          New chat
          {client.desktop && <Shortcut>Ctrl N</Shortcut>}
        </button>
        <label className="group flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-muted transition-colors focus-within:bg-surface focus-within:outline-2 focus-within:outline-blue hover:bg-hover focus-within:hover:bg-surface pointer-coarse:h-11">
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
          {client.desktop && !query && <Shortcut>Ctrl K</Shortcut>}
        </label>
      </div>

      {projects.length > 0 && (
        <div className="flex flex-wrap gap-1 px-3 pt-1 pb-2" aria-label="Filter by project">
          {projects.map((project) => (
            <button
              key={project.id}
              type="button"
              aria-pressed={projectFilter === project.id}
              onClick={() => setProjectFilter((current) => (current === project.id ? null : project.id))}
              className={cn(
                'rounded-full border px-2 py-0.5 text-xs transition-colors',
                projectFilter === project.id ? 'border-blue/50 bg-blue/10 text-blue' : 'border-line text-muted hover:text-ink',
              )}
            >
              {project.name}
            </button>
          ))}
        </div>
      )}

      {allTags.length > 0 && (
        <div className="flex flex-wrap gap-1 px-3 pt-1 pb-2" aria-label="Filter by tag">
          {allTags.map((tag) => (
            <button
              key={tag}
              type="button"
              aria-pressed={tagFilter === tag}
              onClick={() => setTagFilter((current) => (current === tag ? null : tag))}
              className={cn(
                'rounded-full border px-2 py-0.5 text-xs transition-colors',
                tagFilter === tag ? 'border-blue/50 bg-blue/10 text-blue' : 'border-line text-muted hover:text-ink',
              )}
            >
              {tag}
            </button>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {groups(visible).map(([label, chats]) => (
          <section key={label} aria-label={label}>
            <h2 className="px-2.5 pt-3 pb-1 text-xs text-muted">{label}</h2>
            <ul className="space-y-px">
              {chats.map((chat) => (
                <li key={chat.id}>
                  {renaming === chat.id ? (
                    <RenameField
                      title={chat.title}
                      onDone={(title) => {
                        setRenaming(null)
                        if (title) actions.onRename(chat.id, title)
                      }}
                    />
                  ) : (
                    <Row
                      chat={chat}
                      open={chat.id === openId}
                      actions={actions}
                      projectName={projects.find((project) => project.id === chat.projectId)?.name}
                      onOpen={() => onOpen(chat.id)}
                      onStartRename={() => setRenaming(chat.id)}
                    />
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
        {visible.length === 0 && (
          <p className="px-2.5 py-3 text-sm text-muted">{found ? 'No chat contains that.' : 'Your chats will be listed here.'}</p>
        )}
      </div>

      <div className="p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">{footer}</div>
    </nav>
  )
}

function Row({ chat, open, actions, projectName, onOpen, onStartRename }: {
  chat: ConversationSummary
  open: boolean
  actions: ChatActions
  projectName?: string
  onOpen: () => void
  onStartRename: () => void
}) {
  return (
    <div className={cn('group relative flex items-center rounded-lg transition-colors hover:bg-hover has-data-[state=open]:bg-hover', open && 'bg-hover')}>
      <button
        type="button"
        onClick={onOpen}
        aria-current={open ? 'true' : undefined}
        title={chat.title}
        className="min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-left text-sm pointer-coarse:py-2.5 pointer-coarse:text-base"
      >
        <span className={cn('block truncate', open ? 'text-ink' : 'text-ink/80')}>{chat.title}</span>
        {(projectName || (chat.tags && chat.tags.length > 0)) && (
          <span className="block truncate text-[11px] text-muted">
            {[projectName, ...(chat.tags ?? [])].filter(Boolean).join(' · ')}
          </span>
        )}
      </button>
      {chat.busy && <Stripe className="mx-1 w-5 shrink-0 rounded-full" />}
      <ChatMenu chat={chat} actions={actions} onStartRename={onStartRename}>
        {/* Takes no room until it's needed, so titles can use the full width. */}
        <IconButton
          label={`Options for ${chat.title}`}
          className="mr-1 size-7 w-0 overflow-hidden opacity-0 group-hover:w-7 group-hover:opacity-100 focus-visible:w-7 focus-visible:opacity-100 data-[state=open]:w-7 data-[state=open]:opacity-100 pointer-coarse:w-10 pointer-coarse:opacity-100"
        >
          <Ellipsis />
        </IconButton>
      </ChatMenu>
    </div>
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
  for (const chat of conversations) {
    const label = labelFor(chat)
    result.set(label, [...(result.get(label) ?? []), chat])
  }
  return [...result]
}
