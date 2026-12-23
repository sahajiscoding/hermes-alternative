import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Menu, Settings as SettingsIcon } from 'lucide-react'
import type { ChatMode, ModelRef } from '../../shared/types'
import type { Client } from '../client'
import { MODES } from '../lib/models'
import { cn } from '../lib/utils'
import { SettingsDialog, type Section } from '../settings/settings-dialog'
import { Button, IconButton, Problem } from '../ui'
import { Composer } from './composer'
import { ModelPicker } from './model-picker'
import { Sidebar } from './sidebar'
import { Thread } from './thread'
import { UpdateCard } from './update-card'
import { useAppState } from './use-app-state'

interface Props {
  client: Client
  /** False while a phone has lost its connection to the PC. */
  online?: boolean
  /** Shown at the bottom of the sidebar on phones, where Settings isn’t available. */
  phoneFooter?: ReactNode
}

export default function ChatApp({ client, online = true, phoneFooter }: Props) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [drawer, setDrawer] = useState(false)
  const [settings, setSettings] = useState<Section | null>(null)
  const [pickedModel, setPickedModel] = useState<ModelRef | null>(null)
  const [pickedMode, setPickedMode] = useState<ChatMode | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const drafts = useRef<Record<string, string>>({})
  const search = useRef<HTMLInputElement>(null)

  const onError = useCallback((error: unknown) => setProblem(error instanceof Error ? error.message : String(error)), [])
  const { app, conversations, load } = useAppState(client, online, openId, onError)

  /** Runs a call, shows its error if it fails, and says whether it worked. */
  const run = useCallback(
    async (action: Promise<unknown>) => {
      try {
        await action
        setProblem(null)
        return true
      } catch (error) {
        onError(error)
        return false
      }
    },
    [onError],
  )

  const theme = app?.settings.theme
  useLayoutEffect(() => {
    if (!theme) return
    if (theme === 'system') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
  }, [theme])

  const open = useCallback((id: string | null) => {
    setOpenId(id)
    setPickedMode(null)
    setProblem(null)
    setDrawer(false)
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
      if (event.key === 'n') open(null)
      else if (event.key === 'k') {
        setDrawer(true)
        search.current?.focus()
      } else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // Leave a chat that was deleted here or on another device. A new chat can open a moment
  // before the list mentions it, so being absent only counts once it has been listed.
  const listed = useRef<string | null>(null)
  useEffect(() => {
    if (!openId || !app) return
    if (app.conversations.some(({ id }) => id === openId)) listed.current = openId
    else if (listed.current === openId) open(null)
  }, [app, openId, open])

  const conversation = openId ? conversations[openId] : undefined
  useEffect(() => {
    if (openId && !conversation && online) load(openId).catch(onError)
  }, [openId, conversation, online, load, onError])

  useEffect(() => {
    document.title = conversation ? `${conversation.title} – Hermes` : 'Hermes'
  }, [conversation?.title])

  const connected = app?.providers.filter((provider) => provider.connected) ?? []
  const pickedStillWorks = pickedModel && connected.some(({ id }) => id === pickedModel.provider)
  const model = pickedStillWorks ? pickedModel : (app?.settings.model ?? null)
  const mode = pickedMode ?? conversation?.mode ?? app?.settings.mode ?? 'standard'

  const requireModel = useCallback((): ModelRef => {
    if (!model) throw new Error('Choose a model first.')
    return model
  }, [model?.provider, model?.id])

  const onEdit = useCallback(
    (messageId: string, text: string) =>
      run((async () => client.editMessage(openId!, messageId, text, { model: requireModel(), mode }))()),
    [client, openId, requireModel, mode, run],
  )
  const onRetry = useCallback(
    () => void run((async () => client.regenerate(openId!, { model: requireModel(), mode }))()),
    [client, openId, requireModel, mode, run],
  )

  if (!app) {
    return problem ? (
      <div className="grid h-dvh place-items-center p-6">
        <Problem>{problem}</Problem>
      </div>
    ) : null
  }

  const send = (text: string) =>
    run(
      (async () => {
        const id = await client.send({ conversationId: openId ?? undefined, text, model: requireModel(), mode })
        // The reader may have moved on to another chat in the meantime.
        setOpenId((current) => (current === openId ? id : current))
      })(),
    )

  const draftKey = openId ?? 'new'
  const composer = (
    <Composer
      key={draftKey}
      initialText={drafts.current[draftKey] ?? ''}
      busy={conversation?.busy ?? false}
      blocked={!online ? 'Your PC isn’t reachable' : !model ? 'Choose a model first' : undefined}
      mode={mode}
      onMode={setPickedMode}
      onDraft={(text) => {
        drafts.current[draftKey] = text
      }}
      onSend={send}
      onStop={() => void run(client.stop(openId!))}
      modelPicker={
        <ModelPicker
          providers={app.providers}
          value={model}
          onChange={setPickedModel}
          onRefresh={client.desktop ? (provider) => void run(client.desktop!.refreshModels(provider.id)) : undefined}
          onManage={client.desktop ? () => setSettings('models') : undefined}
        />
      }
    />
  )

  return (
    <div className="flex h-dvh overflow-hidden">
      {drawer && <button type="button" aria-label="Close chat list" onClick={() => setDrawer(false)} className="fixed inset-0 z-20 bg-[#050811]/55 md:hidden" />}
      <aside
        className={cn(
          'z-30 w-72 shrink-0 border-r border-line bg-ground transition-transform max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:w-[min(20rem,86vw)]',
          !drawer && 'max-md:invisible max-md:-translate-x-full',
        )}
      >
        <Sidebar
          client={client}
          conversations={app.conversations}
          openId={openId}
          search={search}
          onOpen={open}
          onNew={() => open(null)}
          onClose={() => setDrawer(false)}
          run={run}
          footer={
            client.desktop ? (
              <>
                <UpdateCard client={client} update={app.update} onDetails={() => setSettings('updates')} run={run} />
                <Button kind="quiet" className="w-full justify-start px-3" onClick={() => setSettings('models')}>
                  <SettingsIcon className="size-4" />
                  Settings
                </Button>
              </>
            ) : (
              phoneFooter
            )
          }
        />
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-13 shrink-0 items-center gap-1 border-b border-line px-2 md:hidden">
          <IconButton label="Chats" onClick={() => setDrawer(true)}>
            <Menu />
          </IconButton>
          <h1 className="truncate font-medium">{conversation?.title ?? 'New chat'}</h1>
        </header>
        {!online && (
          <p role="status" className="bg-red/10 px-4 py-2 text-center text-sm">
            Lost the connection to your PC. Reconnecting…
          </p>
        )}

        {connected.length === 0 && !openId ? (
          <Welcome onConnect={client.desktop && (() => setSettings('models'))} />
        ) : openId ? (
          conversation ? (
            <Thread key={openId} conversation={conversation} providers={app.providers} onEdit={onEdit} onRetry={onRetry} />
          ) : (
            <div className="flex-1" />
          )
        ) : (
          <NewChat mode={mode} onMode={setPickedMode} />
        )}

        <div className="mx-auto w-full max-w-3xl px-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
          {problem && (
            <Problem className="mb-2" onDismiss={() => setProblem(null)}>
              {problem}
            </Problem>
          )}
          {(connected.length > 0 || openId) && composer}
        </div>
      </main>

      {client.desktop && app.update && app.phone && (
        <SettingsDialog
          desktop={client.desktop}
          app={{ ...app, update: app.update, phone: app.phone }}
          section={settings}
          onSection={setSettings}
        />
      )}
    </div>
  )
}

function Welcome({ onConnect }: { onConnect: (() => void) | null }) {
  return (
    <div className="grid flex-1 place-items-center overflow-y-auto p-6">
      <div className="max-w-md">
        <div aria-hidden className="airmail mb-6 h-2 w-28 rounded-sm" />
        <h2 className="text-2xl font-semibold text-balance">Connect a model to start chatting</h2>
        {onConnect ? (
          <>
            <p className="mt-3 leading-relaxed text-muted">
              Hermes sends your messages straight to the provider you choose, using your own API key. To keep everything on
              this PC, connect Ollama instead.
            </p>
            <Button kind="primary" className="mt-6" onClick={onConnect}>
              Choose a provider
            </Button>
          </>
        ) : (
          <p className="mt-3 leading-relaxed text-muted">Open Settings in Hermes on your PC and add a provider. This page updates by itself.</p>
        )}
      </div>
    </div>
  )
}

function NewChat({ mode, onMode }: { mode: ChatMode; onMode: (mode: ChatMode) => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <fieldset className="mx-auto mt-auto w-full max-w-3xl px-4 pt-8 pb-6 sm:px-6">
        <legend className="contents">
          <h2 className="text-2xl font-semibold text-balance">How should Hermes answer?</h2>
        </legend>
        <div className="mt-4 divide-y divide-line border-y border-line">
          {MODES.map(({ id, name, summary }) => (
            <label key={id} className="flex cursor-pointer items-baseline gap-3 px-1 py-3 hover:bg-hover/50">
              <input type="radio" name="mode" value={id} checked={id === mode} onChange={() => onMode(id)} className="translate-y-0.5 accent-blue" />
              <span className="w-24 shrink-0 font-medium">{name}</span>
              <span className="text-muted">{summary}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  )
}
