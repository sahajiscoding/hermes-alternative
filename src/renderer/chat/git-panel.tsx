import { useCallback, useEffect, useState } from 'react'
import { ArrowUp, Minus, Plus, RefreshCw, X } from 'lucide-react'
import type { DesktopApi, GitLogEntry, GitStatus } from '../../shared/types'
import { cn } from '../lib/utils'
import { Button, Problem } from '../ui'

function DiffLines({ diff }: { diff: string }) {
  return (
    <pre className="max-h-64 overflow-auto rounded-lg border border-line bg-ground px-3 py-2 font-mono text-[0.72rem] leading-relaxed">
      {diff.split('\n').map((line, index) => (
        <div
          key={index}
          className={cn(
            line.startsWith('+') && !line.startsWith('+++') && 'text-green',
            line.startsWith('-') && !line.startsWith('---') && 'text-red',
            line.startsWith('@@') && 'text-blue',
          )}
        >
          {line || ' '}
        </div>
      ))}
    </pre>
  )
}

/** The workspace repo at a glance: changes to stage, a commit box, push, and recent history. */
export function GitPanel({
  desktop,
  folder,
  onClose,
}: {
  desktop: DesktopApi
  folder: string | null
  onClose: () => void
}) {
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [log, setLog] = useState<GitLogEntry[]>([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<string>()
  const [openPath, setOpenPath] = useState<string>()
  const [diffs, setDiffs] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    if (!folder) return
    try {
      const [nextStatus, nextLog] = await Promise.all([desktop.gitStatus(folder), desktop.gitLog(folder)])
      setStatus(nextStatus)
      setLog(nextLog)
      setError(undefined)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [desktop, folder])

  useEffect(() => {
    void load()
  }, [load])

  const act = async (label: string, action: () => Promise<unknown>, after?: () => void) => {
    setBusy(label)
    setError(undefined)
    try {
      await action()
      after?.()
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(undefined)
    }
  }

  const toggleDiff = async (path: string, staged: boolean) => {
    if (!folder) return
    if (openPath === path) {
      setOpenPath(undefined)
      return
    }
    setOpenPath(path)
    if (diffs[path] !== undefined) return
    try {
      const diff = await desktop.gitDiff(folder, path, staged)
      setDiffs((current) => ({ ...current, [path]: diff }))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const stagedFiles = status?.files.filter((f) => f.staged) ?? []
  const folderName = folder ? folder.split(/[\\/]/).filter(Boolean).pop() ?? folder : null

  return (
    <aside className="fixed top-11 right-0 bottom-0 z-30 flex w-[min(420px,92vw)] flex-col border-l border-line bg-raised shadow-2xl">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <p className="text-sm font-medium">Git</p>
        {folderName && <span className="min-w-0 truncate font-mono text-xs text-muted">{folderName}</span>}
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => void load()}
          aria-label="Refresh git status"
          className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-ink"
        >
          <RefreshCw className="size-4" />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close git panel"
          className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-ink"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {error && <Problem className="mb-3">{error}</Problem>}
        {!folder ? (
          <p className="text-sm leading-relaxed text-muted">
            This chat has no folder. Pick one with the folder button in the composer, then the repo’s changes,
            commits, and history show up here.
          </p>
        ) : !status ? (
          <p className="text-sm text-muted">Looking at {folderName}…</p>
        ) : !status.isRepo ? (
          <p className="text-sm leading-relaxed text-muted">
            <span className="font-mono">{folderName}</span> is not a git repository (or git isn’t installed), so
            there’s nothing to stage, commit, or push here.
          </p>
        ) : (
          <>
            <p className="text-xs text-muted">
              {status.branch ? (
                <>
                  On <span className="font-mono text-ink">{status.branch}</span>
                </>
              ) : (
                'Detached HEAD'
              )}
              {status.ahead > 0 && ` · ${status.ahead} ahead`}
              {status.behind > 0 && ` · ${status.behind} behind`}
            </p>

            <div className="mt-3 flex items-center gap-2">
              <input
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="Commit message"
                aria-label="Commit message"
                className="min-w-0 flex-1 rounded-lg border border-line bg-ground px-2.5 py-1.5 text-sm outline-none focus:border-blue"
              />
              <Button
                className="h-8 shrink-0"
                disabled={busy !== undefined || stagedFiles.length === 0 || !message.trim()}
                onClick={() =>
                  folder &&
                  void act(
                    'commit',
                    () => desktop.gitCommit(folder, message),
                    () => setMessage(''),
                  )
                }
              >
                Commit{stagedFiles.length ? ` (${stagedFiles.length})` : ''}
              </Button>
              <Button
                className="h-8 shrink-0"
                disabled={busy !== undefined}
                onClick={() => folder && void act('push', () => desktop.gitPush(folder))}
              >
                <ArrowUp className="size-3.5" /> Push
              </Button>
            </div>
            {busy && <p className="mt-2 text-xs text-muted">{busy === 'push' ? 'Pushing…' : 'Working…'}</p>}

            <div className="mt-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium tracking-wide text-muted uppercase">Changes</p>
                {status.files.length > 0 && (
                  <button
                    type="button"
                    disabled={busy !== undefined || !folder}
                    onClick={() =>
                      folder &&
                      void act('stage-all', () =>
                        desktop.gitStage(
                          folder,
                          status.files.map((f) => f.path),
                          true,
                        ),
                      )
                    }
                    className="text-xs text-blue hover:brightness-110 disabled:opacity-40"
                  >
                    Stage all
                  </button>
                )}
              </div>
              {status.files.length === 0 ? (
                <p className="mt-2 text-sm text-muted">Nothing uncommitted. Clean tree.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {status.files.map((file) => (
                    <li key={file.path} className="rounded-lg border border-line px-2.5 py-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy !== undefined || !folder}
                          title={file.staged ? 'Unstage this file' : 'Stage this file'}
                          aria-label={`${file.staged ? 'Unstage' : 'Stage'} ${file.path}`}
                          onClick={() =>
                            folder && void act('stage', () => desktop.gitStage(folder, [file.path], !file.staged))
                          }
                          className="shrink-0 rounded-md bg-hover p-1 text-muted hover:text-ink disabled:opacity-40"
                        >
                          {file.staged ? <Minus className="size-3.5" /> : <Plus className="size-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleDiff(file.path, file.staged)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <span className="block truncate font-mono text-xs" title={file.path}>
                            {file.path}
                          </span>
                        </button>
                        <span className="flex shrink-0 gap-1 text-[0.65rem]">
                          {file.staged && <span className="rounded bg-blue/15 px-1.5 py-0.5 text-blue">staged</span>}
                          {file.unstaged && (
                            <span className="rounded bg-amber/15 px-1.5 py-0.5 text-amber">changed</span>
                          )}
                        </span>
                      </div>
                      {openPath === file.path && diffs[file.path] !== undefined && (
                        <div className="mt-2">
                          <DiffLines diff={diffs[file.path]} />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {log.length > 0 && (
              <div className="mt-5">
                <p className="text-xs font-medium tracking-wide text-muted uppercase">Recent commits</p>
                <ul className="mt-2 space-y-1.5">
                  {log.map((entry) => (
                    <li key={entry.hash} className="flex items-baseline gap-2 text-sm">
                      <span className="shrink-0 font-mono text-xs text-muted">{entry.hash}</span>
                      <span className="min-w-0 truncate" title={entry.subject}>
                        {entry.subject}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  )
}
