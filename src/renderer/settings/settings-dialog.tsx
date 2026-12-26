import { useState, type ReactNode } from 'react'
import { Tabs } from 'radix-ui'
import { Activity, Brain, Clock, FolderKanban, MessageSquareText, RefreshCw, Server, SlidersHorizontal, Smartphone, type LucideIcon } from 'lucide-react'
import type { AppState, DesktopApi, PhoneState, ProviderId, UpdateState } from '../../shared/types'
import { cn } from '../lib/utils'
import { Modal } from '../ui'
import { GeneralPanel } from './general-panel'
import { ModelsPanel } from './models-panel'
import { PhonePanel } from './phone-panel'
import { ToolsPanel } from './mcp-section'
import { TasksPanel } from './tasks-section'
import { UpdatesPanel } from './updates-panel'
import { UsagePanel } from './usage-panel'
import { MemoryPanel } from './memory-panel'
import { ProjectsPanel } from './projects-panel'

export type Section =
  | 'models'
  | 'general'
  | 'phone'
  | 'tools'
  | 'tasks'
  | 'usage'
  | 'memory'
  | 'projects'
  | 'updates'

export type DesktopState = AppState & { update: UpdateState; phone: PhoneState }

const SECTIONS: [Section, string, LucideIcon][] = [
  ['models', 'Models', MessageSquareText],
  ['general', 'General', SlidersHorizontal],
  ['phone', 'Phone', Smartphone],
  ['tools', 'Tools', Server],
  ['tasks', 'Tasks', Clock],
  ['usage', 'Usage', Activity],
  ['memory', 'Memory', Brain],
  ['projects', 'Projects', FolderKanban],
  ['updates', 'Updates', RefreshCw],
]

interface Props {
  desktop: DesktopApi
  app: DesktopState
  /** Null while the dialog is closed. */
  section: Section | null
  onSection: (section: Section | null) => void
  /** A provider whose form should already be open. */
  connecting: ProviderId | null
  onConnected: () => void
  /** Opens a scheduled task run's chat. Absent where navigation isn't possible. */
  onOpenChat?: (id: string) => void
}

export function SettingsDialog({ desktop, app, section, onSection, connecting, onConnected, onOpenChat }: Props) {
  const panels: Record<Section, ReactNode> = {
    models: <ModelsPanel desktop={desktop} providers={app.providers} connecting={connecting} onConnected={onConnected} />,
    general: <GeneralPanel desktop={desktop} settings={app.settings} chats={app.conversations.length} providers={app.providers} />,
    phone: <PhonePanel desktop={desktop} phone={app.phone} enabled={app.settings.phoneAccess} approvals={app.settings.phoneApprovals} />,
    tools: <ToolsPanel desktop={desktop} settings={app.settings} />,
    tasks: <TasksPanel desktop={desktop} settings={app.settings} providers={app.providers} onOpenChat={onOpenChat} />,
    usage: <UsagePanel desktop={desktop} onOpenChat={onOpenChat} />,
    memory: <MemoryPanel desktop={desktop} settings={app.settings} />,
    projects: (
      <ProjectsPanel desktop={desktop} settings={app.settings} providers={app.providers} conversations={app.conversations} />
    ),
    updates: <UpdatesPanel desktop={desktop} update={app.update} automatic={app.settings.autoCheckUpdates} />,
  }
  return (
    <Modal title="Settings" open={section !== null} onClose={() => onSection(null)} className="flex h-[42rem] max-w-4xl flex-col overflow-hidden">
      <Tabs.Root
        value={section ?? 'models'}
        onValueChange={(value) => onSection(value as Section)}
        className="mt-3 flex min-h-0 flex-1 flex-col gap-4 sm:flex-row sm:gap-6"
      >
        <Tabs.List aria-label="Settings" className="flex shrink-0 gap-1 overflow-x-auto sm:w-40 sm:flex-col">
          {SECTIONS.map(([id, label, Icon]) => (
            <Tabs.Trigger
              key={id}
              value={id}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted transition-colors hover:text-ink data-[state=active]:bg-hover data-[state=active]:font-medium data-[state=active]:text-ink data-[state=active]:[&_svg]:text-blue"
            >
              <Icon className="size-4 shrink-0" />
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {SECTIONS.map(([id]) => (
          <Tabs.Content key={id} value={id} tabIndex={-1} className="-mr-5 min-h-0 flex-1 overflow-y-auto pr-5 pb-1 pl-px outline-none">
            {panels[id]}
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </Modal>
  )
}

/** Runs a settings call and keeps track of whether it is busy or failed. */
export function useCall() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const call = async (action: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      return true
    } catch (reason) {
      setError((reason as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, call }
}

export function Row({ title, detail, children, className }: { title: string; detail?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-center justify-between gap-6 border-b border-line py-4 first:pt-1 last:border-0', className)}>
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        {detail && <div className="mt-0.5 text-sm text-muted">{detail}</div>}
      </div>
      {children}
    </div>
  )
}
