import { useState } from 'react'
import { FolderOpen, Trash2, X } from 'lucide-react'
import type { DesktopApi, ProviderState, ScheduledTask, Settings } from '../../shared/types'
import { modelName } from '../lib/models'
import { Button, IconButton, Problem, fieldClass } from '../ui'
import { Row, useCall } from './settings-dialog'

const INTERVALS: [number, string][] = [
  [15, 'Every 15 minutes'],
  [60, 'Every hour'],
  [360, 'Every 6 hours'],
  [1440, 'Every day'],
  [10080, 'Every week'],
]

const intervalLabel = (minutes: number) => INTERVALS.find(([value]) => value === minutes)?.[1] ?? `Every ${minutes} minutes`
const baseName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder

export function TasksPanel({
  desktop,
  settings,
  providers,
}: {
  desktop: DesktopApi
  settings: Settings
  providers: ProviderState[]
}) {
  const { busy, error, call } = useCall()
  const [prompt, setPrompt] = useState('')
  const [minutes, setMinutes] = useState(1440)
  const [folder, setFolder] = useState<string | null>(settings.workspace)
  const tasks = settings.tasks ?? []

  const save = (next: ScheduledTask[]) => void call(() => desktop.updateSettings({ tasks: next }))

  const create = () => {
    if (!settings.model || !prompt.trim()) return
    const now = Date.now()
    const task: ScheduledTask = {
      id: crypto.randomUUID(),
      prompt: prompt.trim(),
      everyMinutes: minutes,
      folder,
      model: settings.model,
      mode: settings.mode,
      enabled: true,
      createdAt: now,
      nextRunAt: now + minutes * 60_000,
    }
    setPrompt('')
    save([...tasks, task])
  }

  return (
    <>
      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="tasks">
          Scheduled tasks
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Prompts that run themselves on a timer, while Hermes is open. Each run starts a new chat — in the task’s
          folder if it has one — and pings you when it lands, like any finished reply.
        </p>
      </div>

      {tasks.length === 0 ? (
        <p className="border-b border-line py-4 text-sm text-muted">No tasks yet. The form below adds one.</p>
      ) : (
        tasks.map((task) => (
          <Row
            key={task.id}
            title={task.prompt}
            detail={
              <>
                {intervalLabel(task.everyMinutes)}
                {task.folder ? ` · ${baseName(task.folder)}` : ' · no folder'}
                {` · ${task.lastRunAt ? `last ran ${new Date(task.lastRunAt).toLocaleString()}` : 'not run yet'}`}
              </>
            }
          >
            <label className="flex shrink-0 cursor-pointer items-center gap-2 text-sm text-muted">
              <input
                type="checkbox"
                aria-label={task.enabled ? 'Pause this task' : 'Resume this task'}
                checked={task.enabled}
                disabled={busy}
                onChange={(event) =>
                  save(tasks.map((entry) => (entry.id === task.id ? { ...entry, enabled: event.target.checked } : entry)))
                }
                className="size-4 accent-blue"
              />
              {task.enabled ? 'On' : 'Paused'}
            </label>
            <IconButton
              label="Delete this task"
              onClick={() => save(tasks.filter((entry) => entry.id !== task.id))}
            >
              <Trash2 />
            </IconButton>
          </Row>
        ))
      )}

      <div className="pt-4">
        <p className="font-medium">New task</p>
        <textarea
          aria-label="Task prompt"
          rows={3}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="For example: Run the tests in this folder and tell me what failed."
          className={`${fieldClass} mt-2 block w-full resize-y`}
        />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            aria-label="How often"
            value={minutes}
            onChange={(event) => setMinutes(Number(event.target.value))}
            className={fieldClass}
          >
            {INTERVALS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          {folder ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1.5 text-sm">
              <FolderOpen className="size-4 text-muted" />
              {baseName(folder)}
              <button
                type="button"
                aria-label="No folder for this task"
                onClick={() => setFolder(null)}
                className="grid size-5 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink"
              >
                <X className="size-3" />
              </button>
            </span>
          ) : (
            <Button
              className="gap-1.5"
              onClick={() =>
                void call(async () => {
                  const chosen = await desktop.pickFolder()
                  if (chosen) setFolder(chosen)
                })
              }
            >
              <FolderOpen className="size-4" />
              Choose folder
            </Button>
          )}
          <span className="text-sm text-muted">
            {settings.model
              ? `Runs with ${modelName(settings.model, providers)}`
              : 'Choose a model in a chat first'}
          </span>
        </div>
        <div className="mt-3 flex items-center justify-between gap-4">
          <p className="text-sm text-muted">
            {settings.model
              ? 'A new chat appears in your chat list each time it runs.'
              : 'Tasks need a model — pick one from the composer on the home screen.'}
          </p>
          <Button kind="primary" className="h-8 shrink-0" disabled={!prompt.trim() || !settings.model || busy} onClick={create}>
            Add task
          </Button>
        </div>
      </div>

      {error && <Problem className="mt-4">{error}</Problem>}
    </>
  )
}
