import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { conversationToHtml, conversationToMarkdown } from '../../shared/export-chat'
import { flushSync } from 'react-dom'
import { FlaskConical, LayoutTemplate, PanelRight, Settings as SettingsIcon, Workflow, X } from 'lucide-react'
import type {
  Attachment,
  ChatMode,
  Conversation,
  ConversationSummary,
  MessageSearchHit,
  ModelRef,
  PromptTemplate,
  ProviderId,
  ProviderState,
} from '../../shared/types'
import type { Client } from '../client'
import { modelName } from '../lib/models'
import { cn } from '../lib/utils'
import { SettingsDialog, type Section } from '../settings/settings-dialog'
import { Button, Confirm, Modal, Problem, fieldClass } from '../ui'
import { clampUiScale } from '../../shared/ui-scale'
import { scanSecrets } from '../../shared/secrets'
import { estimateCost, formatCost } from '../../shared/pricing'
import type { ChatActions } from './chat-menu'
import { Composer, type SlashCommand } from './composer'
import { ModelPicker } from './model-picker'
import { NewChat } from './new-chat'
import { Sidebar } from './sidebar'
import { GitPanel } from './git-panel'
import { TerminalDrawer } from './terminal-drawer'
import type { ApplyCodeDraft } from './markdown'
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
  /** A conversation to open on mount (detached `?chat=<id>` windows). */
  startConversationId?: string
}

