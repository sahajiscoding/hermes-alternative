import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { conversationToHtml, conversationToMarkdown } from '../../shared/export-chat'
import { flushSync } from 'react-dom'
import { ArrowLeftRight, Settings as SettingsIcon, X } from 'lucide-react'
import type { Attachment, ChatMode, Conversation, ConversationSummary, ModelRef, ProviderId, ProviderState } from '../../shared/types'
import type { Client } from '../client'
import { modelName } from '../lib/models'
import { cn } from '../lib/utils'
import { SettingsDialog, type Section } from '../settings/settings-dialog'
import { Button, Confirm, Modal, Problem } from '../ui'
import type { ChatActions } from './chat-menu'
import { Composer, type SlashCommand } from './composer'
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
  const [helpOpen, setHelpOpen] = useState(false)
  const [diffText, setDiffText] = useState<string | null>(null)
  /** Bumped by `/model` to pop the model picker open. */
  const [modelSignal, setModelSignal] = useState(0)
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
      onTags: (id, tags) => void run(client.setConversationTags(id, tags)),
      onExport: (id, format) => exportChatById(id, format),
      onExportPdf: client.desktop ? (id) => exportPdfById(id) : undefined,
    }),
    // exportChatById/exportPdfById are defined below with useCallback; the
    // closures only run on click, after they exist.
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

  const exportChatById = useCallback(
    (id: string, format: 'md' | 'html') => {
      void run(
        (async () => {
          const conv = await client.getConversation(id)
          if (!conv) throw new Error('That chat could not be opened for export.')
          const base = conv.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'chat'
          const content = format === 'md' ? conversationToMarkdown(conv) : conversationToHtml(conv)
          if (desktop) {
            await desktop.saveTextFile(`${base}.${format}`, content)
          } else {
            const url = URL.createObjectURL(new Blob([content], { type: format === 'md' ? 'text/markdown' : 'text/html' }))
            const link = document.createElement('a')
            link.href = url
            link.download = `${base}.${format}`
            link.click()
            URL.revokeObjectURL(url)
          }
        })(),
      )
    },
    [client, desktop, run],
  )

  const exportPdfById = useCallback(
    (id: string) => {
      void run(
        (async () => {
          if (!desktop) return
          const conv = await client.getConversation(id)
          if (!conv) throw new Error('That chat could not be opened for export.')
          const base = conv.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'chat'
          await desktop.saveChatPdf(`${base}.pdf`, conversationToHtml(conv))
        })(),
      )
    },
    [client, desktop, run],
  )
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

  const exportChat = useCallback(() => {
    if (!openId || !conversation) {
      onError(new Error('Open a chat first — there is nothing to export yet.'))
      return
    }
    const markdown = conversationToMarkdown(conversation)
    const name = `${conversation.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'chat'}.md`
    void run(
      (async () => {
        if (desktop) {
          await desktop.saveTextFile(name, markdown)
        } else {
          // A phone browser saves downloads itself.
          const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }))
          const link = document.createElement('a')
          link.href = url
          link.download = name
          link.click()
          URL.revokeObjectURL(url)
        }
      })(),
    )
  }, [conversation, desktop, onError, openId, run])

  const forkFrom = useCallback(
    (messageId: string) => {
      if (!openId) return
      const from = openId
      void run(
        (async () => {
          const id = await client.forkConversation(from, messageId)
          setOpenId(id)
        })(),
      )
    },
    [client, openId, run],
  )

  // --- Voice conversation, screen watch, and model compare -------------------
  // State and effects live above the loading guard (hooks must run every
  // render); the loop talks to `send` through a ref it fills in below.
  const sendRef = useRef<(text: string, attachments: Attachment[], planOn: boolean) => Promise<boolean>>(async () => false)
  const [voiceOn, setVoiceOn] = useState(false)
  const voiceOnRef = useRef(false)
  const recognitionRef = useRef<{ start: () => void; stop: () => void; abort?: () => void } | null>(null)
  const voiceWorking = useRef(false)
  const spokenRef = useRef<string | null>(null)
  const [watchOn, setWatchOn] = useState(false)
  const [watchImage, setWatchImage] = useState<string | null>(null)
  const [compareOn, setCompareOn] = useState(false)
  const [compareModel, setCompareModel] = useState<ModelRef | null>(null)
  const [comparePair, setComparePair] = useState<{ mine: string; twin: string } | null>(null)
  const [compareOpen, setCompareOpen] = useState(false)

  const startListening = useCallback(() => {
    const scope = window as unknown as Record<string, unknown>
    const Ctor = (scope.SpeechRecognition ?? scope.webkitSpeechRecognition) as
      | (new () => Record<string, unknown>)
      | undefined
    if (!Ctor) return
    const rec = new Ctor() as Record<string, any>
    rec.lang = navigator.language
    rec.interimResults = false
    rec.continuous = false
    rec.onresult = (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => {
      const text = Array.from(event.results)
        .map((result) => result[0]?.transcript ?? '')
        .join(' ')
        .trim()
      if (text) {
        voiceWorking.current = true
        void sendRef.current(text, [], planRef.current)
      }
    }
    rec.onend = () => {
      recognitionRef.current = null
      // Silence timeouts restart the ear; after a sent message the watcher
      // below speaks the reply first, then restarts it.
      if (voiceOnRef.current && !voiceWorking.current) startListening()
    }
    rec.onerror = () => {
      recognitionRef.current = null
    }
    recognitionRef.current = rec as { start: () => void; stop: () => void; abort?: () => void }
    try {
      rec.start()
    } catch {
      recognitionRef.current = null
    }
  }, [])

  const planRef = useRef(plan)
  planRef.current = plan

  const toggleVoice = useCallback(() => {
    const next = !voiceOnRef.current
    voiceOnRef.current = next
    setVoiceOn(next)
    if (!next) {
      if (recognitionRef.current?.abort) recognitionRef.current.abort()
      else recognitionRef.current?.stop()
      recognitionRef.current = null
      window.speechSynthesis?.cancel()
      voiceWorking.current = false
    } else {
      spokenRef.current = null
      startListening()
    }
  }, [startListening])

  // When a voice-sent reply lands, read it aloud, then listen again.
  useEffect(() => {
    if (!voiceOn || !conversation || conversation.busy) return
    const last = [...conversation.messages].reverse().find((message) => message.role === 'assistant')
    if (!last || last.id === spokenRef.current) return
    spokenRef.current = last.id
    voiceWorking.current = false
    const synth = window.speechSynthesis
    if (last.error || !last.content || !synth || !('SpeechSynthesisUtterance' in window)) {
      startListening()
      return
    }
    synth.cancel()
    const utter = new SpeechSynthesisUtterance(last.content.replace(/[#>*`]/g, '').slice(0, 1200))
    utter.lang = navigator.language
    utter.onend = () => {
      if (voiceOnRef.current) startListening()
    }
    utter.onerror = () => {
      if (voiceOnRef.current) startListening()
    }
    synth.speak(utter)
  }, [voiceOn, conversation, startListening])

  // Screen watch: a fresh screenshot every 20 seconds for the next message.
  useEffect(() => {
    if (!watchOn || !desktop) return
    let live = true
    const grab = async () => {
      const img = await desktop.captureScreen().catch(() => null)
      if (live && img) setWatchImage(img)
    }
    void grab()
    const timer = setInterval(() => void grab(), 20_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [watchOn, desktop])

  const setWatch = useCallback((on: boolean) => {
    setWatchOn(on)
    if (!on) setWatchImage(null)
  }, [])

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
        // Arena: the same message also goes to the second model, in its own chat.
        const currentModel = requireModel()
        if (
          compareOn &&
          compareModel &&
          (compareModel.provider !== currentModel.provider || compareModel.id !== currentModel.id)
        ) {
          const twinModel = compareModel
          void run(
            (async () => {
              const twinId = await client.send({
                text,
                attachments: attachments.length ? attachments : undefined,
                model: twinModel,
                mode,
                workspace: openId ? (conversation?.workspace ?? undefined) : app.settings.workspace,
              })
              setComparePair({ mine: id, twin: twinId })
            })(),
          )
        }
      })(),
    )

  sendRef.current = send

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

  // `/` commands, Claude Code style. Skills from the folder join in the composer.
  const commands: SlashCommand[] = [
    {
      id: 'plan',
      name: 'plan',
      icon: 'plan',
      description: plan
        ? 'Turn plan mode off — Hermes may write and run again'
        : 'Plan mode: read-only — explore and propose, change nothing',
      run: onPlanToggle,
    },
    ...(openId && onCompact
      ? [
          {
            id: 'compact',
            name: 'compact',
            icon: 'compact' as const,
            description: 'Fold earlier turns into a summary',
            run: onCompact,
          },
        ]
      : []),
    { id: 'model', name: 'model', icon: 'model', description: 'Switch the model for the next reply', run: () => setModelSignal((n) => n + 1) },
    { id: 'new', name: 'new', icon: 'new', description: 'Start a new chat', run: () => open(null) },
    ...(openId
      ? [
          {
            id: 'export',
            name: 'export',
            icon: 'download' as const,
            description: 'Save this chat as a Markdown file',
            run: exportChat,
          },
        ]
      : []),
    ...(desktop && folder
      ? [
          {
            id: 'diff',
            name: 'diff',
            icon: 'diff' as const,
            description: "Show this folder's uncommitted changes",
            run: () =>
              void run(
                (async () => setDiffText(await desktop.folderDiff(folder)))(),
              ),
          },
          {
            id: 'init',
            name: 'init',
            icon: 'init' as const,
            description: 'Have Hermes draft an AGENTS.md for this folder',
            run: () =>
              void send(
                'Look through this folder — its structure, key files, how it is built, tested and run, and the conventions that matter — then create an AGENTS.md at its root that a coding session should read first. Keep it concise and accurate, and only include what you verified in the files. If AGENTS.md already exists, update it instead of duplicating it.',
                [],
                false,
              ),
          },
        ]
      : []),
    ...(desktop
      ? [
          {
            id: 'tasks',
            name: 'tasks',
            icon: 'tasks' as const,
            description: 'Scheduled tasks — prompts that run themselves',
            run: () => openSettings('tasks'),
          },
          {
            id: 'folder',
            name: 'folder',
            icon: 'folder' as const,
            description: 'Choose the folder this chat works in',
            run: onPickFolder,
          },
          {
            id: 'settings',
            name: 'settings',
            icon: 'settings' as const,
            description: 'Open Settings',
            run: () => openSettings('general'),
          },
        ]
      : []),
    { id: 'help', name: 'help', icon: 'help', description: 'List what these commands do', run: () => setHelpOpen(true) },
  ]
  const loadSkills =
    desktop && folder ? () => desktop.listWorkspaceSkills(folder) : undefined

  const draftKey = openId ?? 'new'
  const voiceSupported = 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window
  const compareReady = comparePair
    ? (() => {
        const mine = app.conversations.find((entry) => entry.id === comparePair.mine)
        const twin = app.conversations.find((entry) => entry.id === comparePair.twin)
        return Boolean(mine && twin && !mine.busy && !twin.busy)
      })()
    : false
  const keepCompare = (keepId: string, dropId: string) => {
    setCompareOpen(false)
    setComparePair(null)
    setOpenId(keepId)
    void run(client.deleteConversation(dropId))
  }

  const composer = (
    <Composer
      key={draftKey}
      envelope={!openId}
      initialText={drafts.current[draftKey] ?? ''}
      busy={conversation?.busy ?? false}
      blocked={
        !online
          ? 'Your PC isn’t reachable'
          : !model
            ? 'Choose a model first'
            : compareOn && !compareModel
              ? 'Pick the second model to compare'
              : undefined
      }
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
      commands={commands}
      loadSkills={loadSkills}
      voiceOn={voiceOn}
      onVoiceToggle={voiceSupported ? toggleVoice : undefined}
      watchOn={watchOn}
      watchImage={watchImage}
      onWatchToggle={desktop ? setWatch : undefined}
      compareOn={compareOn}
      onCompareToggle={() => setCompareOn((on) => !on)}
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
        compareOn ? (
          <span className="flex items-center gap-1">
            <ModelPicker
              providers={app.providers}
              openSignal={modelSignal}
              value={model}
              onChange={setPickedModel}
              onRefresh={desktop ? (provider) => void run(desktop.refreshModels(provider.id)) : undefined}
              onManage={desktop ? () => openSettings('models') : undefined}
            />
            <span className="text-xs font-medium text-muted">vs</span>
            <ModelPicker providers={app.providers} value={compareModel} onChange={setCompareModel} />
          </span>
        ) : (
          <ModelPicker
            providers={app.providers}
            openSignal={modelSignal}
            value={model}
            onChange={setPickedModel}
            onRefresh={desktop ? (provider) => void run(desktop.refreshModels(provider.id)) : undefined}
            onManage={desktop ? () => openSettings('models') : undefined}
          />
        )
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
                onFork={forkFrom}
                pricing={app.settings.modelPricing}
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
            {comparePair && compareReady && !compareOpen && (
              <div className="mb-2 flex items-center gap-2 rounded-xl border border-blue/30 bg-blue/10 px-3 py-2 text-sm">
                <ArrowLeftRight className="size-4 shrink-0 text-blue" />
                <span className="min-w-0 flex-1 truncate">Two models answered — compare them and keep the better one.</span>
                <Button kind="primary" className="h-7" onClick={() => setCompareOpen(true)}>
                  Compare
                </Button>
                <button
                  type="button"
                  aria-label="Dismiss comparison"
                  onClick={() => setComparePair(null)}
                  className="grid size-6 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-hover hover:text-ink"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            )}
            {openId && composer}
          </div>
        </main>
      </div>

      {comparePair && (
        <CompareModal
          client={client}
          providers={app.providers}
          pricing={app.settings.modelPricing}
          showThinking={app.settings.showThinking}
          pair={comparePair}
          open={compareOpen}
          onClose={() => setCompareOpen(false)}
          onKeep={keepCompare}
        />
      )}

      <Modal
        title="Uncommitted changes"
        description={folder ? `git diff in ${folder}` : undefined}
        open={diffText !== null}
        onClose={() => setDiffText(null)}
        className="max-w-3xl"
      >
        <pre className="max-h-[55vh] overflow-auto rounded-xl bg-ground p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
          {diffText}
        </pre>
        <div className="mt-4 flex justify-end">
          <Button kind="primary" onClick={() => setDiffText(null)}>
            Done
          </Button>
        </div>
      </Modal>

      <Modal
        title="Slash commands"
        description="Type / at the start of a message. Enter runs the highlighted one instead of sending it."
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        className="max-w-lg"
      >
        <div className="space-y-2 text-sm leading-relaxed">
          <p>
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px]">/plan</code> — toggle plan mode:
            Hermes reads and proposes, but won’t change files or run commands.
          </p>
          <p>
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px]">/compact</code> — fold this
            chat’s earlier turns into a summary it keeps working from.
          </p>
          <p>
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px]">/model</code> — switch the model
            for the next reply.
          </p>
          <p>
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px]">/export</code> — save this chat as
            a Markdown file.
          </p>
          <p>
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px]">/diff</code> — show this folder’s
            uncommitted git changes.
          </p>
          <p>
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px]">/init</code> — have Hermes look
            through the folder and draft an <code className="font-mono text-[13px]">AGENTS.md</code> for it
            (needs plan mode off).
          </p>
          <p>
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px]">/tasks</code> — scheduled tasks:
            prompts that run themselves on a timer.
          </p>
          <p>
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px]">/new</code> — start a fresh chat.
          </p>
          <p>
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px]">/folder</code> — choose the folder
            this chat works in.
          </p>
          <p>
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px]">/settings</code> — open Settings.
          </p>
          <p>
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px]">/skill-name</code> — every skill in
            this folder’s <code className="font-mono text-[13px]">.hermes/skills</code> becomes a command; picking one
            attaches its instructions to your message.
          </p>
          <p className="text-muted">
            And <code className="font-mono text-[13px]">@</code> anywhere in a message attaches a file from the
            folder by name.
          </p>
        </div>
        <div className="mt-5 flex justify-end">
          <Button kind="primary" onClick={() => setHelpOpen(false)}>
            Done
          </Button>
        </div>
      </Modal>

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
          onOpenChat={(id) => {
            setSettings(null)
            open(id)
          }}
        />
      )}
    </div>
  )
}

