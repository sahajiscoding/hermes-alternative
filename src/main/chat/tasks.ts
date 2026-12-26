import type { ScheduledTask, SendInput } from '../../shared/types.js'

export interface TaskRunnerDeps {
  /** The tasks as currently saved. */
  tasks: () => ScheduledTask[]
  /** Writes the whole task list back (last/next run stamps land here). */
  save: (tasks: ScheduledTask[]) => void
  /** Starts one chat reply. Resolves with the new conversation id. */
  send: (input: SendInput) => Promise<string>
  /** True while that conversation is still replying. */
  busy: (conversationId: string) => boolean
  now?: () => number
}

/** When a task next runs, counting from a moment. */
export function nextRunAfter(task: ScheduledTask, from: number): number {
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
      task.nextRunAt = nextRunAfter(task, now)
      changed = true
      try {
        const id = await this.deps.send({
          text: task.prompt,
          model: task.model,
          mode: task.mode,
          workspace: task.folder,
        })
        this.active.set(task.id, id)
      } catch (error) {
        console.error(`[tasks] “${task.prompt.slice(0, 60)}” could not start:`, error)
      }
    }
    if (changed) this.deps.save(updated)
  }
}
