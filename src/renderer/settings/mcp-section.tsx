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

/** A draft as it will be saved — one builder for Save and for Test. */
const buildServer = (draft: Draft): McpServerConfig | null => {
  const name = draft.name.trim()
  const command = draft.command.trim()
  if (!name && !command) return null
  const env: Record<string, string> = {}
  for (const line of draft.env.split('\n')) {
    const cut = line.indexOf('=')
    if (cut > 0) env[line.slice(0, cut).trim()] = line.slice(cut + 1)
  }
  return {
    id: draft.id || crypto.randomUUID(),
    name: name || 'server',
    command,
    args: draft.args.trim() ? draft.args.trim().split(/\s+/) : [],
    env: Object.keys(env).length ? env : undefined,
    enabled: draft.enabled,
  }
}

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

  const [testNotes, setTestNotes] = useState<Record<number, string>>({})

  const testServer = (index: number) => {
    const config = buildServer(drafts[index])
    if (!config?.command) {
      setTestNotes((notes) => ({ ...notes, [index]: 'Give it a command first, then test.' }))
      return
    }
    setTestNotes((notes) => ({ ...notes, [index]: 'Starting it up…' }))
    void desktop
      .testMcpServer(config)
      .then((tools) =>
        setTestNotes((notes) => ({
          ...notes,
          [index]: tools.length ? `Works — ${tools.length} tool${tools.length === 1 ? '' : 's'}: ${tools.join(', ')}` : 'It started, but offers no tools.',
        })),
      )
      .catch((reason: Error) =>
        setTestNotes((notes) => ({ ...notes, [index]: `Didn’t start: ${reason.message}` })),
      )
  }

  const save = (event: { preventDefault: () => void }) => {
    event.preventDefault()
    const servers = drafts.map(buildServer).filter((server): server is McpServerConfig => Boolean(server))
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
      <div className="border-b border-line py-4">
        <p className="font-medium">One-click presets</p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Common servers, filled in for you. Add one, adjust it if needed, then Save. Most need Node.js
          (<span className="font-mono">npx</span>) installed; the fetch server uses <span className="font-mono">uvx</span> (Python).
        </p>
        <div className="mt-3 space-y-2">
          {PRESETS.map((preset) => (
            <PresetCard
              key={preset.label}
              preset={preset}
              onAdd={(draft) => {
                setDrafts((current) => [...current, draft])
                setNote(null)
              }}
            />
          ))}
        </div>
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
            <div className="ml-auto flex gap-2">
              <Button type="button" className="h-8" onClick={() => testServer(index)}>
                Test
              </Button>
              <Button
                type="button"
                kind="danger"
                className="h-8"
                onClick={() => setDrafts((current) => current.filter((_, at) => at !== index))}
              >
                Remove
              </Button>
            </div>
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
          {testNotes[index] && <p className="text-xs text-muted">{testNotes[index]}</p>}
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

interface Preset {
  label: string
  blurb: string
  name: string
  command: string
  args: string
  /** What the one text box means (a folder, a token…), when the preset has one. */
  extraLabel?: string
  extraPlaceholder?: string
  /** Turns the box's text into an argument or an env line. */
  extraKind?: 'arg' | 'env'
  envKey?: string
}

const PRESETS: Preset[] = [
  {
    label: 'Filesystem',
    blurb: 'Let Hermes read and write inside one folder you choose.',
    name: 'files',
    command: 'npx',
    args: '-y @modelcontextprotocol/server-filesystem',
    extraLabel: 'Folder to share',
    extraPlaceholder: 'C:\\work',
    extraKind: 'arg',
  },
  {
    label: 'GitHub',
    blurb: 'Issues, pull requests and repos through a personal access token.',
    name: 'github',
    command: 'npx',
    args: '-y @modelcontextprotocol/server-github',
    extraLabel: 'GitHub personal access token',
    extraPlaceholder: 'ghp_…',
    extraKind: 'env',
    envKey: 'GITHUB_TOKEN',
  },
  {
    label: 'SQLite',
    blurb: 'Query a local SQLite database file.',
    name: 'sqlite',
    command: 'npx',
    args: '-y mcp-server-sqlite --db-path',
    extraLabel: 'Database file path',
    extraPlaceholder: 'C:\\data\\app.db',
    extraKind: 'arg',
  },
  {
    label: 'Brave Search',
    blurb: 'Web search through Brave (a free API key works).',
    name: 'brave-search',
    command: 'npx',
    args: '-y @modelcontextprotocol/server-brave-search',
    extraLabel: 'Brave API key',
    extraPlaceholder: 'BSA…',
    extraKind: 'env',
    envKey: 'BRAVE_API_KEY',
  },
  {
    label: 'Supabase',
    blurb: 'Your Supabase projects — SQL, migrations and Edge Functions, through a personal access token.',
    name: 'supabase',
    command: 'npx',
    args: '-y @supabase/mcp-server-supabase',
    extraLabel: 'Supabase personal access token',
    extraPlaceholder: 'sbp_…',
    extraKind: 'env',
    envKey: 'SUPABASE_ACCESS_TOKEN',
  },
  {
    label: 'Vercel',
    blurb: 'Deployments and projects through a Vercel access token.',
    name: 'vercel',
    command: 'npx',
    args: '-y --package @vercel/sdk -- mcp start --bearer-token',
    extraLabel: 'Vercel access token',
    extraPlaceholder: '…',
    extraKind: 'arg',
  },
  {
    label: 'Fetch',
    blurb: 'Fetch web pages as markdown (Python uvx).',
    name: 'fetch',
    command: 'uvx',
    args: 'mcp-server-fetch',
  },
]

/** One preset row: what it does, its one input when it needs one, and Add. */
function PresetCard({ preset, onAdd }: { preset: Preset; onAdd: (draft: Draft) => void }) {
  const [extra, setExtra] = useState('')
  const add = () => {
    const value = extra.trim()
    onAdd({
      ...newDraft(),
      name: preset.name,
      command: preset.command,
      args: preset.extraKind === 'arg' && value ? `${preset.args} ${value}` : preset.args,
      env: preset.extraKind === 'env' && value && preset.envKey ? `${preset.envKey}=${value}` : '',
      enabled: true,
    })
    setExtra('')
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2">
      <div className="min-w-44 flex-1">
        <p className="text-sm font-medium">{preset.label}</p>
        <p className="text-xs text-muted">{preset.blurb}</p>
      </div>
      {preset.extraLabel && (
        <input
          aria-label={`${preset.label}: ${preset.extraLabel}`}
          value={extra}
          onChange={(event) => setExtra(event.target.value)}
          placeholder={preset.extraPlaceholder}
          className={cn(fieldClass, 'h-8 w-48 font-mono text-xs')}
        />
      )}
      <Button type="button" className="h-8" onClick={add}>
        Add
      </Button>
    </div>
  )
}
