import { useState, useRef, type ReactNode } from 'react'
import { DropdownMenu } from 'radix-ui'
import { AppWindow, Check, FileText, FileDown, FolderKanban, Globe, Pencil, Pin, PinOff, Share2, Tags, Trash2, Wallet } from 'lucide-react'
import type { ConversationSummary, Project } from '../../shared/types'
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
  /** Projects a chat can join; enables the Project menu item. */
  projects?: Project[]
  /** Moves a chat into a project (or out, with null). */
  onProject?: (id: string, projectId: string | null) => void
  /** Opens the chat-budget editor for a chat. */
  onBudget?: (id: string) => void
  /** Opens the chat in its own detached window. Desktop only. */
  onDetach?: (id: string) => void
  /** Shares the chat as a GitHub Gist. Desktop only. */
  onShareGist?: (id: string) => void
}

/** Rename, pin and delete. `children` is the button that opens it. */
export function ChatMenu({ chat, actions, onStartRename, children }: {
  chat: ConversationSummary
  actions: ChatActions
  onStartRename: () => void
  children: ReactNode
}) {
  const [tagsOpen, setTagsOpen] = useState(false)
  const [projectOpen, setProjectOpen] = useState(false)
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
          {actions.onProject && (
            <MenuItem onSelect={() => setProjectOpen(true)}>
              <FolderKanban /> Project…
            </MenuItem>
          )}
          {actions.onBudget && (
            <MenuItem onSelect={() => actions.onBudget?.(chat.id)}>
              <Wallet /> Chat budget…
            </MenuItem>
          )}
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
          {actions.onDetach && (
            <MenuItem onSelect={() => actions.onDetach?.(chat.id)}>
              <AppWindow /> Open in new window
            </MenuItem>
          )}
          {actions.onShareGist && (
            <MenuItem onSelect={() => actions.onShareGist?.(chat.id)}>
              <Share2 /> Share as Gist…
            </MenuItem>
          )}
          <MenuItem onSelect={() => actions.onDelete(chat)} className="text-red [&_svg]:text-red">
            <Trash2 /> Delete
          </MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    <TagsModal chat={chat} open={tagsOpen} onClose={() => setTagsOpen(false)} onSave={(tags) => actions.onTags(chat.id, tags)} />
    {actions.onProject && (
      <ProjectModal
        chat={chat}
        projects={actions.projects ?? []}
        open={projectOpen}
        onClose={() => setProjectOpen(false)}
        onSave={(projectId) => actions.onProject?.(chat.id, projectId)}
      />
    )}
    </>
  )
}

/** Pick which project (if any) a chat belongs to. */
function ProjectModal({ chat, projects, open, onClose, onSave }: {
  chat: ConversationSummary
  projects: Project[]
  open: boolean
  onClose: () => void
  onSave: (projectId: string | null) => void
}) {
  const choose = (projectId: string | null) => {
    onSave(projectId)
    onClose()
  }
  const row = (active: boolean, label: string, detail?: string, onClick?: () => void) => (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-hover"
    >
      <span className="w-4 shrink-0 text-blue">{active && <Check className="size-4" />}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {detail && <span className="block truncate text-xs text-muted">{detail}</span>}
      </span>
    </button>
  )
  return (
    <Modal
      title="Chat project"
      description={`Projects group chats and carry defaults (folder, instructions). “${chat.title}” currently belongs to ${
        projects.find((project) => project.id === chat.projectId)?.name ?? 'no project'
      }.`}
      open={open}
      onClose={onClose}
      className="max-w-md"
    >
      <div className="mt-3 space-y-0.5">
        {row(!chat.projectId, 'No project', undefined, () => choose(null))}
        {projects.map((project) =>
          row(project.id === chat.projectId, project.name, project.folder ?? undefined, () => choose(project.id)),
        )}
        {projects.length === 0 && (
          <p className="px-2.5 py-2 text-sm text-muted">
            No projects yet — create one under Settings → Projects, then move chats into it here.
          </p>
        )}
      </div>
    </Modal>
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