export default function ChatApp({ client, online = true, phoneFooter, startConversationId }: Props) {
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
  const redactSecretsEnabled = app?.settings.redactSecrets !== false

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
      onProject: (id, projectId) => void run(client.setProject(id, projectId)),
      onBudget: (id) => openBudgetFor(id),
      onDetach: client.desktop ? (id) => void run(client.desktop!.openChatWindow(id)) : undefined,
      onShareGist: client.desktop
        ? (id) => {
            setGistUrl(undefined)
            setGistError(undefined)
            setGistFor(id)
          }
        : undefined,
      projects: app?.settings.projects ?? [],
    }),
    // exportChatById/exportPdfById/openBudgetFor are defined below with useCallback; the
    // closures only run on click, after they exist.
    [client, run, app?.settings.projects],
  )

  // Interface size: the root font-size drives every rem (and thus most of the UI).
  useEffect(() => {
    document.documentElement.style.fontSize = `${16 * clampUiScale(app?.settings.uiScale)}px`
  }, [app?.settings.uiScale])

  // A detached window (`?chat=<id>`) opens straight into its conversation.
  useEffect(() => {
    if (startConversationId && client.desktop && !detachedStart.current) {
      detachedStart.current = true
      open(startConversationId)
    }
  }, [startConversationId, client, open])

  const toggleWatch = () => {
    if (!client.desktop) return
    const next = !watchingBrowser
    setWatchingBrowser(next)
    void run(client.desktop.setBrowserVisible(next))
  }

  const shareGist = async () => {
    if (!gistFor || !client.desktop) return
    setGistBusy(true)
    setGistError(undefined)
    try {
      const url = await client.desktop.shareConversationAsGist(gistFor)
      setGistUrl(url)
      await navigator.clipboard.writeText(url).catch(() => {})
    } catch (e) {
      setGistError(e instanceof Error ? e.message : String(e))
    } finally {
      setGistBusy(false)
    }
  }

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

  // Daemon agent: works this chat toward a goal in the background, round by round.
  const daemon = conversation?.daemon
  const daemonOn = Boolean(daemon?.active)
  const [daemonPrompt, setDaemonPrompt] = useState(false)
  const [daemonGoal, setDaemonGoal] = useState('')
  const [daemonWorktree, setDaemonWorktree] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [splitId, setSplitId] = useState<string | null>(null)
  const [composerTick, setComposerTick] = useState(0)
  const [pendingProjectId, setPendingProjectId] = useState<string | null>(null)
  const [fixOpen, setFixOpen] = useState(false)
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [gitOpen, setGitOpen] = useState(false)
  const [watchingBrowser, setWatchingBrowser] = useState(false)
  const [chainOpen, setChainOpen] = useState(false)
  const [chainPick, setChainPick] = useState('')
  const [chainInput, setChainInput] = useState('')
  const [gistFor, setGistFor] = useState<string | null>(null)
  const [gistUrl, setGistUrl] = useState<string>()
  const [gistBusy, setGistBusy] = useState(false)
  const [gistError, setGistError] = useState<string>()
  const [applyDraft, setApplyDraft] = useState<ApplyCodeDraft | null>(null)
  const [applyPath, setApplyPath] = useState('')
  const detachedStart = useRef(false)
  const [fixCommand, setFixCommand] = useState('npm test')
  const [templateOpen, setTemplateOpen] = useState(false)
  const [templateTarget, setTemplateTarget] = useState<PromptTemplate | null>(null)
  const [slotValues, setSlotValues] = useState<Record<string, string>>({})
  const [budgetFor, setBudgetFor] = useState<string | null>(null)
  const [budgetText, setBudgetText] = useState('')
  const [budgetSpent, setBudgetSpent] = useState<number | null>(null)
  const [budgetCurrent, setBudgetCurrent] = useState<number | null>(null)
  const [paletteQuery, setPaletteQuery] = useState('')
  const [paletteHits, setPaletteHits] = useState<MessageSearchHit[]>([])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen((value) => !value)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // A snip finished in the main process: open the chat it created.
  useEffect(
    () =>
      client.subscribe((event) => {
        if (event.type === 'openConversation') open(event.id)
      }),
    [client, open],
  )
  // Ctrl+K also searches inside every message, not just titles.
  useEffect(() => {
    const query = paletteQuery.trim()
    if (query.length < 2) {
      setPaletteHits([])
      return
    }
    let current = true
    const timer = setTimeout(() => {
      void client.searchAllMessages(query).then(
        (hits) => {
          if (current) setPaletteHits(hits)
        },
        () => {
          if (current) setPaletteHits([])
        },
      )
    }, 250)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [client, paletteQuery])
  const [wtDiff, setWtDiff] = useState<string | null>(null)
  const toggleDaemon = useCallback(() => {
    if (!openId) {
      onError(new Error('Open a chat first — the daemon works on a chat.'))
      return
    }
    if (daemonOn) {
      void run(client.setDaemon(openId, null))
      setDaemonPrompt(false)
    } else {
      setDaemonWorktree(Boolean(app?.settings.daemonWorktree))
      setDaemonPrompt(true)
    }
  }, [app?.settings.daemonWorktree, client, daemonOn, onError, openId, run])
  const startDaemon = useCallback(() => {
    const goal = daemonGoal.trim()
    if (!openId || !goal) return
    void run(client.setDaemon(openId, goal, daemonWorktree))
    setDaemonPrompt(false)
    setDaemonGoal('')
  }, [client, daemonGoal, daemonWorktree, openId, run])
  const saveDaemonGoal = useCallback(() => {
    const goal = daemonGoal.trim()
    if (!goal || !client.desktop) return
    const goals = app?.settings.daemonGoals ?? []
    if (goals.includes(goal)) return
    void run(client.desktop.updateSettings({ daemonGoals: [...goals, goal] }))
  }, [app?.settings.daemonGoals, client, daemonGoal, run])
  const reviewWorktree = useCallback(async () => {
    if (!openId || !client.desktop) return
    try {
      setWtDiff(await client.desktop.daemonWorktreeDiff(openId))
    } catch (error) {
      onError(error as Error)
    }
  }, [client, onError, openId])
  const mergeWorktree = useCallback(() => {
    if (openId && client.desktop) void run(client.desktop.mergeDaemonWorktree(openId))
  }, [client, openId, run])
  const discardWorktree = useCallback(() => {
    if (openId && client.desktop) void run(client.desktop.discardDaemonWorktree(openId))
  }, [client, openId, run])
  const openPr = useCallback(() => {
    if (!openId || !client.desktop) return
    void run(
      (async () => {
        const url = await client.desktop!.openDaemonPr(openId)
        try {
          await navigator.clipboard.writeText(url)
        } catch {
          // The copied link is a courtesy; the PR is open either way.
        }
        window.open(url, '_blank')
      })(),
    )
  }, [client, openId, run])
  const openBudgetFor = useCallback(
    (id: string) => {
      setBudgetFor(id)
      setBudgetText('')
      setBudgetSpent(null)
      setBudgetCurrent(null)
      void client.getConversation(id).then(
        (conv) => {
          if (!conv) return
          setBudgetText(conv.budgetUsd ? String(conv.budgetUsd) : '')
          setBudgetCurrent(conv.budgetUsd ?? null)
          setBudgetSpent(
            conv.messages.reduce(
              (sum, entry) =>
                sum +
                (entry.role === 'assistant' && entry.model
                  ? (estimateCost(entry.model, entry.usage, app?.settings.modelPricing) ?? 0)
                  : 0),
              0,
            ),
          )
        },
        () => {},
      )
    },
    [app?.settings.modelPricing, client],
  )
  const saveBudget = (usd: number | null) => {
    if (!budgetFor) return
    void run(client.setChatBudget(budgetFor, usd))
    setBudgetFor(null)
  }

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
          const content =
            format === 'md'
              ? conversationToMarkdown(conv, redactSecretsEnabled)
              : conversationToHtml(conv, redactSecretsEnabled)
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
    [client, desktop, run, redactSecretsEnabled],
  )

  const exportPdfById = useCallback(
    (id: string) => {
      void run(
        (async () => {
          if (!desktop) return
          const conv = await client.getConversation(id)
          if (!conv) throw new Error('That chat could not be opened for export.')
          const base = conv.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'chat'
          await desktop.saveChatPdf(`${base}.pdf`, conversationToHtml(conv, redactSecretsEnabled))
        })(),
      )
    },
    [client, desktop, run, redactSecretsEnabled],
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
    (stepId: string, approve: boolean, content?: string) =>
      void run(client.approveStep(openId!, stepId, approve, content)),
    [client, openId, run],
  )
  const onUndo = useCallback(
    (stepId: string) => void run(desktop!.undoStep(openId!, stepId)),
    [desktop, openId, run],
  )
  const onUndoTurn = useCallback(
    (messageId: string) => void run(desktop!.undoTurn(openId!, messageId)),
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
    const markdown = conversationToMarkdown(conversation, redactSecretsEnabled)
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
  }, [conversation, desktop, onError, openId, run, redactSecretsEnabled])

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
          workspace: openId ? undefined : pendingProjectId ? undefined : app.settings.workspace,
          projectId: openId ? undefined : (pendingProjectId ?? undefined),
        })
        // The reader may have moved on to another chat in the meantime.
        setOpenId((current) => (current === openId ? id : current))
        if (!openId) setPendingProjectId(null)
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
    ...(openId
      ? [
          {
            id: 'daemon',
            name: 'daemon',
            icon: 'daemon' as const,
            description: daemonOn
              ? `Stop the daemon agent (round ${daemon?.rounds ?? 0} of ${daemon?.maxRounds ?? 20})`
              : 'Daemon agent: Hermes keeps working toward a goal in the background',
            run: toggleDaemon,
          },
        ]
      : []),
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

  const daemonBanner = daemonPrompt ? (
    <div className="mb-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3">
      <p className="text-sm font-medium">Daemon agent</p>
      <p className="mt-0.5 text-xs text-muted">
        Hermes will keep working toward this goal on its own, round by round (you can stop it any time). Approvals
        still apply unless auto-approve is on.
      </p>
      <div className="mt-2 flex gap-2">
        <input
          value={daemonGoal}
          onChange={(event) => setDaemonGoal(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') startDaemon()
          }}
          placeholder="Goal — e.g. Fix every failing test in this folder"
          className="min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 py-2 text-sm outline-none focus:border-amber-500/60"
        />
        <button
          type="button"
          onClick={startDaemon}
          disabled={!daemonGoal.trim()}
          className="shrink-0 rounded-lg bg-amber-500 px-3 py-2 text-sm font-medium text-black disabled:opacity-40"
        >
          Start daemon
        </button>
        <button
          type="button"
          onClick={() => setDaemonPrompt(false)}
          className="shrink-0 rounded-lg border border-line px-3 py-2 text-sm text-muted hover:text-ink"
        >
          Cancel
        </button>
      </div>
      {(app.settings.daemonGoals ?? []).length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {(app.settings.daemonGoals ?? []).map((goal) => (
            <button
              key={goal}
              type="button"
              onClick={() => setDaemonGoal(goal)}
              className="rounded-full border border-line px-2.5 py-1 text-xs text-muted hover:text-ink"
            >
              {goal.length > 42 ? `${goal.slice(0, 42)}…` : goal}
            </button>
          ))}
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {folder && (
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={daemonWorktree}
              onChange={(event) => setDaemonWorktree(event.target.checked)}
              className="size-4 accent-amber-500"
            />
            Work in a git worktree (isolated branch — review & merge when done)
          </label>
        )}
        <button
          type="button"
          onClick={saveDaemonGoal}
          disabled={!daemonGoal.trim() || (app.settings.daemonGoals ?? []).includes(daemonGoal.trim())}
          className="text-xs text-amber-500 hover:underline disabled:opacity-40"
        >
          Save as goal template
        </button>
      </div>
    </div>
  ) : daemonOn && daemon ? (
    <div className="mb-2 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm">
      <span className="size-2 shrink-0 animate-pulse rounded-full bg-amber-500" />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">Daemon</span> — round {daemon.rounds} of {daemon.maxRounds}: {daemon.goal}
        {daemon.spentUsd ? ` · ${formatCost(daemon.spentUsd)} spent` : ''}
      </span>
      <button
        type="button"
        onClick={() => openId && void run(client.setDaemon(openId, null))}
        className="shrink-0 rounded-lg border border-amber-500/50 px-2.5 py-1 text-xs font-medium text-amber-500 hover:bg-amber-500/10"
      >
        Stop
      </button>
    </div>
  ) : daemon?.worktree ? (
    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/5 px-3 py-2 text-sm">
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">Daemon worktree ready</span> — branch {daemon.worktree.branch}. Review the
        changes, then merge or discard them.
      </span>
      <button
        type="button"
        onClick={() => void reviewWorktree()}
        className="shrink-0 rounded-lg border border-line px-2.5 py-1 text-xs font-medium hover:bg-raised"
      >
        Review
      </button>
      <button
        type="button"
        onClick={openPr}
        title="Push this branch and open a GitHub pull request (the link is copied)"
        className="shrink-0 rounded-lg border border-blue/50 px-2.5 py-1 text-xs font-medium text-blue hover:bg-blue/10"
      >
        Open PR
      </button>
      <button
        type="button"
        onClick={mergeWorktree}
        className="shrink-0 rounded-lg bg-emerald-500 px-2.5 py-1 text-xs font-medium text-black hover:opacity-90"
      >
        Merge
      </button>
      <button
        type="button"
        onClick={discardWorktree}
        className="shrink-0 rounded-lg border border-red/40 px-2.5 py-1 text-xs font-medium text-red hover:bg-red/10"
      >
        Discard
      </button>
    </div>
  ) : null

  const fixLoop = conversation?.fixLoop
  const fixBanner =
    desktop && fixLoop?.active ? (
      <div className="mb-2 flex items-center gap-2 rounded-xl border border-blue/40 bg-blue/5 px-3 py-2 text-sm">
        <span className="size-2 shrink-0 animate-pulse rounded-full bg-blue" />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">Fix loop</span> — round {fixLoop.rounds} of {fixLoop.maxRounds}:{' '}
          <code className="font-mono text-xs">{fixLoop.command}</code>
        </span>
        <button
          type="button"
          onClick={() => openId && void run(desktop.stopFixLoop(openId))}
          className="shrink-0 rounded-lg border border-blue/50 px-2.5 py-1 text-xs font-medium text-blue hover:bg-blue/10"
        >
          Stop
        </button>
      </div>
    ) : null

  const chainDef = conversation?.chain
    ? (app.settings.chains ?? []).find((entry) => entry.id === conversation.chain!.chainId)
    : undefined
  const chainBanner =
    desktop && conversation?.chain ? (
      <div className="mb-2 flex items-center gap-2 rounded-xl border border-blue/40 bg-blue/5 px-3 py-2 text-sm">
        <span className="size-2 shrink-0 animate-pulse rounded-full bg-blue" />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">Chain{chainDef ? ` “${chainDef.name}”` : ''}</span> — step{' '}
          {conversation.chain.stepIndex + 1}
          {chainDef ? ` of ${chainDef.steps.length}, running` : ' running'}
        </span>
        <button
          type="button"
          onClick={() => openId && void run(client.stopChain(openId))}
          className="shrink-0 rounded-lg border border-blue/50 px-2.5 py-1 text-xs font-medium text-blue hover:bg-blue/10"
        >
          Stop
        </button>
      </div>
    ) : null

  const chainModal = chainOpen && openId && desktop && (
    <Modal title="Run a chain" open onClose={() => setChainOpen(false)}>
      <p className="text-sm leading-relaxed text-muted">
        Each step runs as its own reply; its answer fills {'{{input}}'} in the next step. Stop the run any time from
        the banner above the message box.
      </p>
      <div className="mt-3 space-y-2">
        {(app.settings.chains ?? []).map((chain) => (
          <button
            key={chain.id}
            type="button"
            onClick={() => setChainPick(chain.id)}
            className={cn(
              'block w-full rounded-lg border px-3 py-2 text-left text-sm',
              chain.id === chainPick ? 'border-blue bg-blue/5' : 'border-line hover:bg-hover',
            )}
          >
            <span className="font-medium">{chain.name}</span>
            <span className="text-muted">
              {' '}
              — {chain.steps.length} step{chain.steps.length === 1 ? '' : 's'}:{' '}
              {chain.steps.map((step) => step.label || 'step').join(' → ')}
            </span>
          </button>
        ))}
      </div>
      <textarea
        value={chainInput}
        onChange={(event) => setChainInput(event.target.value)}
        rows={3}
        placeholder="Starting input for step one (optional)"
        aria-label="Chain starting input"
        className={`${fieldClass} mt-3 w-full resize-y`}
      />
      <div className="mt-4 flex justify-end gap-2">
        <Button className="h-9" onClick={() => setChainOpen(false)}>
          Cancel
        </Button>
        <Button
          kind="primary"
          className="h-9"
          disabled={!chainPick}
          onClick={() => {
            void run(client.startChain(openId, chainPick, chainInput))
            setChainOpen(false)
          }}
        >
          Run chain
        </Button>
      </div>
    </Modal>
  )

  const gistModal = gistFor !== null && (
    <Modal title="Share as a GitHub Gist" open onClose={() => setGistFor(null)}>
      <p className="text-sm leading-relaxed text-muted">
        Publishes this chat as a private Gist through the GitHub CLI (<code className="font-mono text-xs">gh</code>),
        with likely secrets redacted when the scanner is on. Anyone with the link can read it.
      </p>
      {gistError && <Problem className="mt-3">{gistError}</Problem>}
      {gistUrl ? (
        <>
          <p className="mt-3 text-sm">Gist created — its link is on your clipboard:</p>
          <a
            href={gistUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-1 block truncate font-mono text-sm text-blue hover:brightness-110"
          >
            {gistUrl}
          </a>
          <div className="mt-4 flex justify-end">
            <Button className="h-9" onClick={() => setGistFor(null)}>
              Done
            </Button>
          </div>
        </>
      ) : (
        <div className="mt-4 flex justify-end gap-2">
          <Button className="h-9" onClick={() => setGistFor(null)}>
            Cancel
          </Button>
          <Button kind="primary" className="h-9" disabled={gistBusy} onClick={() => void shareGist()}>
            {gistBusy ? 'Sharing…' : 'Create gist'}
          </Button>
        </div>
      )}
    </Modal>
  )

  const applySecrets = applyDraft ? scanSecrets(applyDraft.code).length : 0
  const applyModal = applyDraft !== null && openId && desktop && (
    <Modal title="Apply code block" open onClose={() => setApplyDraft(null)}>
      <p className="text-sm text-muted">Writes this code into your chat’s folder. Nothing runs — it’s just a file.</p>
      <input
        value={applyPath}
        onChange={(event) => setApplyPath(event.target.value)}
        aria-label="File path"
        placeholder="src/example.ts"
        className={`${fieldClass} mt-3 w-full`}
      />
      {applySecrets > 0 && (
        <p className="mt-2 text-sm text-amber">
          Heads up: this looks like it contains {applySecrets} secret{applySecrets === 1 ? '' : 's'} — they’ll land
          in the file as-is.
        </p>
      )}
      <pre className="mt-3 max-h-64 overflow-auto rounded-lg border border-line bg-ground px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre">
        {applyDraft.code}
      </pre>
      <div className="mt-4 flex justify-end gap-2">
        <Button className="h-9" onClick={() => setApplyDraft(null)}>
          Cancel
        </Button>
        <Button
          kind="primary"
          className="h-9"
          disabled={!applyPath.trim()}
          onClick={async () => {
            if (await run(desktop.applyCodeBlock(openId, applyPath.trim(), applyDraft.code))) setApplyDraft(null)
          }}
        >
          Write file
        </Button>
      </div>
    </Modal>
  )

  const wtDiffModal = wtDiff !== null && (
    <Modal title="Daemon worktree changes" open onClose={() => setWtDiff(null)} className="max-w-3xl">
      <pre className="max-h-[60vh] overflow-auto rounded-lg border border-line bg-surface p-3 text-xs leading-relaxed whitespace-pre">
        {wtDiff || 'No changes.'}
      </pre>
    </Modal>
  )

  // Ctrl+K command palette: chats, slash commands, settings, actions.
  const paletteActions: PaletteItem[] = [
    ...app.conversations.map((entry) => ({
      id: `chat-${entry.id}`,
      label: entry.title,
      hint: entry.daemon?.active ? 'Chat · daemon running' : 'Open chat',
      run: () => open(entry.id),
    })),
    ...commands.map((command) => ({
      id: `cmd-${command.id}`,
      label: `/${command.name}`,
      hint: command.description,
      run: () => void command.run(),
    })),
    { id: 'act-new', label: 'New chat', hint: 'Action', run: () => open(null) },
    ...paletteHits.map((hit) => ({
      id: `hit-${hit.conversationId}-${hit.messageId}`,
      label: `${hit.title} — ${hit.snippet}`,
      hint: hit.role === 'user' ? 'You said' : 'Hermes said',
      run: () => open(hit.conversationId),
    })),
    ...(app.settings.projects ?? []).map((project) => ({
      id: `proj-new-${project.id}`,
      label: `New chat in ${project.name}`,
      hint: 'Project',
      run: () => {
        setPendingProjectId(project.id)
        if (project.model) setPickedModel(project.model)
        open(null)
      },
    })),
    ...(openId && desktop && folder
      ? [
          {
            id: 'act-fix',
            label: 'Fix loop — run a command until it passes',
            hint: 'Action',
            run: () => setFixOpen(true),
          },
        ]
      : []),
    ...(openId
      ? [
          {
            id: 'act-split',
            label: splitId ? 'Close split view' : 'Split view — a second chat beside this one',
            hint: 'Action',
            run: () => toggleSplit(),
          },
          {
            id: 'act-budget',
            label: 'Chat budget…',
            hint: 'Cap estimated spend for this chat',
            run: () => openBudgetFor(openId),
          },
        ]
      : []),
    ...(openId && desktop
      ? [
          {
            id: 'act-detach',
            label: 'Open this chat in a new window',
            hint: 'Action',
            run: () => void run(desktop.openChatWindow(openId)),
          },
          {
            id: 'act-watch',
            label: watchingBrowser ? 'Hide the agent’s browser' : 'Watch the agent’s browser',
            hint: 'Action',
            run: () => toggleWatch(),
          },
          {
            id: 'act-terminal',
            label: 'Terminal drawer',
            hint: 'Action',
            run: () => setTerminalOpen((v) => !v),
          },
          {
            id: 'act-git',
            label: 'Git panel',
            hint: 'Action',
            run: () => setGitOpen((v) => !v),
          },
        ]
      : []),
    ...(openId && desktop && (app.settings.chains?.length ?? 0) > 0
      ? [
          {
            id: 'act-chain',
            label: 'Run a chain…',
            hint: 'Action',
            run: () => {
              setChainPick((current) => current || (app.settings.chains ?? [])[0]?.id || '')
              setChainOpen(true)
            },
          },
        ]
      : []),
    {
      id: 'act-brief',
      label: 'Morning brief',
      hint: 'Digest of the last 24 hours',
      run: () => {
        void (async () => {
          if (!desktop) return
          open(await desktop.createMorningBrief())
        })()
      },
    },
    { id: 'act-plan', label: plan ? 'Turn plan mode off' : 'Turn plan mode on', hint: 'Action', run: onPlanToggle },
    {
      id: 'act-daemon',
      label: daemonOn ? 'Stop daemon agent' : 'Start daemon agent…',
      hint: 'Action',
      run: toggleDaemon,
    },
    { id: 'set-usage', label: 'Usage & spend', hint: 'Settings', run: () => setSettings('usage') },
    { id: 'set-models', label: 'Settings → Models', hint: 'Settings', run: () => setSettings('models') },
    { id: 'set-general', label: 'Settings → General', hint: 'Settings', run: () => setSettings('general') },
    { id: 'set-tasks', label: 'Settings → Tasks', hint: 'Settings', run: () => setSettings('tasks') },
    { id: 'set-tools', label: 'Settings → Tools & MCP', hint: 'Settings', run: () => setSettings('tools') },
    { id: 'set-phone', label: 'Settings → Phone', hint: 'Settings', run: () => setSettings('phone') },
    { id: 'set-updates', label: 'Settings → Updates', hint: 'Settings', run: () => setSettings('updates') },
    { id: 'set-memory', label: 'Settings → Memory', hint: 'Settings', run: () => setSettings('memory') },
    { id: 'set-projects', label: 'Settings → Projects', hint: 'Settings', run: () => setSettings('projects') },
  ]
  const paletteEl = paletteOpen ? (
    <CommandPalette
      items={paletteActions}
      onClose={() => {
        setPaletteOpen(false)
        setPaletteQuery('')
        setPaletteHits([])
      }}
      onQuery={setPaletteQuery}
    />
  ) : null

  const draftKey = openId ?? 'new'
  const pillClass = (active: boolean) =>
    cn(
      'flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium transition-colors pointer-coarse:py-2',
      active ? 'border-blue/50 bg-blue/10 text-blue' : 'border-line text-muted hover:text-ink',
    )
  const templates = app.settings.promptTemplates ?? []
  const insertTemplate = (template: PromptTemplate, values: Record<string, string>) => {
    drafts.current[draftKey] = template.prompt.replace(
      /{{\s*([\w-]+)\s*}}/g,
      (_match, slot: string) => values[slot]?.trim() || `{{${slot}}}`,
    )
    setComposerTick((tick) => tick + 1)
  }
  const toggleSplit = () => {
    if (splitId) {
      setSplitId(null)
      return
    }
    const other = app.conversations.find((entry) => entry.id !== openId)
    if (other) setSplitId(other.id)
  }
  // A phone on plain HTTP has the constructor but no microphone permission to
  // give: offer the button only where the browser will actually listen.
  const voiceSupported =
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window) && window.isSecureContext !== false
  const composer = (
    <Composer
      key={`${draftKey}:${composerTick}`}
      envelope={!openId}
      initialText={drafts.current[draftKey] ?? ''}
      busy={conversation?.busy ?? false}
      blocked={
        !online
          ? 'Your PC isn’t reachable'
          : !model
            ? 'Choose a model first'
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
      daemonOn={daemonOn}
      onDaemonToggle={openId ? toggleDaemon : undefined}
      mentionApi={mentionApi}
      commands={commands}
      loadSkills={loadSkills}
      voiceOn={voiceOn}
      onVoiceToggle={voiceSupported ? toggleVoice : undefined}
      watchOn={watchOn}
      watchImage={watchImage}
      onWatchToggle={desktop ? setWatch : undefined}
      toolbarExtra={
        <>
          {templates.length > 0 && (
            <button
              type="button"
              onClick={() => setTemplateOpen(true)}
              title="Insert a prompt template"
              className={pillClass(false)}
            >
              <LayoutTemplate className="size-4" />
              <span className="max-sm:hidden">Templates</span>
            </button>
          )}
          {openId && (app.settings.chains?.length ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => {
                setChainPick((app.settings.chains ?? [])[0]?.id ?? '')
                setChainInput('')
                setChainOpen(true)
              }}
              title="Run a saved chain: steps that feed each other"
              className={pillClass(Boolean(conversation?.chain))}
            >
              <Workflow className="size-4" />
              <span className="max-sm:hidden">Chain</span>
            </button>
          )}
          {openId && desktop && folder && (
            <button
              type="button"
              onClick={() => setFixOpen(true)}
              title="Fix loop: run a command, fix what fails, repeat until it passes"
              className={pillClass(Boolean(conversation?.fixLoop?.active))}
            >
              <FlaskConical className="size-4" />
              <span className="max-sm:hidden">Fix loop</span>
            </button>
          )}
          {openId && (
            <button
              type="button"
              aria-pressed={Boolean(splitId)}
              onClick={toggleSplit}
              title="Split view: a second chat beside this one"
              className={pillClass(Boolean(splitId))}
            >
              <PanelRight className="size-4" />
              <span className="max-sm:hidden">Split</span>
            </button>
          )}
        </>
      }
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
          openSignal={modelSignal}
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
        terminalOpen={terminalOpen}
        onTerminal={desktop ? () => setTerminalOpen((v) => !v) : undefined}
        gitOpen={gitOpen}
        onGit={desktop ? () => setGitOpen((v) => !v) : undefined}
        watching={watchingBrowser}
        onWatch={desktop ? () => toggleWatch() : undefined}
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
              projects={app.settings.projects ?? []}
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

          {!openId && pendingProjectId && (
            <p className="border-b border-line px-4 py-1.5 text-center text-xs text-muted">
              New chat will belong to{' '}
              <span className="text-ink">
                {app.settings.projects?.find((project) => project.id === pendingProjectId)?.name}
              </span>{' '}
              <button
                type="button"
                className="text-blue hover:underline"
                onClick={() => setPendingProjectId(null)}
              >
                undo
              </button>
            </p>
          )}
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">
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
                onUndoTurn={desktop ? onUndoTurn : undefined}
                onSaveFiles={desktop ? onSaveFiles : undefined}
                onCompact={onCompact}
                onFork={forkFrom}
                onApplyCode={
                  desktop
                    ? (draft) => {
                        setApplyDraft(draft)
                        setApplyPath(draft.suggestedPath)
                      }
                    : undefined
                }
                pricing={app.settings.modelPricing}
              />
            ) : (
              <div className="flex-1" />
            )
          ) : (
            <NewChat model={model && modelName(model, app.providers)} mode={mode} composer={composer} onMode={setPickedMode} />
          )}
            </div>
            {splitId && openId && splitId !== openId && (
              <SplitPane
                key={splitId}
                client={client}
                conversationId={splitId}
                conversations={app.conversations}
                providers={app.providers}
                showThinking={app.settings.showThinking}
                canApprove={!!desktop || app.settings.phoneApprovals}
                pricing={app.settings.modelPricing}
                fallbackModel={model}
                onSwitch={setSplitId}
                onClose={() => setSplitId(null)}
                run={run}
              />
            )}
          </div>

          {gitOpen && desktop && <GitPanel desktop={desktop} folder={folder} onClose={() => setGitOpen(false)} />}
          {terminalOpen && desktop && (
            <TerminalDrawer desktop={desktop} cwd={folder} onClose={() => setTerminalOpen(false)} />
          )}
          <div className={cn('mx-auto w-full max-w-3xl px-3 sm:px-6', openId && 'pb-[max(1rem,env(safe-area-inset-bottom))]')}>
            {problem && (
              <Problem className={openId ? 'mb-2' : 'mb-4'} onDismiss={() => setProblem(null)}>
                {problem}
              </Problem>
            )}
            {openId && (
              <>
                {daemonBanner}
                {fixBanner}
                {chainBanner}
                {composer}
              </>
            )}
          </div>
        </main>
      </div>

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
        title="Fix loop"
        description="Hermes runs the command, fixes what fails, and repeats until it passes (up to 10 rounds). Every command still waits for your approval unless auto-approve is on, and a chat budget can stop it."
        open={fixOpen}
        onClose={() => setFixOpen(false)}
        className="max-w-md"
      >
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const command = fixCommand.trim()
            if (!command || !openId || !desktop) return
            setFixOpen(false)
            void run(desktop.startFixLoop(openId, command))
          }}
        >
          <input
            autoFocus
            value={fixCommand}
            onChange={(event) => setFixCommand(event.target.value)}
            aria-label="Command to keep passing"
            placeholder="npm test"
            className={fieldClass}
          />
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" onClick={() => setFixOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" kind="primary" disabled={!fixCommand.trim() || Boolean(conversation?.busy)}>
              Start fix loop
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        title="Prompt templates"
        description="Pick one — its {{slots}} are filled in next, then the prompt lands in the message box."
        open={templateOpen && !templateTarget}
        onClose={() => setTemplateOpen(false)}
        className="max-w-md"
      >
        <div className="mt-1 space-y-0.5">
          {templates.map((template) => (
            <button
              key={template.id}
              type="button"
              className="w-full rounded-lg px-2.5 py-2 text-left hover:bg-hover"
              onClick={() => {
                if (templateSlots(template.prompt).length === 0) {
                  insertTemplate(template, {})
                  setTemplateOpen(false)
                } else {
                  setSlotValues(Object.fromEntries(templateSlots(template.prompt).map((slot) => [slot, ''])))
                  setTemplateTarget(template)
                }
              }}
            >
              <span className="block truncate text-sm font-medium">{template.name}</span>
              <span className="block truncate text-xs text-muted">{template.prompt}</span>
            </button>
          ))}
        </div>
      </Modal>

      <Modal
        title={templateTarget ? `Template — ${templateTarget.name}` : 'Template'}
        open={templateTarget !== null}
        onClose={() => setTemplateTarget(null)}
        className="max-w-md"
      >
        {templateTarget && (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              insertTemplate(templateTarget, slotValues)
              setTemplateTarget(null)
              setTemplateOpen(false)
            }}
          >
            <div className="mt-2 space-y-3">
              {templateSlots(templateTarget.prompt).map((slot, slotIndex) => (
                <label key={slot} className="block">
                  <span className="text-sm text-muted">{slot}</span>
                  <input
                    autoFocus={slotIndex === 0}
                    value={slotValues[slot] ?? ''}
                    onChange={(event) => setSlotValues((current) => ({ ...current, [slot]: event.target.value }))}
                    aria-label={slot}
                    className={`${fieldClass} mt-1`}
                  />
                </label>
              ))}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" onClick={() => setTemplateTarget(null)}>
                Back
              </Button>
              <Button
                type="submit"
                kind="primary"
                disabled={templateSlots(templateTarget.prompt).some((slot) => !slotValues[slot]?.trim())}
              >
                Insert prompt
              </Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        title="Chat budget"
        description="Estimated spend cap for this chat, from the token counts providers report. New replies stop once it is spent."
        open={budgetFor !== null}
        onClose={() => setBudgetFor(null)}
        className="max-w-md"
      >
        <p className="mt-1 text-sm text-muted">
          Spent so far:{' '}
          <span className="font-medium text-ink">{budgetSpent == null ? '…' : formatCost(budgetSpent)}</span>
          {budgetCurrent != null && (
            <>
              {' '}
              of <span className="font-medium text-ink">{formatCost(budgetCurrent)}</span>
            </>
          )}
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const parsed = Number.parseFloat(budgetText)
            saveBudget(Number.isFinite(parsed) && parsed > 0 ? parsed : null)
          }}
        >
          <input
            type="number"
            min={0}
            step="0.1"
            value={budgetText}
            onChange={(event) => setBudgetText(event.target.value)}
            placeholder="No cap (USD)"
            aria-label="Chat budget in USD"
            className={`${fieldClass} mt-3`}
          />
          <div className="mt-4 flex justify-end gap-2">
            {budgetCurrent != null && (
              <Button type="button" onClick={() => saveBudget(null)}>
                Remove cap
              </Button>
            )}
            <Button type="button" onClick={() => setBudgetFor(null)}>
              Cancel
            </Button>
            <Button type="submit" kind="primary">
              Save budget
            </Button>
          </div>
        </form>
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
        <>
        {wtDiffModal}
          {chainModal}
          {gistModal}
          {applyModal}
        {paletteEl}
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
        </>
      )}
    </div>
  )
}


