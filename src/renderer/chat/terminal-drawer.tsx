import { useCallback, useEffect, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import type { DesktopApi, TerminalSessionInfo } from '../../shared/types'
import { cn } from '../lib/utils'

/**
 * A bottom drawer onto the same live shells the agent drives with
 * terminal_* tools: watch their output as it arrives, type into them
 * yourself, or open fresh shells of your own.
 */
export function TerminalDrawer({
  desktop,
  cwd,
  onClose,
}: {
  desktop: DesktopApi
  cwd: string | null
  onClose: () => void
}) {
  const [sessions, setSessions] = useState<TerminalSessionInfo[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [output, setOutput] = useState('')
  const [line, setLine] = useState('')
  const [error, setError] = useState<string>()
  const scrollRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e))

  const refresh = useCallback(async () => {
    try {
      const list = await desktop.terminalList()
      setSessions(list)
      setActive((current) => current ?? list[list.length - 1]?.name ?? null)
    } catch (e) {
      fail(e)
    }
  }, [desktop])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), 2500)
    return () => clearInterval(timer)
  }, [refresh])

  useEffect(() => {
    if (!active) {
      setOutput('')
      return
    }
    let live = true
    const poll = async () => {
      try {
        const read = await desktop.terminalRead(active)
        if (live) setOutput(read.output)
      } catch {
        // The session may have just ended; the list poll above will catch up.
      }
    }
    void poll()
    const timer = setInterval(() => void poll(), 600)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [active, desktop])

  useEffect(() => {
    const el = scrollRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [output])

  const start = async () => {
    try {
      const info = await desktop.terminalStart(cwd)
      setError(undefined)
      setActive(info.name)
      await refresh()
    } catch (e) {
      fail(e)
    }
  }

  const send = () => {
    if (!active) return
    const text = line
    setLine('')
    void desktop.terminalWrite(active, text).catch(fail)
  }

  const kill = async () => {
    if (!active) return
    try {
      await desktop.terminalKill(active)
      await refresh()
    } catch (e) {
      fail(e)
    }
  }

  const activeInfo = sessions.find((s) => s.name === active)

  return (
    <div className="mx-auto w-full max-w-3xl px-3 sm:px-6">
      <div className="mb-2 overflow-hidden rounded-xl border border-line bg-ground">
        <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
          <span className="px-1 text-xs font-medium text-muted">Terminal</span>
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {sessions.map((session) => (
              <button
                key={session.name}
                type="button"
                onClick={() => {
                  setActive(session.name)
                  stick.current = true
                }}
                className={cn(
                  'flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs',
                  session.name === active ? 'bg-hover text-ink' : 'text-muted hover:bg-hover hover:text-ink',
                )}
              >
                <span className={cn('size-1.5 rounded-full', session.running ? 'bg-green' : 'bg-muted')} />
                {session.name}
              </button>
            ))}
            {sessions.length === 0 && <span className="px-1 text-xs text-muted">No sessions yet</span>}
          </div>
          <button
            type="button"
            onClick={() => void start()}
            title="Open a new shell"
            className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-ink"
          >
            <Plus className="size-4" />
          </button>
          {activeInfo?.running && (
            <button
              type="button"
              onClick={() => void kill()}
              title={`End ${active}`}
              className="rounded-md px-2 py-1 text-xs text-muted hover:bg-hover hover:text-red"
            >
              End
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close terminal drawer"
            className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-ink"
          >
            <X className="size-4" />
          </button>
        </div>
        <div
          ref={scrollRef}
          onScroll={(event) => {
            const el = event.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
          }}
          className="h-44 overflow-y-auto px-3 py-2"
        >
          {active ? (
            <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap break-all">{output || '…'}</pre>
          ) : (
            <p className="text-sm text-muted">
              No shell is open. The agent’s terminal sessions show up here too — hit + to open one of your own.
            </p>
          )}
        </div>
        {error && <p className="border-t border-line px-3 py-1.5 text-xs text-red">{error}</p>}
        <form
          className="flex items-center gap-2 border-t border-line px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault()
            send()
          }}
        >
          <span className="font-mono text-xs text-muted">&gt;</span>
          <input
            value={line}
            onChange={(event) => setLine(event.target.value)}
            disabled={!activeInfo?.running}
            placeholder={activeInfo?.running ? `Type into ${active} and press Enter` : 'Open a shell first'}
            aria-label="Terminal input"
            className="min-w-0 flex-1 bg-transparent font-mono text-xs outline-none placeholder:text-muted"
          />
          <button
            type="submit"
            disabled={!activeInfo?.running}
            className="shrink-0 rounded-md bg-hover px-2 py-1 text-xs disabled:opacity-40"
          >
            Run
          </button>
        </form>
      </div>
    </div>
  )
}
