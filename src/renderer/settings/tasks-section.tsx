import { useState } from 'react'
import { Coffee, FolderOpen, Trash2, Webhook, X } from 'lucide-react'
import type { DesktopApi, ProviderState, ScheduledTask, Settings } from '../../shared/types'
import { modelName } from '../lib/models'
import { nextCronAfter } from '../../shared/cron'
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
  onOpenChat,
}: {
  desktop: DesktopApi
  settings: Settings
  providers: ProviderState[]
  /** Opens a finished run's chat. Absent where navigating isn't possible. */
  onOpenChat?: (id: string) => void
}) {
  const { busy, error, call } = useCall()
  const [prompt, setPrompt] = useState('')
  const [minutes, setMinutes] = useState(1440)
  const [folder, setFolder] = useState<string | null>(settings.workspace)
  const [schedule, setSchedule] = useState<'interval' | 'cron'>('interval')
  const [cronText, setCronText] = useState('0 9 * * 1-5')
  const [cronError, setCronError] = useState<string | null>(null)
  const [watchText, setWatchText] = useState('')
  const [webhookOn, setWebhookOn] = useState(false)
  const tasks = settings.tasks ?? []
  const runs = settings.taskRuns ?? []

  const save = (next: ScheduledTask[]) => void call(() => desktop.updateSettings({ tasks: next }))

  const create = () => {
    if (!settings.model || !prompt.trim()) return
    const now = Date.now()
    let nextRunAt = now + minutes * 60_000
    let cron: string | undefined
    if (schedule === 'cron') {
      try {
        nextRunAt = nextCronAfter(cronText, now)
        cron = cronText.trim()
      } catch (reason) {
        setCronError(reason instanceof Error ? reason.message : String(reason))
        return
      }
    }
    setCronError(null)
    const task: ScheduledTask = {
      id: crypto.randomUUID(),
      prompt: prompt.trim(),
      everyMinutes: minutes,
      cron,
      folder,
      model: settings.model,
      mode: settings.mode,
      enabled: true,
      createdAt: now,
      nextRunAt,
      watchPath: watchText.trim() || undefined,
      webhookToken: webhookOn ? crypto.randomUUID() : undefined,
    }
    setPrompt('')
    setWatchText('')
    setWebhookOn(false)
    save([...tasks, task])
  }

  const applyTemplate = (templatePrompt: string, cron: string) => {
    setPrompt(templatePrompt)
    setSchedule('cron')
    setCronText(cron)
    setCronError(null)
  }

  return (
    <>
      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="tasks">
          Scheduled tasks
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Prompts that run themselves on a timer, while Hermes is open. Each run starts a new chat — in the task’s
          folder if it has one — and pings you when it lands, like any finished reply. Tasks can also fire when a
          folder changes, or from a webhook other tools can call.
        </p>
        <Button
          className="mt-3 h-8 gap-1.5"
          disabled={busy}
          onClick={() =>
            void call(async () => {
              const id = await desktop.createMorningBrief()
              onOpenChat?.(id)
            })
          }
        >
          <Coffee className="size-4" /> Open morning brief
        </Button>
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
                {task.cron ? `cron “${task.cron}”` : intervalLabel(task.everyMinutes)}
                {task.nextRunAt ? ` · next ${new Date(task.nextRunAt).toLocaleString()}` : ''}
                {task.folder ? ` · ${baseName(task.folder)}` : ' · no folder'}
                {task.watchPath ? ` · watches ${baseName(task.watchPath)}` : ''}
                {` · ${task.lastRunAt ? `last ran ${new Date(task.lastRunAt).toLocaleString()}` : 'not run yet'}`}
                {task.webhookToken && (
                  <>
                    {' · '}
                    <span className="font-mono text-xs">POST http://127.0.0.1:47321/triggers/{task.webhookToken}</span>
                  </>
                )}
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
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" className="h-8" onClick={() => applyTemplate('Give me a digest of what changed in this folder today: files edited, what they mean, anything that looks unfinished.', '0 9 * * 1-5')}>
            Template: weekday digest, 9am
          </Button>
          <Button type="button" className="h-8" onClick={() => applyTemplate('Run the tests and the build in this folder. Report only failures, with the exact error lines.', '0 21 * * 1-5')}>
            Template: nightly checks, 9pm
          </Button>
          <Button type="button" className="h-8" onClick={() => applyTemplate('Look over this folder and list anything stale or half-finished worth my attention this week.', '0 10 * * 1')}>
            Template: Monday tidy-up
          </Button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            aria-label="Schedule type"
            value={schedule}
            onChange={(event) => setSchedule(event.target.value as 'interval' | 'cron')}
            className={fieldClass}
          >
            <option value="interval">Repeat every…</option>
            <option value="cron">On a schedule (cron)</option>
          </select>
          {schedule === 'cron' ? (
            <>
              <input
                aria-label="Cron expression"
                value={cronText}
                onChange={(event) => { setCronText(event.target.value); setCronError(null) }}
                placeholder="0 9 * * 1-5"
                className={`${fieldClass} w-44 font-mono text-xs`}
              />
              <span className="text-xs text-muted">minute hour day month weekday — e.g. “0 9 * * 1-5” weekdays at 9am</span>
            </>
          ) : (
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
          )}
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
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <input
            aria-label="Folder whose changes run this task"
            value={watchText}
            onChange={(event) => setWatchText(event.target.value)}
            placeholder="Also run when this folder changes (optional)"
            className={`${fieldClass} w-72`}
          />
          <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
            <input
              type="checkbox"
              checked={webhookOn}
              onChange={(event) => setWebhookOn(event.target.checked)}
              className="size-4 accent-blue"
            />
            <Webhook className="size-4" /> Webhook trigger
          </label>
        </div>
        {webhookOn && (
          <p className="mt-1.5 text-xs text-muted">
            After adding the task, its row shows a local URL — anything that can POST to it (with the secret token in
            the path) starts a run. Keep the token secret; it is a key to your PC’s agent.
          </p>
        )}
        {cronError && <p className="mt-2 text-xs text-red">{cronError}</p>}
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

      {runs.length > 0 && (
        <div className="mt-2 border-t border-line pt-4">
          <p className="font-medium">Recent runs</p>
          <p className="mt-1 max-w-md text-sm text-muted">The last few times tasks fired. Open a run's chat to see what it did.</p>
          {runs.slice(0, 6).map((run, index) => (
            <Row
              key={`${run.taskId}-${run.at}-${index}`}
              title={run.prompt}
              detail={
                <>
                  {new Date(run.at).toLocaleString()}
                  {run.error ? ` · failed: ${run.error}` : ''}
                </>
              }
            >
              {run.conversationId && onOpenChat ? (
                <Button className="h-8 shrink-0" onClick={() => onOpenChat(run.conversationId!)}>
                  Open chat
                </Button>
              ) : (
                <span />
              )}
            </Row>
          ))}
        </div>
      )}

      {error && <Problem className="mt-4">{error}</Problem>}
    </>
  )
}