/** The {{slots}} a prompt template asks for, in order, without repeats. */
function templateSlots(prompt: string): string[] {
  return [...new Set([...prompt.matchAll(/{{\s*([\w-]+)\s*}}/g)].map((match) => match[1]))]
}

/** A second chat beside the main one: read it, reply in it, approve its steps. */
function SplitPane({
  client,
  conversationId,
  conversations,
  providers,
  showThinking,
  canApprove,
  pricing,
  fallbackModel,
  onSwitch,
  onClose,
  run,
}: {
  client: Client
  conversationId: string
  conversations: ConversationSummary[]
  providers: ProviderState[]
  showThinking: boolean
  canApprove: boolean
  pricing?: Record<string, { input: number; output: number }>
  fallbackModel: ModelRef | null
  onSwitch: (id: string) => void
  onClose: () => void
  run: (action: Promise<unknown>) => Promise<boolean>
}) {
  const desktop = client.desktop
  const [conv, setConv] = useState<Conversation | null>(null)
  const [text, setText] = useState('')
  const lastLoad = useRef(0)
  const load = useCallback(async () => {
    const fresh = await client.getConversation(conversationId)
    if (fresh) setConv(fresh)
  }, [client, conversationId])
  useEffect(() => {
    setConv(null)
    setText('')
    void load()
  }, [conversationId, load])
  useEffect(
    () =>
      client.subscribe((event) => {
        if (event.type === 'conversation' && event.conversation.id === conversationId) {
          setConv(event.conversation)
        } else if ('conversationId' in event && event.conversationId === conversationId) {
          const now = Date.now()
          if (now - lastLoad.current > 300) {
            lastLoad.current = now
            void load()
          }
        }
      }),
    [client, conversationId, load],
  )
  const model: ModelRef | null =
    [...(conv?.messages ?? [])].reverse().find((entry) => entry.model)?.model ?? fallbackModel
  const mode = conv?.mode ?? 'standard'
  const send = () => {
    const value = text.trim()
    if (!value || !model || conv?.busy) return
    setText('')
    void run(client.send({ conversationId, text: value, model, mode }))
  }
  return (
    <section aria-label="Split chat" className="flex min-w-0 flex-1 flex-col border-l border-line">
      <div className="flex items-center gap-1 border-b border-line px-3 py-1.5">
        <select
          value={conversationId}
          onChange={(event) => onSwitch(event.target.value)}
          aria-label="Split chat"
          className="min-w-0 flex-1 truncate rounded-md bg-transparent px-1 py-1 text-sm outline-none hover:bg-hover"
        >
          {conversations.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.title}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close split view"
          title="Close split view"
          className="shrink-0 rounded-md p-1.5 text-muted hover:bg-hover hover:text-ink"
        >
          <X className="size-4" />
        </button>
      </div>
      {conv ? (
        <Thread
          key={conversationId}
          conversation={conv}
          providers={providers}
          showThinking={showThinking}
          canApprove={canApprove}
          onEdit={(messageId, next) =>
            model ? run(client.editMessage(conversationId, messageId, next, { model, mode })) : Promise.resolve(false)
          }
          onRetry={() => {
            if (model) void run(client.regenerate(conversationId, { model, mode }))
          }}
          onApprove={(stepId, approve, content) =>
            void run(client.approveStep(conversationId, stepId, approve, content))
          }
          onUndo={desktop ? (stepId) => void run(desktop.undoStep(conversationId, stepId)) : undefined}
          onUndoTurn={desktop ? (messageId) => void run(desktop.undoTurn(conversationId, messageId)) : undefined}
          onCompact={desktop ? () => void run(desktop.compactConversation(conversationId)) : undefined}
          onFork={(messageId) =>
            void run(
              (async () => {
                onSwitch(await client.forkConversation(conversationId, messageId))
              })(),
            )
          }
          pricing={pricing}
        />
      ) : (
        <div className="flex-1" />
      )}
      <div className="border-t border-line p-3">
        {conv?.busy ? (
          <Button className="h-9" onClick={() => void run(client.stop(conversationId))}>
            Stop reply
          </Button>
        ) : (
          <div className="flex items-end gap-2">
            <textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  send()
                }
              }}
              rows={2}
              placeholder="Reply in this chat…"
              aria-label="Reply in the split chat"
              className="min-w-0 flex-1 resize-none rounded-xl border border-line bg-ground px-3 py-2 text-sm outline-none placeholder:text-muted focus:border-blue/50"
            />
            <Button kind="primary" className="h-9 shrink-0" disabled={!text.trim() || !model} onClick={send}>
              Send
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}

