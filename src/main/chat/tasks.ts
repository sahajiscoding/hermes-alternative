import type { ScheduledTask, SendInput } from '../../shared/types.js'
import { nextCronAfter } from '../../shared/cron.js'

export { cronField, parseCron, nextCronAfter } from '../../shared/cron.js'

export interface TaskRunnerDeps {
  /** The tasks as currently saved. */
  tasks: () => ScheduledTask[]
  /** Writes the whole task list back (last/next run stamps land here). */
  save: (tasks: ScheduledTask[]) => void
  /** Starts one chat reply. Resolves with the new conversation id. */
  send: (input: SendInput) => Promise<string>
  /** True while that conversation is still replying. */
  busy: (conversationId: string) => boolean
  /** Noted when a run starts (and when it fails to), even if Hermes then quits. */
  onRun?: (task: ScheduledTask, conversationId: string | null, error?: string) => void
  now?: () => number
}

/** When a task next runs, counting from a moment. Cron tasks use their expression. */
export function nextRunAfter(task: ScheduledTask, from: number): number {
  if (task.cron) return nextCronAfter(task.cron, from)
  return from + task.everyMinutes * 60_000
}

export function isDue(task: ScheduledTask, now: number): boolean {
  return task.enabled && task.nextRunAt <= now
}

/**
 * Runs scheduled tasks: every tick, each due task starts a fresh chat with
 * its prompt (in its folder, with its model), and its next run is booked
 * from the moment it fired. A task whose last chat is still replying waits
 * for the next tick instead of piling up. Failures to start are logged and
 * the schedule still advances, so a disconnected provider can't hot-loop.
 */
export class TaskRunner {
  private readonly now: () => number
  private timer: ReturnType<typeof setInterval> | null = null
  /** Task id → the conversation its last run started, while that reply is busy. */
  private readonly active = new Map<string, string>()

  constructor(private readonly deps: TaskRunnerDeps) {
    this.now = deps.now ?? Date.now
  }

  start(intervalMs = 20_000): void {
    if (this.timer) return
    void this.tick()
    this.timer = setInterval(() => void this.tick(), intervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async tick(): Promise<void> {
    const now = this.now()
    const tasks = this.deps.tasks()
    if (!tasks.length) return
    const updated = tasks.map((task) => ({ ...task }))
    let changed = false
    for (const task of updated) {
      if (!isDue(task, now)) continue
      const runningId = this.active.get(task.id)
      if (runningId && this.deps.busy(runningId)) continue
      task.lastRunAt = now
      try {
        task.nextRunAt = nextRunAfter(task, now)
      } catch (cronError) {
        // A broken cron expression must not crash the tick loop: pause the
        // task and leave it a day before looking at it again.
        console.error(`[tasks] “${task.prompt.slice(0, 60)}” has a bad schedule:`, cronError)
        task.enabled = false
        task.nextRunAt = now + 24 * 60 * 60_000
        this.deps.onRun?.(task, null, cronError instanceof Error ? cronError.message : String(cronError))
        changed = true
        continue
      }
      changed = true
      try {
        const id = await this.deps.send({
          text: task.prompt,
          model: task.model,
          mode: task.mode,
          workspace: task.folder,
        })
        this.active.set(task.id, id)
        this.deps.onRun?.(task, id)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.error(`[tasks] “${task.prompt.slice(0, 60)}” could not start:`, error)
        this.deps.onRun?.(task, null, message)
      }
    }
    if (changed) this.deps.save(updated)
  }
}
