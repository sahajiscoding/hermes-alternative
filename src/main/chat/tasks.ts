import fs from 'node:fs'
import http from 'node:http'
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

/** Port the local trigger webhook listens on (first free one from here). */
export const TRIGGER_PORT = 47321

/** When a task next runs, counting from a moment. Cron tasks use their expression. */
export function nextRunAfter(task: ScheduledTask, from: number): number {
  if (task.cron) return nextCronAfter(task.cron, from)
  return from + task.everyMinutes * 60_000
}

export function isDue(task: ScheduledTask, now: number): boolean {
  return task.enabled && task.nextRunAt <= now
}

interface Watcher {
  close: () => void
  timer: ReturnType<typeof setTimeout> | null
  path: string
}

/**
 * Runs scheduled tasks: every tick, each due task starts a fresh chat with
 * its prompt (in its folder, with its model), and its next run is booked
 * from the moment it fired. A task whose last chat is still replying waits
 * for the next tick instead of piling up. Failures to start are logged and
 * the schedule still advances, so a disconnected provider can't hot-loop.
 *
 * Tasks can also fire from a watched folder changing, or from the local
 * trigger webhook (POST /triggers/<token>) — same launch path, same rules.
 */
export class TaskRunner {
  private readonly now: () => number
  private timer: ReturnType<typeof setInterval> | null = null
  /** Task id → the conversation its last run started, while that reply is busy. */
  private readonly active = new Map<string, string>()
  private readonly watchers = new Map<string, Watcher>()
  private webhook: http.Server | null = null
  /** The port the webhook actually bound (null while it is not listening). */
  webhookPort: number | null = null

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
    for (const watcher of this.watchers.values()) {
      if (watcher.timer) clearTimeout(watcher.timer)
      watcher.close()
    }
    this.watchers.clear()
    this.webhook?.close()
    this.webhook = null
    this.webhookPort = null
  }

  /** Starts a task's chat now (unless its last run is still replying). True when started. */
  private async launch(task: ScheduledTask): Promise<boolean> {
    const runningId = this.active.get(task.id)
    if (runningId && this.deps.busy(runningId)) return false
    try {
      const id = await this.deps.send({
        text: task.prompt,
        model: task.model,
        mode: task.mode,
        workspace: task.folder,
      })
      this.active.set(task.id, id)
      this.deps.onRun?.(task, id)
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[tasks] “${task.prompt.slice(0, 60)}” could not start:`, error)
      this.deps.onRun?.(task, null, message)
      return false
    }
  }

  /** A trigger firing (folder change or webhook): stamp, launch, save. */
  private async trigger(taskId: string): Promise<boolean> {
    const tasks = this.deps.tasks()
    const task = tasks.find((entry) => entry.id === taskId)
    if (!task?.enabled) return false
    const runningId = this.active.get(task.id)
    if (runningId && this.deps.busy(runningId)) return false
    const stamped = { ...task, lastRunAt: this.now() }
    const started = await this.launch(stamped)
    this.deps.save(tasks.map((entry) => (entry.id === taskId ? stamped : entry)))
    return started
  }

  async tick(): Promise<void> {
    const now = this.now()
    const tasks = this.deps.tasks()
    this.syncTriggers(tasks)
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
      await this.launch(task)
    }
    if (changed) this.deps.save(updated)
  }

  /** Keeps folder watchers and the webhook in step with the saved tasks. */
  private syncTriggers(tasks: ScheduledTask[]): void {
    // Folder watchers.
    const wanted = new Map<string, string>()
    for (const task of tasks) {
      if (task.enabled && task.watchPath) wanted.set(task.id, task.watchPath)
    }
    for (const [id, watcher] of this.watchers) {
      if (wanted.get(id) !== watcher.path) {
        if (watcher.timer) clearTimeout(watcher.timer)
        watcher.close()
        this.watchers.delete(id)
      }
    }
    for (const [id, folder] of wanted) {
      if (this.watchers.has(id)) continue
      const watcher = this.watchFolder(id, folder)
      if (watcher) this.watchers.set(id, watcher)
    }
    // Webhook.
    const wantsWebhook = tasks.some((task) => task.enabled && task.webhookToken)
    if (wantsWebhook && !this.webhook) this.startWebhook()
    if (!wantsWebhook && this.webhook) {
      this.webhook.close()
      this.webhook = null
      this.webhookPort = null
    }
  }

  private watchFolder(taskId: string, folder: string): Watcher | null {
    if (!fs.existsSync(folder)) return null
    let handle: fs.FSWatcher
    try {
      handle = fs.watch(folder, { recursive: true }, (_event, filename) => {
        const name = filename ? String(filename) : ''
        // Version-control churn and dependency trees would fire on every build's breath.
        if (/(^|[\\/])(\.git|node_modules)([\\/]|$)/.test(name)) return
        const watcher = this.watchers.get(taskId)
        if (!watcher) return
        if (watcher.timer) clearTimeout(watcher.timer)
        watcher.timer = setTimeout(() => void this.trigger(taskId), 1500)
        watcher.timer.unref?.()
      })
    } catch {
      try {
        handle = fs.watch(folder, (_event) => {
          const watcher = this.watchers.get(taskId)
          if (!watcher) return
          if (watcher.timer) clearTimeout(watcher.timer)
          watcher.timer = setTimeout(() => void this.trigger(taskId), 1500)
          watcher.timer.unref?.()
        })
      } catch {
        return null
      }
    }
    handle.on('error', () => {
      // A vanished folder ends the watch quietly; syncTriggers re-adds it if it returns.
      this.watchers.delete(taskId)
    })
    return { close: () => handle.close(), timer: null, path: folder }
  }

  private startWebhook(): void {
    const server = http.createServer(async (req, res) => {
      const sendJson = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      req.resume() // Drain any body; the trigger needs nothing from it.
      const match = req.method === 'POST' ? /^\/triggers\/([\w-]+)\/?$/.exec(new URL(req.url ?? '/', 'http://localhost').pathname) : null
      if (!match) return sendJson(404, { ok: false, error: 'not found' })
      const task = this.deps.tasks().find((entry) => entry.enabled && entry.webhookToken === match[1])
      if (!task) return sendJson(404, { ok: false, error: 'unknown token' })
      const started = await this.trigger(task.id)
      return sendJson(started ? 202 : 200, { ok: true, started })
    })
    server.on('error', () => {
      if (this.webhook === server) {
        this.webhook = null
        this.webhookPort = null
      }
    })
    this.webhook = server
    const tryPort = (port: number) => {
      server.once('error', () => {
        if (port < TRIGGER_PORT + 4 && this.webhook === server) tryPort(port + 1)
      })
      server.listen(port, '127.0.0.1', () => {
        this.webhookPort = port
      })
    }
    tryPort(TRIGGER_PORT)
  }
}
