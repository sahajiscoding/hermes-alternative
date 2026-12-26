import { useState } from 'react'
import { ChevronDown, Eye, EyeOff, GitBranch, PanelLeft, SquarePen, Terminal } from 'lucide-react'
import type { ChatMode, ConversationSummary } from '../../shared/types'
import icon from '../assets/icon.svg'
import { modeInfo } from '../lib/models'
import { cn } from '../lib/utils'
import { IconButton } from '../ui'
import { ChatMenu, RenameField, type ChatActions } from './chat-menu'
import { MiniStamp } from './stamp'

interface Props {
  chat?: ConversationSummary
  mode: ChatMode
  sidebar: boolean
  actions: ChatActions
  onSidebar: () => void
  onDrawer: () => void
  onNew: () => void
  /** Terminal drawer toggle (desktop only; absent elsewhere). */
  terminalOpen?: boolean
  onTerminal?: () => void
  /** Git panel toggle (desktop only; absent elsewhere). */
  gitOpen?: boolean
  onGit?: () => void
  /** Watch-the-browser toggle (desktop only; absent elsewhere). */
  watching?: boolean
  onWatch?: () => void
}

/** Doubles as the title bar. On Windows the window buttons sit on its right, so it leaves room for them. */
export function TopBar({ chat, mode, sidebar, actions, onSidebar, onDrawer, onNew, terminalOpen, onTerminal, gitOpen, onGit, watching, onWatch }: Props) {
  const [renaming, setRenaming] = useState<string | null>(null)
  return (
    <header className="drag flex h-11 shrink-0 items-center pr-[calc(100vw-env(titlebar-area-width,100vw)+0.5rem)] pl-2 pointer-coarse:h-13">
      <div className={cn('flex shrink-0 items-center gap-2 transition-[width] duration-200', sidebar ? 'md:w-70' : 'md:w-29')}>
        <IconButton label="Chats" onClick={onDrawer} className="no-drag md:hidden">
          <PanelLeft />
        </IconButton>
        <IconButton label={sidebar ? 'Hide chat list' : 'Show chat list'} aria-expanded={sidebar} onClick={onSidebar} className="no-drag max-md:hidden">
          <PanelLeft />
        </IconButton>
        <div className="flex items-center gap-2 max-md:hidden">
          <img src={icon} alt="" className="size-5" />
          <span className="text-sm font-semibold">Hermes</span>
        </div>
      </div>

      <div className="flex min-w-0 flex-1 items-center md:pl-2">
        {chat && renaming === chat.id ? (
          <RenameField
            title={chat.title}
            className="max-w-md py-1"
            onDone={(title) => {
              setRenaming(null)
              if (title) actions.onRename(chat.id, title)
            }}
          />
        ) : chat ? (
          <ChatMenu chat={chat} actions={actions} onStartRename={() => setRenaming(chat.id)}>
            <button
              type="button"
              aria-label={`Options for this chat: ${chat.title}`}
              className="no-drag flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-sm transition-colors hover:bg-hover data-[state=open]:bg-hover pointer-coarse:py-2 pointer-coarse:text-base"
            >
              <MiniStamp mode={mode} />
              <h1 title={`${chat.title} (${modeInfo(mode).name})`} className="truncate font-medium">
                {chat.title}
              </h1>
              <ChevronDown className="size-3.5 shrink-0 text-muted" />
            </button>
          </ChatMenu>
        ) : (
          <h1 className="px-2 text-sm text-muted pointer-coarse:text-base">New chat</h1>
        )}
      </div>

      {chat && (
        <IconButton label="New chat" onClick={onNew} className={cn('no-drag', sidebar && 'md:hidden')}>
          <SquarePen />
        </IconButton>
      )}
      {onTerminal && (
        <IconButton label="Terminal drawer" aria-pressed={terminalOpen} onClick={onTerminal} className="no-drag">
          <Terminal />
        </IconButton>
      )}
      {onGit && (
        <IconButton label="Git panel" aria-pressed={gitOpen} onClick={onGit} className="no-drag">
          <GitBranch />
        </IconButton>
      )}
      {onWatch && (
        <IconButton
          label={watching ? 'Hide the agent’s browser' : 'Watch the agent’s browser'}
          aria-pressed={watching}
          onClick={onWatch}
          className="no-drag"
        >
          {watching ? <EyeOff /> : <Eye />}
        </IconButton>
      )}
    </header>
  )
}
