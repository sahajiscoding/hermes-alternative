import { useState, type ReactNode } from 'react'
import { Tabs } from 'radix-ui'
import type { AppState, DesktopApi, PhoneState, UpdateState } from '../../shared/types'
import { cn } from '../lib/utils'
import { Modal } from '../ui'
import { GeneralPanel } from './general-panel'
import { ModelsPanel } from './models-panel'
import { PhonePanel } from './phone-panel'
import { UpdatesPanel } from './updates-panel'

export type Section = 'models' | 'general' | 'phone' | 'updates'

export type DesktopState = AppState & { update: UpdateState; phone: PhoneState }

const SECTIONS: [Section, string][] = [
  ['models', 'Models'],
  ['general', 'General'],
  ['phone', 'Phone'],
  ['updates', 'Updates'],
]

interface Props {
  desktop: DesktopApi
  app: DesktopState
  /** Null while the dialog is closed. */
  section: Section | null
  onSection: (section: Section | null) => void
}

export function SettingsDialog({ desktop, app, section, onSection }: Props) {
  const panels: Record<Section, ReactNode> = {
    models: <ModelsPanel desktop={desktop} providers={app.providers} />,
    general: <GeneralPanel desktop={desktop} settings={app.settings} chats={app.conversations.length} />,
    phone: <PhonePanel desktop={desktop} phone={app.phone} enabled={app.settings.phoneAccess} />,
    updates: <UpdatesPanel desktop={desktop} update={app.update} automatic={app.settings.autoCheckUpdates} />,
  }
  return (
    <Modal title="Settings" open={section !== null} onClose={() => onSection(null)} className="flex h-[40rem] max-w-3xl flex-col overflow-hidden">
      <Tabs.Root
        value={section ?? 'models'}
        onValueChange={(value) => onSection(value as Section)}
        className="mt-3 flex min-h-0 flex-1 flex-col gap-4 sm:flex-row sm:gap-6"
      >
        <Tabs.List aria-label="Settings" className="flex shrink-0 gap-1 overflow-x-auto sm:w-36 sm:flex-col">
          {SECTIONS.map(([id, label]) => (
            <Tabs.Trigger
              key={id}
              value={id}
              className="rounded-md px-3 py-1.5 text-left text-sm text-muted hover:text-ink data-[state=active]:bg-hover data-[state=active]:font-medium data-[state=active]:text-ink"
            >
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