interface PaletteItem {
  id: string
  label: string
  hint?: string
  run: () => void
}

/** Ctrl+K overlay: fuzzy-free substring search over chats, commands and settings. */
function CommandPalette({ items, onClose, onQuery }: { items: PaletteItem[]; onClose: () => void; onQuery?: (query: string) => void }) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const needle = query.trim().toLowerCase()
  const filtered = (needle ? items.filter((item) => item.label.toLowerCase().includes(needle)) : items).slice(0, 60)

  useEffect(() => setIndex(0), [query])
  useEffect(() => onQuery?.(query), [onQuery, query])
  const choose = (item: PaletteItem | undefined) => {
    if (!item) return
    onClose()
    item.run()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-3 pt-[10vh]" onClick={onClose}>
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-raised shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setIndex((value) => Math.min(value + 1, filtered.length - 1))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setIndex((value) => Math.max(value - 1, 0))
            } else if (event.key === 'Enter') {
              choose(filtered[index])
            } else if (event.key === 'Escape') {
              onClose()
            }
          }}
          placeholder="Jump to a chat, message, command or setting…"
          className="w-full border-b border-line bg-transparent px-4 py-3 text-[15px] outline-none placeholder:text-muted"
        />
        <div className="max-h-[50vh] overflow-y-auto p-1.5">
          {filtered.length === 0 && <p className="px-3 py-4 text-sm text-muted">Nothing matches “{query}”.</p>}
          {filtered.map((item, itemIndex) => (
            <button
              key={item.id}
              type="button"
              onMouseEnter={() => setIndex(itemIndex)}
              onClick={() => choose(item)}
              className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm ${
                itemIndex === index ? 'bg-blue/15' : 'hover:bg-ground'
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.hint && <span className="max-w-44 shrink-0 truncate text-xs text-muted">{item.hint}</span>}
            </button>
          ))}
        </div>
        <p className="border-t border-line px-4 py-2 text-xs text-muted">↑↓ navigate · Enter open · Esc close</p>
      </div>
    </div>
  )
}
