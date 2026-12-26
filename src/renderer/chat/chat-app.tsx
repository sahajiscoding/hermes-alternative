import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Settings as SettingsIcon } from 'lucide-react'
import type { Attachment, ChatMode, ConversationSummary, ModelRef, ProviderId } from '../../shared/types'
import type { Client } from '../client'
import { modelName } from '../lib/models'
import { cn } from '../lib/utils'
import { SettingsDialog, type Section } from '../settings/settings-dialog'
import { Button, Confirm, Problem } from '../ui'
import type { ChatActions } from './chat-menu'
import { Composer } from './composer'
import { ModelPicker } from './model-picker'
import { NewChat } from './new-chat'
import { Sidebar } from './sidebar'
import { Thread } from './thread'
import { TopBar } from './top-bar'
import { UpdateCard } from './update-card'
import { useAppState } from './use-app-state'
import { Welcome } from './welcome'
import { WorkspacePicker } from './workspace'

const SIDEBAR = 'hermes-sidebar'

interface Props {
  client: Client
  /** False while a phone has lost its connection to the PC. */
  online?: boolean
  /** Shown at the bottom of the sidebar on phones, where Settings isn’t available. */
  phoneFooter?: ReactNode
}

export default function ChatApp({ client, online = true, phoneFooter }: Props) {
  const [openId, setOpenId] = useState<string | null>(null)
  /** The chat list slides over the chat in narrow windows and sits beside it in wide ones. */
  const [drawer, setDrawer] = useState(false)
  const [sidebar, setSidebar] = useState(() => localStorage.getItem(SIDEBAR) !== 'closed')
  const [settings, setSettings] = useState<Section | null>(null)
  /** The provider picked on the welcome screen. */
  const [connecting, setConnecting] = useState<ProviderId | null>(null)
  const [deleting, setDeleting] = useState<ConversationSummary | null>(null)
  const [pickedModel, setPickedModel] = useState<ModelRef | null>(null)
  const [pickedMode, setPickedMode] = useState<ChatMode | null>(null)
  /** Plan mode picked for a chat that hasn't started yet. Open chats carry their own. */
  const [pickedPlan, setPickedPlan] = useState(false)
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
    setPickedPlan(false)
    setProblem(null)
    setDrawer(false)
  }, [])

  useEffect(() => localStorage.setItem(SIDEBAR, sidebar ? 'open' : 'closed'), [sidebar])

  const actions = useMemo<ChatActions>(
    () => ({
      onRename: (id, title) => void run(client.renameConversation(id, title)),
      onPin: (id, pinned) => void run(client.setPinned(id, pinned)),
      onDelete: setDeleting,
    }),
    [client, run],
  )

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
      if (event.key === 'n') open(null)
      else if (event.key === 'k') {
        // The field can't take focus until the list is on screen.
        flushSync(() => {
          setDrawer(true)
          setSidebar(true)
        })
        search.current?.focus({ preventScroll: true })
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
  const plan = openId ? Boolean(conversation?.plan) : pickedPlan
  const onPlanToggle = useCallback(() => {
    if (openId) void run(client.setPlan(openId, !plan))
    else setPickedPlan(!plan)
  }, [client, openId, plan, run])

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

  // --- The folder this chat works in --------------------------------------
  // Phones can't reach the files on the PC, so none of this is shown or sent to them.
  const desktop = client.desktop
  const folder = openId ? (conversation?.workspace ?? null) : app?.settings.workspace ?? null
  const onPickFolder = useCallback(
    () =>
      run(
        (async () => {
          const chosen = await desktop?.pickFolder()
          if (chosen) await desktop?.setWorkspace(openId, chosen)
        })(),
      ),
    [desktop, openId, run],
  )
  const onClearFolder = useCallback(
    () => run((async () => desktop?.setWorkspace(openId, null))()),
    [desktop, openId, run],
  )
  const onApprove = useCallback(
    // Through the client, so a paired phone can answer too when the PC allows it.
    (stepId: string, approve: boolean) => void run(client.approveStep(openId!, stepId, approve)),
    [client, openId, run],
  )
  const onUndo = useCallback(
    (stepId: string) => void run(desktop!.undoStep(openId!, stepId)),
    [desktop, openId, run],
  )

  // No folder up front? The reply is built first; the folder is chosen now,
  // files are saved into it, and the chat carries on working there.
  const onSaveFiles = useCallback(
    (files: { path: string; content: string }[]) =>
      void run(
        (async () => {
          const chosen = await desktop?.pickFolder()
          if (!chosen) return
          await desktop?.saveFiles(chosen, files)
          if (openId) await desktop?.setWorkspace(openId, chosen)
        })(),
      ),
    [desktop, openId, run],
  )

  if (!app) {
    return problem ? (
      <div className="grid h-dvh place-items-center p-6">
        <Problem>{problem}</Problem>
      </div>
    ) : null
  }

  const send = (text: string, attachments: Attachment[], planOn: boolean) =>
    run(
      (async () => {
        const id = await client.send({
          conversationId: openId ?? undefined,
          text,
          attachments: attachments.length ? attachments : undefined,
          // Only a new chat takes its plan from here; open ones toggle via setPlan.
          plan: openId ? undefined : planOn,
          model: requireModel(),
          mode,
          // A brand new chat starts with the folder shown in the box beside it.
          workspace: openId ? undefined : app.settings.workspace,
        })
        // The reader may have moved on to another chat in the meantime.
        setOpenId((current) => (current === openId ? id : current))
      })(),
    )

  const openSettings = (section: Section) => {
    setConnecting(null)
    setSettings(section)
  }

  const mentionApi =
    desktop && folder
      ? {
          list: () => desktop.listWorkspaceFiles(folder),
          read: (path: string) => desktop.readWorkspaceFile(folder, path),
        }
      : undefined
  const onCompact =
    desktop && openId ? () => void run(desktop.compactConversation(openId)) : undefined

  const draftKey = openId ?? 'new'
  const composer = (
    <Composer
      key={draftKey}
      envelope={!openId}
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
      plan={plan}
      onPlanToggle={onPlanToggle}
      mentionApi={mentionApi}
      workspacePicker={
        <WorkspacePicker
          folder={folder}
          available={!!desktop}
          autoApprove={app.settings.autoApprove}
          busy={conversation?.busy ?? false}
          onPick={onPickFolder}
          onClear={onClearFolder}
        />
      }
      modelPicker={
        <ModelPicker
          providers={app.providers}
          value={model}
          onChange={setPickedModel}
          onRefresh={desktop ? (provider) => void run(desktop.refreshModels(provider.id)) : undefined}
          onManage={desktop ? () => openSettings('models') : undefined}
        />
      }
    />
  )

  const showWelcome = connected.length === 0 && !openId
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-ground">
      <TopBar
        chat={app.conversations.find(({ id }) => id === openId)}
        mode={mode}
        sidebar={sidebar}
        actions={actions}
        onSidebar={() => setSidebar((shown) => !shown)}
        onDrawer={() => setDrawer(true)}
        onNew={() => open(null)}
      />

      <div className="flex min-h-0 flex-1">
        {drawer && (
          <button
            type="button"
            aria-label="Close chat list"
            onClick={() => setDrawer(false)}
            className="no-drag fixed inset-0 z-20 animate-fade bg-[#050811]/60 md:hidden"
          />
        )}
        <aside
          className={cn(
            'z-30 shrink-0 overflow-hidden bg-ground duration-200 ease-out',
            'max-md:no-drag max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:w-[min(20rem,86vw)] max-md:shadow-2xl',
            // Visible at once when it opens, so search can take focus, but only hidden once it has closed.
            drawer ? 'max-md:transition-[translate]' : 'max-md:invisible max-md:-translate-x-full max-md:transition-[translate,visibility]',
            sidebar ? 'md:w-72 md:transition-[width]' : 'md:invisible md:w-0 md:transition-[width,visibility]',
          )}
        >
          <div className="h-full md:w-72">
            <Sidebar
              client={client}
              conversations={app.conversations}
              openId={openId}
              search={search}
              actions={actions}
              onOpen={open}
              onNew={() => open(null)}
              onClose={() => setDrawer(false)}
              run={run}
              footer={
                client.desktop ? (
                  <>
                    <UpdateCard client={client} update={app.update} onDetails={() => openSettings('updates')} run={run} />
                    <Button kind="quiet" className="w-full justify-start px-2.5" onClick={() => openSettings('models')}>
                      <SettingsIcon className="size-4" />
                      Settings
                    </Button>
                  </>
                ) : (
                  phoneFooter
                )
              }
            />
          </div>
        </aside>

        <main className={cn('flex min-w-0 flex-1 flex-col border-t border-line bg-surface', sidebar && 'md:rounded-tl-2xl md:border-l')}>
          {!online && (
            <p role="status" className="bg-red/10 px-4 py-2 text-center text-sm">
              Lost the connection to your PC. Reconnecting…
            </p>
          )}

          {showWelcome ? (
            <Welcome
              providers={app.providers}
              onConnect={
                client.desktop &&
                ((provider) => {
                  setConnecting(provider)
                  setSettings('models')
                })
              }
            />
          ) : openId ? (
            conversation ? (
              <Thread
                key={openId}
                conversation={conversation}
                providers={app.providers}
                showThinking={app.settings.showThinking}
                canApprove={!!desktop || app.settings.phoneApprovals}
                onEdit={onEdit}
                onRetry={onRetry}
                onApprove={onApprove}
                onUndo={desktop ? onUndo : undefined}
                onSaveFiles={desktop ? onSaveFiles : undefined}
                onCompact={onCompact}
              />
            ) : (
              <div className="flex-1" />
            )
          ) : (
            <NewChat model={model && modelName(model, app.providers)} mode={mode} composer={composer} onMode={setPickedMode} />
          )}

          <div className={cn('mx-auto w-full max-w-3xl px-3 sm:px-6', openId && 'pb-[max(1rem,env(safe-area-inset-bottom))]')}>
            {problem && (
              <Problem className={openId ? 'mb-2' : 'mb-4'} onDismiss={() => setProblem(null)}>
                {problem}
              </Problem>
            )}
            {openId && composer}
          </div>
        </main>
      </div>

      <Confirm
        open={deleting !== null}
        title="Delete this chat?"
        description={`“${deleting?.title}” will be deleted for good.`}
        action="Delete chat"
        onConfirm={() => void run(client.deleteConversation(deleting!.id))}
        onClose={() => setDeleting(null)}
      />
      {client.desktop && app.update && app.phone && (
        <SettingsDialog
          desktop={client.desktop}
          app={{ ...app, update: app.update, phone: app.phone }}
          section={settings}
          onSection={setSettings}
          connecting={connecting}
          onConnected={() => {
            // Coming from the welcome screen, the next thing to do is write.
            if (connecting) setSettings(null)
          }}
        />
      )}
    </div>
  )
}
