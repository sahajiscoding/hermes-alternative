import { useState } from 'react'
import type { DesktopApi, McpServerConfig } from '../../shared/types'
import { cn } from '../lib/utils'
import { Button, Problem, fieldClass } from '../ui'
import { Row, useCall } from './settings-dialog'

interface Draft {
  id: string
  name: string
  command: string
  args: string
  env: string
  enabled: boolean
}

const toDraft = (server: McpServerConfig): Draft => ({
  id: server.id,
  name: server.name,
  command: server.command,
  args: server.args.join(' '),
  env: Object.entries(server.env ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join('\n'),
  enabled: server.enabled,
})

const newDraft = (): Draft => ({
  id: crypto.randomUUID(),
  name: '',
  command: '',
  args: '',
  env: '',
  enabled: true,
})

/** Tool servers the user runs locally (MCP over stdio). Their tools join folder chats, approval-gated like any other. */
export function ToolsPanel({ desktop, settings }: { desktop: DesktopApi; settings: { mcpServers?: McpServerConfig[] } }) {
  const { busy, error, call } = useCall()
  const saved = JSON.stringify(settings.mcpServers ?? [])
  const [drafts, setDrafts] = useState<Draft[]>(() => (settings.mcpServers ?? []).map(toDraft))
  const [note, setNote] = useState<string | null>(null)

  const patch = (index: number, changes: Partial<Draft>) =>
    setDrafts((current) => current.map((draft, at) => (at === index ? { ...draft, ...changes } : draft)))

  const save = (event: { preventDefault: () => void }) => {
    event.preventDefault()
    const servers: McpServerConfig[] = []
    for (const draft of drafts) {
      const name = draft.name.trim()
      const command = draft.command.trim()
      if (!name && !command) continue
      const env: Record<string, string> = {}
      for (const line of draft.env.split('\n')) {
        const cut = line.indexOf('=')
        if (cut > 0) env[line.slice(0, cut).trim()] = line.slice(cut + 1)
      }
      servers.push({
        id: draft.id || crypto.randomUUID(),
        name: name || 'server',
        command,
        args: draft.args.trim() ? draft.args.trim().split(/\s+/) : [],
        env: Object.keys(env).length ? env : undefined,
        enabled: draft.enabled,
      })
    }
    void call(async () => {
      await desktop.updateSettings({ mcpServers: servers })
      setNote('Saved. Servers start on the next reply that can use them; if one fails to start, Hermes just carries on without it.')
    })
  }

  const dirty = JSON.stringify(
    drafts
      .filter((draft) => draft.name.trim() || draft.command.trim())
      .map((draft) => ({ id: draft.id, name: draft.name.trim(), command: draft.command.trim(), args: draft.args.trim(), enabled: draft.enabled })),
  ) !== JSON.stringify((settings.mcpServers ?? []).map((s) => ({ id: s.id, name: s.name, command: s.command, args: s.args.join(' '), enabled: s.enabled })))

  return (
    <form onSubmit={save}>
      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="mcp">Tool servers (MCP)</p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Programs on this PC that give Hermes extra tools — filesystem access, databases, anything with an MCP
          server. They start locally over stdio, and every call waits for your approval unless auto-approve is on.
          A server that won’t start is skipped quietly.
        </p>
      </div>
      {drafts.length === 0 && (
        <p className="border-b border-line py-4 text-sm text-muted">
          No tool servers yet. Add one — for example <span className="font-mono">npx -y @modelcontextprotocol/server-filesystem C:\\work</span>.
        </p>
      )}
      {drafts.map((draft, index) => (
        <div key={draft.id} className="space-y-2 border-b border-line py-4">
          <div className="flex items-center gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(event) => patch(index, { enabled: event.target.checked })}
                className="size-4 accent-blue"
                aria-label={`Enable ${draft.name || 'server'}`}
              />
              <span>Enabled</span>
            </label>
            <input
              aria-label="Server name"
              value={draft.name}
              onChange={(event) => patch(index, { name: event.target.value })}
              placeholder="Name — e.g. files"
              className={cn(fieldClass, 'max-w-44')}
            />
            <Button
              type="button"
              kind="danger"
              className="ml-auto h-8"
              onClick={() => setDrafts((current) => current.filter((_, at) => at !== index))}
            >
              Remove
            </Button>
          </div>
          <input
            aria-label="Command"
            value={draft.command}
            onChange={(event) => patch(index, { command: event.target.value })}
            placeholder="Command — e.g. npx -y @modelcontextprotocol/server-filesystem"
            className={cn(fieldClass, 'font-mono text-xs')}
          />
          <input
            aria-label="Arguments"
            value={draft.args}
            onChange={(event) => patch(index, { args: event.target.value })}
            placeholder="Arguments, separated by spaces — e.g. C:\\work"
            className={cn(fieldClass, 'font-mono text-xs')}
          />
          <textarea
            aria-label="Environment variables"
            rows={2}
            value={draft.env}
            onChange={(event) => patch(index, { env: event.target.value })}
            placeholder={'Environment, one KEY=value per line (optional)'}
            className={cn(fieldClass, 'resize-y font-mono text-xs')}
          />
        </div>
      ))}
      <Row title="Servers" detail={note ?? 'Changes apply to the next reply.'}>
        <div className="flex gap-2">
          <Button type="button" className="h-8" onClick={() => { setDrafts((current) => [...current, newDraft()]); setNote(null) }}>
            Add server
          </Button>
          <Button type="submit" kind="primary" className="h-8" disabled={!dirty || busy}>
            Save
          </Button>
        </div>
      </Row>
      {error && <Problem>{error}</Problem>}
    </form>
  )
}