/** Side-by-side answers from two models, with keep-the-winner buttons. */
function CompareModal({ client, providers, pricing, showThinking, pair, open, onClose, onKeep }: {
  client: Client
  providers: ProviderState[]
  pricing?: Record<string, { input: number; output: number }>
  showThinking: boolean
  pair: { mine: string; twin: string }
  open: boolean
  onClose: () => void
  onKeep: (keepId: string, dropId: string) => void
}) {
  const [mine, setMine] = useState<Conversation | null>(null)
  const [twin, setTwin] = useState<Conversation | null>(null)

  useEffect(() => {
    if (!open) return
    let live = true
    const load = async () => {
      const [a, b] = await Promise.all([client.getConversation(pair.mine), client.getConversation(pair.twin)])
      if (!live) return
      if (a) setMine(a)
      if (b) setTwin(b)
    }
    void load()
    const timer = setInterval(() => void load(), 1500)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [open, client, pair])

  const column = (conv: Conversation | null, keepId: string, dropId: string) => {
    const reply = conv ? [...conv.messages].reverse().find((message) => message.role === 'assistant') : undefined
    return (
      <div className="flex h-[54vh] min-w-0 flex-col overflow-hidden rounded-xl border border-line">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">
            {reply?.model ? modelName(reply.model, providers) : conv?.busy ? 'Answering…' : 'No answer yet'}
          </span>
          <Button kind="primary" className="h-7 shrink-0" disabled={!conv || conv.busy} onClick={() => onKeep(keepId, dropId)}>
            Keep this
          </Button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          {conv ? (
            <Thread
              conversation={conv}
              providers={providers}
              showThinking={showThinking}
              canApprove={false}
              onEdit={async () => false}
              onRetry={() => {}}
              onApprove={() => {}}
              pricing={pricing}
            />
          ) : (
            <p className="p-4 text-sm text-muted">Loading…</p>
          )}
        </div>
      </div>
    )
  }

  return (
    <Modal title="Compare answers" description="Both models got the same message. Keep the better answer — the other chat is deleted." open={open} onClose={onClose} className="max-w-5xl">
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {column(mine, pair.mine, pair.twin)}
        {column(twin, pair.twin, pair.mine)}
      </div>
    </Modal>
  )
}
