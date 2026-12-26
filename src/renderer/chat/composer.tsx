import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { DropdownMenu } from 'radix-ui'
import { ArrowUp, AudioLines, Bot, Check, ChevronDown, CircleHelp, Clock, Download, Eye, FileText, FolderOpen, GitBranch, ListChecks, Mic, Minimize2, Orbit, Paperclip, Settings, Sparkles, Square, SquarePen, WandSparkles, X } from 'lucide-react'
import type { Attachment, ChatMode, SkillInfo } from '../../shared/types'
import { MODES, modeInfo } from '../lib/models'
import { cn } from '../lib/utils'
import { MenuItem, Stripe, popupClass } from '../ui'
import { pickerClass } from './model-picker'
import { MiniStamp, Stamp } from './stamp'

const touch = window.matchMedia('(pointer: coarse)').matches

const COMMAND_ICONS = {
  plan: ListChecks,
  compact: Minimize2,
  new: SquarePen,
  folder: FolderOpen,
  settings: Settings,
  help: CircleHelp,
  skill: Sparkles,
  model: Bot,
  download: Download,
  tasks: Clock,
  diff: GitBranch,
  init: WandSparkles,
  daemon: Orbit,
} as const

export type SlashIcon = keyof typeof COMMAND_ICONS

/** A `/` command the slash menu can run. Skills arrive with a `skillPath` and attach instead. */
export interface SlashCommand {
  id: string
  /** Without the slash, e.g. `compact`. */
  name: string
  description: string
  icon: SlashIcon
  run: () => void | Promise<unknown>
  /** Set for skills: the file to attach rather than a callback to run. */
  skillPath?: string
}

interface Props {
  /** Dressed as an envelope with the mode's stamp on it, for the start of a chat. */
  envelope?: boolean
  initialText: string
  busy: boolean
  /** Why sending isn’t possible right now, if it isn’t. */
  blocked?: string
  mode: ChatMode
  modelPicker: ReactNode
  /** The folder this chat may work in, when there is one to show. */
  workspacePicker?: ReactNode
  onMode: (mode: ChatMode) => void
  onDraft: (text: string) => void
  onSend: (text: string, attachments: Attachment[], plan: boolean) => Promise<boolean>
  onStop: () => void
  /** Plan mode: read-only. The model explores and proposes, never writes or runs. */
  plan: boolean
  onPlanToggle: () => void
  /** Daemon agent: keeps working toward a goal in the background, round by round. */
  daemonOn?: boolean
  onDaemonToggle?: () => void
  /** @-mentions into the chat's folder. Absent on phones and folderless chats. */
  mentionApi?: { list: () => Promise<string[]>; read: (path: string) => Promise<string> }
  /** Built-in `/` commands (plan, compact, new…). */
  commands?: SlashCommand[]
  /** The folder's skills, offered as `/skill-name` commands. Desktop folder chats only. */
  loadSkills?: () => Promise<SkillInfo[]>
  /** Hands-free voice conversation loop, owned by the chat screen. */
  voiceOn?: boolean
  onVoiceToggle?: () => void
  /** Screen-watch: a fresh screenshot rides along with each message. Desktop only. */
  watchOn?: boolean
  watchImage?: string | null
  onWatchToggle?: (on: boolean) => void
  /** Extra pill buttons (templates, split view, fix loop) rendered after the built-in pills. */
  toolbarExtra?: ReactNode
}

export function Composer({
  envelope,
  initialText,
  busy,
  blocked,
  mode,
  modelPicker,
  workspacePicker,
  onMode,
  onDraft,
  onSend,
  onStop,
  plan,
  onPlanToggle,
  daemonOn,
  onDaemonToggle,
  mentionApi,
  commands,
  loadSkills,
  voiceOn,
  onVoiceToggle,
  watchOn,
  watchImage,
  onWatchToggle,
  toolbarExtra,
}: Props) {
  const [text, setText] = useState(initialText)
  const [sending, setSending] = useState(false)
  /** Messages typed while a reply is running; sent one by one as each finishes. */
  const [queued, setQueued] = useState<{ text: string; attachments: Attachment[] }[]>([])
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [attachError, setAttachError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null)
  const [mentionFiles, setMentionFiles] = useState<string[]>([])
  const [mentionIndex, setMentionIndex] = useState(0)
  const mentionCache = useRef<string[] | null>(null)
  const [slash, setSlash] = useState<{ query: string } | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const [skillList, setSkillList] = useState<SkillInfo[]>([])
  const skillCache = useRef<SkillInfo[] | null>(null)
  const [listening, setListening] = useState(false)
  const recognition = useRef<SpeechRecognitionLike | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const area = input.current!
    area.style.height = 'auto'
    area.style.height = `${area.scrollHeight}px`
  }, [text])

  const change = (value: string) => {
    setText(value)
    onDraft(value)
  }

  // Talk instead of type where the browser can hear you (Sesori-style dictation).
  // The words land in the draft, so they can be fixed up before sending.
  useEffect(() => () => recognition.current?.abort(), [])
  const dictate = () => {
    if (recognition.current) {
      recognition.current.stop()
      return
    }
    const Ctor = SpeechCtor
    if (!Ctor) return
    const rec = new Ctor()
    const startText = text
    rec.continuous = true
    rec.interimResults = true
    rec.lang = navigator.language || 'en-US'
    rec.onresult = (event) => {
      let spoken = ''
      for (let i = 0; i < event.results.length; i++) spoken += event.results[i][0]?.transcript ?? ''
      spoken = spoken.trim()
      if (spoken) change(startText ? `${startText} ${spoken}` : spoken)
    }
    const stop = () => {
      recognition.current = null
      setListening(false)
    }
    rec.onerror = stop
    rec.onend = stop
    recognition.current = rec
    setListening(true)
    try {
      rec.start()
    } catch {
      stop()
    }
  }

  const addFiles = async (list: FileList | File[]) => {
    const files = Array.from(list)
    if (!files.length) return
    const next = [...attachments]
    let error: string | null = null
    for (const file of files) {
      if (next.length >= 10) {
        error = 'Up to 10 files can ride along on one message.'
        break
      }
      try {
        if (file.type.startsWith('image/')) {
          if (file.size > 2_000_000) {
            error = `“${file.name}” is over 2 MB, too large to attach.`
            continue
          }
          next.push({ name: file.name, kind: 'image', size: file.size, dataUrl: await readDataUrl(file) })
        } else if (file.type.startsWith('text/') || TEXT_FILE.test(file.name)) {
          next.push({ name: file.name, kind: 'text', size: file.size, content: (await readText(file)).slice(0, 30_000) })
        } else {
          error = `“${file.name}” can’t be attached — images and text files only.`
        }
      } catch {
        error = `Couldn’t read “${file.name}”.`
      }
    }
    setAttachments(next)
    setAttachError(error)
  }

  // @-mentions: typing `@path` offers the folder's files; picking one attaches its contents.
  const detectMention = (value: string, caret: number) => {
    if (!mentionApi) return
    const upto = value.slice(0, caret)
    const at = upto.lastIndexOf('@')
    if (at < 0 || (at > 0 && !/\s/.test(upto[at - 1])) || !/^[\w./-]*$/.test(upto.slice(at + 1))) {
      if (mention) setMention(null)
      return
    }
    if (!mentionCache.current) {
      void mentionApi
        .list()
        .then((files) => {
          mentionCache.current = files
          setMentionFiles(files)
        })
        .catch(() => setMentionFiles([]))
    }
    setMention({ start: at, query: upto.slice(at + 1) })
    setMentionIndex(0)
  }

  const mentionOptions = useMemo(() => {
    if (!mention) return []
    const query = mention.query.toLowerCase()
    return mentionFiles.filter((file) => !query || file.toLowerCase().includes(query)).slice(0, 8)
  }, [mention, mentionFiles])

  const selectMention = async (path: string) => {
    if (!mentionApi || !mention) return
    let content: string
    try {
      content = await mentionApi.read(path)
    } catch {
      setAttachError(`Couldn’t read “${path}” from the folder.`)
      return
    }
    const insertion = `@${path} `
    const caret = input.current?.selectionStart ?? text.length
    const next = text.slice(0, mention.start) + insertion + text.slice(caret)
    change(next)
    setAttachments((prev) => [...prev, { name: path, kind: 'text' as const, size: content.length, content }].slice(0, 10))
    setMention(null)
    const pos = mention.start + insertion.length
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(pos, pos)
    })
  }

  // Slash commands: a `/word` at the very start of the message opens the menu.
  // Built-ins run an action; skills attach their file, like an @-mention.
  const detectSlash = (value: string, caret: number) => {
    if (!commands?.length && !loadSkills) return
    const match = value.slice(0, caret).match(/^\/([\w-]*)$/)
    if (!match) {
      if (slash) setSlash(null)
      return
    }
    if (!skillCache.current && loadSkills) {
      void loadSkills()
        .then((skills) => {
          skillCache.current = skills
          setSkillList(skills)
        })
        .catch(() => setSkillList([]))
    }
    setSlash({ query: match[1] })
    setSlashIndex(0)
    setMention(null)
  }

  const slashOptions = useMemo(() => {
    if (!slash) return []
    const query = slash.query.toLowerCase()
    const matches = (name: string, description: string) =>
      !query || name.toLowerCase().includes(query) || description.toLowerCase().includes(query)
    const builtins = (commands ?? []).filter((command) => matches(command.name, command.description))
    const skills: SlashCommand[] = skillList
      .filter((skill) => matches(skillSlug(skill.name), skill.description))
      .map((skill) => ({
        id: `skill:${skill.path}`,
        name: skillSlug(skill.name),
        description: skill.description,
        icon: 'skill' as const,
        skillPath: skill.path,
        run: () => {},
      }))
    return [...builtins, ...skills].slice(0, 12)
  }, [slash, commands, skillList])

  const runSlashCommand = async (command: SlashCommand) => {
    const caret = input.current?.selectionStart ?? text.length
    setSlash(null)
    if (command.skillPath && mentionApi) {
      let content: string
      try {
        content = await mentionApi.read(command.skillPath)
      } catch {
        setAttachError(`Couldn’t read the skill “${command.name}” from the folder.`)
        return
      }
      const insertion = `/${command.name} `
      change(insertion + text.slice(caret))
      setAttachments((prev) =>
        [...prev, { name: command.skillPath!, kind: 'text' as const, size: content.length, content }].slice(0, 10),
      )
      requestAnimationFrame(() => {
        input.current?.focus()
        input.current?.setSelectionRange(insertion.length, insertion.length)
      })
      return
    }
    // The `/word` token goes; whatever followed the caret stays.
    change(text.slice(caret))
    await command.run()
    input.current?.focus()
  }

  const ready = (Boolean(text.trim()) || attachments.length > 0 || Boolean(watchImage)) && !blocked && !sending
  /** What actually goes out: the watched screen (when on) ahead of any picked files. */
  const outgoing: Attachment[] = watchImage
    ? [{ kind: 'image', name: 'Live screen', size: 0, dataUrl: watchImage }, ...attachments]
    : attachments
  const send = async () => {
    // A message that is exactly a built-in command runs it instead of sending —
    // `/compact` then Enter works even with the menu closed.
    const exact = commands?.find(
      (command) => !command.skillPath && `/${command.name}` === text.trim().toLowerCase(),
    )
    if (exact && attachments.length === 0) {
      setSlash(null)
      change('')
      await exact.run()
      return
    }
    if (!ready) return
    // While Hermes is replying, the message waits its turn instead of being refused.
    if (busy) {
      setQueued((queue) => [...queue, { text: text.trim(), attachments: outgoing }])
      change('')
      setAttachments([])
      setMention(null)
      setSlash(null)
      return
    }
    setSending(true)
    const sent = await onSend(text.trim(), outgoing, plan)
    setSending(false)
    // A failed send leaves the draft and its files where they were.
    if (sent && watchImage) onWatchToggle?.(false)
    if (sent) {
      change('')
      setAttachments([])
      setMention(null)
      setSlash(null)
    }
  }

  useEffect(() => {
    if (busy || sending || queued.length === 0) return
    const [head, ...rest] = queued
    setQueued(rest)
    void (async () => {
      setSending(true)
      const sent = await onSend(head.text, head.attachments, plan)
      setSending(false)
      // A failed send goes back to the front of the queue rather than vanishing.
      if (!sent) setQueued((queue) => [head, ...queue])
    })()
  }, [busy, sending, queued, onSend, plan])

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
      onDragOver={(event) => {
        event.preventDefault()
        if (!dragOver) setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        setDragOver(false)
        void addFiles(event.dataTransfer.files)
      }}
      className={cn(
        'relative overflow-hidden rounded-2xl',
        envelope
          ? 'envelope shadow-xl shadow-black/15'
          : 'border border-line bg-raised shadow-sm transition-colors focus-within:border-blue',
        dragOver && 'outline-2 outline-dashed outline-blue',
      )}
    >
      {envelope && <Stamp key={mode} mode={mode} className="absolute top-3 right-3 h-20 rotate-3 animate-stick stamp-shadow sm:h-24" />}
      {busy && <Stripe className="absolute inset-x-0 top-0" />}
      <textarea
        ref={input}
        autoFocus={!touch}
        rows={envelope ? 4 : 1}
        aria-label="Message"
        placeholder={envelope ? modeInfo(mode).placeholder : 'Write a message'}
        value={text}
        onChange={(event) => {
          change(event.target.value)
          detectSlash(event.target.value, event.target.selectionStart ?? event.target.value.length)
          detectMention(event.target.value, event.target.selectionStart ?? event.target.value.length)
        }}
        onSelect={(event) => {
          detectSlash(text, event.currentTarget.selectionStart ?? text.length)
          detectMention(text, event.currentTarget.selectionStart ?? text.length)
        }}
        onPaste={(event) => {
          if (event.clipboardData.files.length) {
            event.preventDefault()
            void addFiles(event.clipboardData.files)
          }
        }}
        onKeyDown={(event) => {
          if (slash && slashOptions.length > 0) {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setSlashIndex((index) => Math.min(index + 1, slashOptions.length - 1))
              return
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              setSlashIndex((index) => Math.max(index - 1, 0))
              return
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault()
              void runSlashCommand(slashOptions[slashIndex] ?? slashOptions[0])
              return
            }
          }
          if (slash && event.key === 'Escape') {
            setSlash(null)
            return
          }
          if (mention && mentionOptions.length > 0) {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setMentionIndex((index) => Math.min(index + 1, mentionOptions.length - 1))
              return
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              setMentionIndex((index) => Math.max(index - 1, 0))
              return
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault()
              void selectMention(mentionOptions[mentionIndex] ?? mentionOptions[0])
              return
            }
          }
          if (mention && event.key === 'Escape') {
            setMention(null)
            return
          }
          // While composing (Hindi, Japanese…), Enter confirms the word. On touch keyboards it adds a line.
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || touch) return
          event.preventDefault()
          void send()
        }}
        className={cn(
          'block max-h-[40dvh] w-full resize-none bg-transparent px-4 pt-3.5 pb-1.5 leading-6 outline-none placeholder:text-muted',
          envelope && 'pr-24 text-lg/7 sm:pr-28',
        )}
      />
      {slash && (
        <div className="mx-3 mb-1 max-h-56 overflow-y-auto rounded-xl border border-line bg-raised p-1 shadow-lg" role="listbox" aria-label="Commands">
          {slashOptions.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted">No commands match “/{slash.query}”.</p>
          ) : (
            slashOptions.map((command, index) => {
              const Icon = COMMAND_ICONS[command.icon]
              return (
                <button
                  key={command.id}
                  type="button"
                  role="option"
                  aria-selected={index === slashIndex}
                  onMouseDown={(event) => {
                    event.preventDefault()
                    void runSlashCommand(command)
                  }}
                  onMouseEnter={() => setSlashIndex(index)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm',
                    index === slashIndex && 'bg-hover',
                  )}
                >
                  <Icon className="size-4 shrink-0 text-muted" />
                  <span className="shrink-0 font-medium">/{command.name}</span>
                  <span className="truncate text-muted">{command.description}</span>
                  {command.skillPath && <span className="ml-auto shrink-0 text-xs text-muted">skill</span>}
                </button>
              )
            })
          )}
          <p className="px-2 pt-1.5 pb-1 text-xs text-muted">Enter runs it · Esc closes · skills come from this folder</p>
        </div>
      )}
      {mention && (
        <div className="mx-3 mb-1 max-h-48 overflow-y-auto rounded-xl border border-line bg-raised p-1 shadow-lg" role="listbox" aria-label="Files in this chat’s folder">
          {mentionOptions.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted">{mentionFiles.length ? 'No files match.' : 'Looking in the folder…'}</p>
          ) : (
            mentionOptions.map((path, index) => (
              <button
                key={path}
                type="button"
                role="option"
                aria-selected={index === mentionIndex}
                onMouseDown={(event) => {
                  event.preventDefault()
                  void selectMention(path)
                }}
                onMouseEnter={() => setMentionIndex(index)}
                className={cn('flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm', index === mentionIndex && 'bg-hover')}
              >
                <FileText className="size-4 shrink-0 text-muted" />
                <span className="truncate">{path}</span>
              </button>
            ))
          )}
        </div>
      )}
      {watchOn && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2">
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-blue/40 bg-blue/10 py-0.5 pr-1 pl-1.5 text-xs">
            {watchImage ? (
              <img src={watchImage} alt="" className="size-6 rounded object-cover" />
            ) : (
              <Eye className="size-3.5 animate-pulse text-blue" />
            )}
            <span className="truncate">
              {watchImage ? 'Live screen rides along with your next message' : 'Watching your screen — grabbing the first snapshot…'}
            </span>
            <button
              type="button"
              aria-label="Stop watching the screen"
              onClick={() => onWatchToggle?.(false)}
              className="grid size-5 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-hover hover:text-ink"
            >
              <X className="size-3" />
            </button>
          </span>
        </div>
      )}
      {queued.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2" aria-label="Queued messages">
          <span className="text-xs text-muted">Queued — sends when Hermes finishes:</span>
          {queued.map((item, index) => (
            <span key={index} className="inline-flex max-w-56 items-center gap-1.5 rounded-lg border border-dashed border-line bg-ground py-0.5 pr-1 pl-1.5 text-xs">
              <span className="truncate">{item.text || `${item.attachments.length} file${item.attachments.length === 1 ? '' : 's'}`}</span>
              <button
                type="button"
                aria-label="Remove queued message"
                onClick={() => setQueued(queued.filter((_, at) => at !== index))}
                className="grid size-5 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-hover hover:text-ink"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-3 pt-1.5">
          {attachments.map((att, index) => (
            <span key={index} className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-ground py-0.5 pr-1 pl-1.5 text-xs">
              {att.kind === 'image' && att.dataUrl ? (
                <img src={att.dataUrl} alt="" className="size-6 rounded object-cover" />
              ) : (
                <FileText className="size-3.5 text-muted" />
              )}
              <span className="max-w-40 truncate">{att.name}</span>
              <button
                type="button"
                aria-label={`Remove ${att.name}`}
                onClick={() => setAttachments(attachments.filter((_, at) => at !== index))}
                className="grid size-5 place-items-center rounded-full text-muted transition-colors hover:bg-hover hover:text-ink"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {attachError && <p className="px-4 pt-1 text-xs text-red">{attachError}</p>}
      <div className="flex items-center gap-1 p-2">
        {modelPicker}
        {/* A new chat has the stamps right below for this. */}
        {!envelope && <ModePicker mode={mode} onMode={onMode} />}
        {workspacePicker}
        <button
          type="button"
          onClick={onPlanToggle}
          aria-pressed={plan}
          title={
            plan
              ? 'Plan mode is on: Hermes explores and proposes, but won’t change files or run commands. Tap to turn it off.'
              : 'Plan mode: Hermes explores the folder and proposes a plan, without changing anything. Tap to turn it on.'
          }
          className={cn(
            'flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium transition-colors pointer-coarse:py-2',
            plan ? 'border-blue/50 bg-blue/10 text-blue' : 'border-line text-muted hover:text-ink',
          )}
        >
          <ListChecks className="size-4" />
          <span className="max-sm:hidden">Plan</span>
        </button>
        {onDaemonToggle && (
          <button
            type="button"
            onClick={onDaemonToggle}
            aria-pressed={Boolean(daemonOn)}
            title={
              daemonOn
                ? 'Daemon agent is running: Hermes keeps working toward the goal in the background. Tap to stop it.'
                : 'Daemon agent: give Hermes a goal and it keeps working on it in the background, round by round, until it is done or you stop it.'
            }
            className={cn(
              'flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium transition-colors pointer-coarse:py-2',
              daemonOn ? 'border-amber-500/50 bg-amber-500/10 text-amber-500' : 'border-line text-muted hover:text-ink',
            )}
          >
            <Orbit className="size-4" />
            <span className="max-sm:hidden">Daemon</span>
          </button>
        )}
        {onVoiceToggle && (
          <button
            type="button"
            onClick={onVoiceToggle}
            aria-pressed={Boolean(voiceOn)}
            title={voiceOn ? 'Voice conversation on — tap to stop. Hermes listens, answers out loud, and listens again.' : 'Talk hands-free: Hermes listens, answers out loud, and keeps listening.'}
            className={cn(
              'flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium transition-colors pointer-coarse:py-2',
              voiceOn ? 'border-blue/50 bg-blue/10 text-blue' : 'border-line text-muted hover:text-ink',
            )}
          >
            <AudioLines className="size-4" />
            <span className="max-sm:hidden">Voice</span>
          </button>
        )}
        {onWatchToggle && (
          <button
            type="button"
            onClick={() => onWatchToggle(!watchOn)}
            aria-pressed={Boolean(watchOn)}
            title={watchOn ? 'Screen watch is on — a fresh screenshot rides along with each message. Tap to stop.' : 'Watch the screen: a fresh screenshot attaches to each message you send.'}
            className={cn(
              'flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium transition-colors pointer-coarse:py-2',
              watchOn ? 'border-blue/50 bg-blue/10 text-blue' : 'border-line text-muted hover:text-ink',
            )}
          >
            <Eye className="size-4" />
            <span className="max-sm:hidden">Watch</span>
          </button>
        )}
        {toolbarExtra}
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            disabled={busy}
            aria-label="Attach files"
            title="Attach files or images — or drop them here"
            className="grid size-9 place-items-center rounded-full border border-line text-muted transition-colors hover:text-ink pointer-coarse:size-10 disabled:opacity-50"
          >
            <Paperclip className="size-4.5" />
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            className="hidden"
            aria-hidden="true"
            tabIndex={-1}
            onChange={(event) => {
              void addFiles(event.target.files ?? [])
              event.target.value = ''
            }}
          />
          {SpeechCtor && (
            <button
              type="button"
              onClick={dictate}
              disabled={busy}
              aria-label={listening ? 'Stop dictation' : 'Dictate a message'}
              title={listening ? 'Stop dictation' : 'Dictate'}
              className={cn(
                'grid size-9 place-items-center rounded-full border pointer-coarse:size-10',
                listening
                  ? 'animate-pulse border-red/50 text-red'
                  : 'border-line text-muted transition-colors hover:text-ink',
              )}
            >
              <Mic className="size-4.5" />
            </button>
          )}
          {busy && (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop"
              title="Stop"
              className="grid size-9 place-items-center rounded-full border border-red/50 text-red transition-colors hover:bg-red/10 pointer-coarse:size-10"
            >
              <Square className="size-3.5 fill-current" />
            </button>
          )}
          {(!busy || ready) && (
            <button
              type="submit"
              disabled={!ready}
              aria-label={busy ? 'Queue message' : 'Send'}
              title={busy ? 'Queue it — sends when this reply finishes' : (blocked ?? 'Send')}
              className="grid size-9 place-items-center rounded-full bg-blue text-on-blue transition hover:brightness-110 active:scale-92 pointer-coarse:size-10 disabled:bg-hover disabled:text-muted"
            >
              <ArrowUp className="size-4.5" />
            </button>
          )}
        </div>
      </div>
    </form>
  )
}

function ModePicker({ mode, onMode }: { mode: ChatMode; onMode: (mode: ChatMode) => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger aria-label={`Mode: ${modeInfo(mode).name}`} className={cn(pickerClass, 'shrink-0')}>
        <MiniStamp mode={mode} />
        <span className="max-sm:hidden">{modeInfo(mode).name}</span>
        <ChevronDown className="size-3.5 shrink-0" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side="top" align="start" sideOffset={8} collisionPadding={12} className={cn(popupClass, 'w-80 max-w-[calc(100vw-1.5rem)] p-1.5')}>
          {MODES.map(({ id, name, summary }) => (
            <MenuItem key={id} onSelect={() => onMode(id)} className="items-start gap-3">
              <Stamp mode={id} className="h-11! w-auto!" />
              <span className="flex-1">
                <span className="block font-medium">{name}</span>
                <span className="block text-muted">{summary}</span>
              </span>
              {id === mode && <Check className="mt-0.5 text-blue!" />}
            </MenuItem>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

interface SpeechRecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onerror: (() => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike

const SpeechCtor: SpeechRecognitionCtor | undefined =
  typeof window === 'undefined'
    ? undefined
    : ((window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor })
        .SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: SpeechRecognitionCtor }).webkitSpeechRecognition)

const TEXT_FILE = /\.(txt|md|json|ts|tsx|js|jsx|mjs|cjs|css|scss|html|xml|csv|ya?ml|toml|py|rb|go|rs|java|c|h|cpp|hpp|sh|ps1|bat|log|ini|cfg|sql|vue|svelte)$/i

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsText(file)
  })
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(file)
  })
}

/** "Cut a Release!" → "cut-a-release", the way it would be typed after the slash. */
function skillSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}
