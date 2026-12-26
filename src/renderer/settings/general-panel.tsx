import { useState } from 'react'
import type { Chain, DesktopApi, FolderProfile, ModelRef, PromptTemplate, ProviderState, Settings, Theme } from '../../shared/types'
import { modelName } from '../lib/models'
import { clampUiScale } from '../../shared/ui-scale'
import { cn } from '../lib/utils'
import { Button, Confirm, Problem, fieldClass } from '../ui'
import { Row, useCall } from './settings-dialog'
import { Toggle } from './toggle'

const THEMES: [Theme, string][] = [
  ['dark', 'Dark'],
  ['light', 'Light'],
  ['system', 'Match Windows'],
]

export function GeneralPanel({
  desktop,
  settings,
  chats,
  providers,
}: {
  desktop: DesktopApi
  settings: Settings
  chats: number
  providers: ProviderState[]
}) {
  const { busy, error, call } = useCall()
  const [instructions, setInstructions] = useState(settings.instructions)
  const [confirming, setConfirming] = useState(false)
  const savedPricing = JSON.stringify(settings.modelPricing ?? {}, null, 2)
  const [pricingText, setPricingText] = useState(savedPricing)
  const [pricingError, setPricingError] = useState<string | null>(null)
  const pricingChanged = pricingText !== savedPricing
  const savePricing = (event: { preventDefault: () => void }) => {
    event.preventDefault()
    let parsed: unknown
    try {
      parsed = JSON.parse(pricingText)
    } catch {
      setPricingError('That is not valid JSON — it should look like the example.')
      return
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      setPricingError('Prices should be an object keyed by model id.')
      return
    }
    for (const [model, price] of Object.entries(parsed as Record<string, unknown>)) {
      const value = price as { input?: unknown; output?: unknown } | null
      if (
        !value ||
        typeof value.input !== 'number' ||
        typeof value.output !== 'number' ||
        value.input < 0 ||
        value.output < 0 ||
        !Number.isFinite(value.input) ||
        !Number.isFinite(value.output)
      ) {
        setPricingError(`“${model}” needs numeric input and output prices.`)
        return
      }
    }
    setPricingError(null)
    void call(() => desktop.updateSettings({ modelPricing: parsed as Settings['modelPricing'] }))
  }
  const [searchKey, setSearchKey] = useState('')
  const [backupNote, setBackupNote] = useState<string | null>(null)
  const [profileNote, setProfileNote] = useState<string | null>(null)
  const [fallbackPick, setFallbackPick] = useState('')
  const [daemonBudgetText, setDaemonBudgetText] = useState(settings.daemonBudgetUsd ? String(settings.daemonBudgetUsd) : '')
  const [daemonGoalsText, setDaemonGoalsText] = useState((settings.daemonGoals ?? []).join('\n'))
  const [hotkeyText, setHotkeyText] = useState(settings.quickHotkey ?? 'CommandOrControl+Alt+H')
  const [snipText, setSnipText] = useState(settings.snipHotkey ?? 'CommandOrControl+Shift+S')
  const [monthlyText, setMonthlyText] = useState(settings.monthlyBudgetUsd ? String(settings.monthlyBudgetUsd) : '')
  const [templatesDraft, setTemplatesDraft] = useState<PromptTemplate[]>(settings.promptTemplates ?? [])
  const templatesDirty = JSON.stringify(templatesDraft) !== JSON.stringify(settings.promptTemplates ?? [])
  const [chainsDraft, setChainsDraft] = useState<Chain[]>(settings.chains ?? [])
  const chainsDirty = JSON.stringify(chainsDraft) !== JSON.stringify(settings.chains ?? [])
  const cleanedChains = chainsDraft
    .map((chain) => ({ ...chain, steps: chain.steps.filter((step) => step.prompt.trim()) }))
    .filter((chain) => chain.name.trim() && chain.steps.length > 0)
  const [scaleDraft, setScaleDraft] = useState(clampUiScale(settings.uiScale))
  const commitScale = () => {
    const value = clampUiScale(scaleDraft)
    void call(() => desktop.updateSettings({ uiScale: value === 1 ? undefined : value }))
  }
  const fallbackModels = settings.fallbackModels ?? []
  const connectedModels: ModelRef[] = providers
    .filter((provider) => provider.connected)
    .flatMap((provider) => provider.models.map((model) => ({ provider: provider.id, id: model.id })))
  const inChain = (ref: ModelRef) =>
    fallbackModels.some((entry) => entry.provider === ref.provider && entry.id === ref.id) ||
    (settings.model?.provider === ref.provider && settings.model?.id === ref.id)
  const changed = instructions !== settings.instructions

  return (
    <>
      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="thinking">
          What the model is thinking
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Shows the steps a model goes through before answering, when it shares them. A few models don’t think out loud, so
          it stays empty for them.
        </p>
        <label className="mt-3 flex max-w-md cursor-pointer items-center gap-3 text-sm">
          <input
            type="checkbox"
            checked={settings.showThinking}
            onChange={(event) => void call(() => desktop.updateSettings({ showThinking: event.target.checked }))}
            className="size-4 accent-blue"
          />
          <span>Show it in replies</span>
        </label>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="auto-approve">
          Coding permissions
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          In a chat with a folder, Hermes can write files and run commands — build, test, even install packages. By
          default it shows you each one and waits. Turn this on and it simply gets on with it, like Claude Code’s
          answer to asking every single time.
        </p>
        <label className="mt-3 flex max-w-md cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={settings.autoApprove}
            onChange={(event) => void call(() => desktop.updateSettings({ autoApprove: event.target.checked }))}
            className="mt-0.5 size-4 shrink-0 accent-blue"
          />
          <span>
            Auto-approve changes and commands
            <span className="mt-0.5 block text-xs text-muted">
              Commands run on this PC as you, starting in the chat’s folder. Only turn this on for folders and models you trust.
            </span>
          </span>
        </label>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="theme">
          Theme
        </p>
        <div role="radiogroup" aria-labelledby="theme" className="mt-2.5 grid max-w-md grid-cols-3 gap-3">
          {THEMES.map(([id, label]) => (
            <label key={id} className="group cursor-pointer text-sm">
              <input
                type="radio"
                name="theme"
                checked={settings.theme === id}
                onChange={() => void call(() => desktop.updateSettings({ theme: id }))}
                className="sr-only"
              />
              <span className="block overflow-hidden rounded-lg outline-1 outline-line transition-[outline-color] group-hover:outline-muted group-has-checked:outline-2 group-has-checked:outline-offset-2 group-has-checked:outline-blue">
                <ThemePreview theme={id} />
              </span>
              <span className="mt-2 block text-center text-muted group-has-checked:font-medium group-has-checked:text-ink">{label}</span>
            </label>
          ))}
        </div>
      </div>

      <form
        className="border-b border-line py-4"
        onSubmit={(event) => {
          event.preventDefault()
          void call(() => desktop.updateSettings({ instructions }))
        }}
      >
        <label htmlFor="instructions" className="font-medium">
          Instructions for every chat
        </label>
        <textarea
          id="instructions"
          rows={5}
          maxLength={8000}
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
          placeholder="For example: I write TypeScript. Keep answers short and show the code first."
          className={cn(fieldClass, 'mt-2 block resize-y')}
        />
        <div className="mt-2 flex items-center justify-between gap-4">
          <p className="text-sm text-muted">{changed ? 'Not saved yet' : 'Sent along with each message'}</p>
          <Button type="submit" kind="primary" className="h-8" disabled={!changed || busy}>
            Save
          </Button>
        </div>
      </form>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="pricing">
          Model pricing
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Replies show an estimated cost beside their token count, from built-in prices for well-known models.
          Override any model here — USD per million tokens, keyed by the exact model id:
        </p>
        <form onSubmit={savePricing}>
          <textarea
            aria-label="Model pricing overrides (JSON)"
            rows={4}
            value={pricingText}
            onChange={(event) => setPricingText(event.target.value)}
            placeholder={'{\n  "gpt-4o": { "input": 2.5, "output": 10 }\n}'}
            className={cn(fieldClass, 'mt-2 block resize-y font-mono text-xs')}
          />
          <div className="mt-2 flex items-center justify-between gap-4">
            <p className="text-sm text-muted">
              {pricingError ?? (pricingChanged ? 'Not saved yet' : 'Estimates only — providers bill differently')}
            </p>
            <Button type="submit" kind="primary" className="h-8" disabled={!pricingChanged || busy}>
              Save prices
            </Button>
          </div>
        </form>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="auto-route">
          Cheaper model for background chores
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Summaries, helper research and scheduled tasks can quietly use the cheapest priced model among your
          connected providers instead of the chat's model. Replies you actually read keep the model you picked.
        </p>
        <label className="mt-3 flex max-w-md cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={Boolean(settings.autoRoute)}
            onChange={(event) => void call(() => desktop.updateSettings({ autoRoute: event.target.checked }))}
            className="mt-0.5 size-4 shrink-0 accent-blue"
          />
          <span>
            Auto-route background work to the cheapest priced model
            <span className="mt-0.5 block text-xs text-muted">
              Prices come from the built-in table (and your overrides above). Unpriced models are never picked.
            </span>
          </span>
        </label>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="background-mode">
          Run in the background
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Closing the window hides Hermes to the system tray instead of quitting, so scheduled tasks, phone
          access and daemon agents keep running. Reopen Hermes from the tray icon, or quit it there for good.
        </p>
        <label className="mt-3 flex max-w-md cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={Boolean(settings.backgroundMode)}
            onChange={(event) => void call(() => desktop.updateSettings({ backgroundMode: event.target.checked }))}
            className="mt-0.5 size-4 shrink-0 accent-blue"
          />
          <span>
            Keep Hermes running in the tray when the window closes
            <span className="mt-0.5 block text-xs text-muted">
              On macOS the app already stays alive; this matters on Windows and Linux.
            </span>
          </span>
        </label>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="web-search">
          Web search
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          In a folder chat, Hermes can search the web before fetching pages — with a free Brave Search or Tavily key
          of your own. The key is stored encrypted on this PC and never shown again. Every search asks first.
        </p>
        <div className="mt-3 flex max-w-md flex-wrap items-center gap-2">
          <select
            aria-label="Search provider"
            value={settings.webSearchProvider ?? 'brave'}
            onChange={(event) => void call(() => desktop.updateSettings({ webSearchProvider: event.target.value as Settings['webSearchProvider'] }))}
            className={cn(fieldClass, 'h-9 w-36')}
          >
            <option value="brave">Brave Search</option>
            <option value="tavily">Tavily</option>
          </select>
          <input
            type="password"
            aria-label="Web search API key"
            value={searchKey}
            onChange={(event) => setSearchKey(event.target.value)}
            placeholder={settings.webSearchKeyReady ? 'Key saved — paste to replace' : 'API key'}
            className={cn(fieldClass, 'h-9 min-w-44 flex-1 font-mono text-xs')}
          />
          <Button
            kind="primary"
            className="h-9"
            disabled={!searchKey.trim() || busy}
            onClick={() => void call(async () => { await desktop.setWebSearchKey(searchKey); setSearchKey('') })}
          >
            Save key
          </Button>
          {settings.webSearchKeyReady && (
            <Button className="h-9" disabled={busy} onClick={() => void call(() => desktop.setWebSearchKey(''))}>
              Forget key
            </Button>
          )}
        </div>
        <p className="mt-1.5 text-xs text-muted">
          {settings.webSearchKeyReady ? 'A key is saved on this PC.' : 'No key saved — web_search will politely refuse until one is.'}
        </p>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="fallbacks">
          Fallback models
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          If a reply cannot even start on the chat’s model — provider down, rate-limited, key missing — the next model
          here takes over that reply. Models already chosen for a chat still go first; this is the safety net, and it
          keeps daemon agents alive through provider hiccups.
        </p>
        {fallbackModels.length > 0 && (
          <ul className="mt-3 max-w-md space-y-1.5 text-sm">
            {fallbackModels.map((ref, index) => (
              <li key={`${ref.provider}:${ref.id}`} className="flex items-center gap-2">
                <span className="text-xs text-muted">#{index + 1}</span>
                <span className="min-w-0 flex-1 truncate">{modelName(ref, providers)}</span>
                <button
                  type="button"
                  aria-label={`Remove ${modelName(ref, providers)} from the fallback chain`}
                  onClick={() =>
                    void call(() =>
                      desktop.updateSettings({
                        fallbackModels: fallbackModels.filter(
                          (entry) => !(entry.provider === ref.provider && entry.id === ref.id),
                        ),
                      }),
                    )
                  }
                  className="shrink-0 rounded-full border border-line px-2 py-0.5 text-xs text-muted hover:text-ink"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 flex max-w-md gap-2">
          <select
            aria-label="Model to add to the fallback chain"
            value={fallbackPick}
            onChange={(event) => setFallbackPick(event.target.value)}
            className={`${fieldClass} min-w-0 flex-1`}
          >
            <option value="">Choose a connected model…</option>
            {connectedModels.map((ref) => (
              <option key={`${ref.provider}:${ref.id}`} value={`${ref.provider}:${ref.id}`} disabled={inChain(ref)}>
                {modelName(ref, providers)}
                {inChain(ref) ? ' (already in line)' : ''}
              </option>
            ))}
          </select>
          <Button
            className="h-9 shrink-0"
            disabled={!fallbackPick || busy}
            onClick={() => {
              const [provider, ...rest] = fallbackPick.split(':')
              const ref: ModelRef = { provider: provider as ModelRef['provider'], id: rest.join(':') }
              void call(() => desktop.updateSettings({ fallbackModels: [...fallbackModels, ref] }))
              setFallbackPick('')
            }}
          >
            Add
          </Button>
        </div>
        {connectedModels.length === 0 && (
          <p className="mt-2 text-xs text-muted">Connect a provider in Settings → Models first.</p>
        )}
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="daemon-settings">
          Daemon agents
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          A daemon works a chat toward a goal in the background, round by round. These defaults apply to every chat.
        </p>
        <label className="mt-3 block max-w-md text-sm">
          <span className="text-muted">Stop a daemon after it spends about (USD, blank = no cap)</span>
          <input
            aria-label="Daemon budget cap in US dollars"
            inputMode="decimal"
            value={daemonBudgetText}
            onChange={(event) => setDaemonBudgetText(event.target.value)}
            onBlur={() => {
              const value = Number.parseFloat(daemonBudgetText)
              const cap = daemonBudgetText.trim() && Number.isFinite(value) && value > 0 ? value : undefined
              if (cap !== settings.daemonBudgetUsd) void call(() => desktop.updateSettings({ daemonBudgetUsd: cap }))
            }}
            placeholder="No cap"
            className={`${fieldClass} mt-1 w-40`}
          />
        </label>
        <label className="mt-3 flex max-w-md cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={Boolean(settings.daemonWorktree)}
            onChange={(event) => void call(() => desktop.updateSettings({ daemonWorktree: event.target.checked }))}
            className="mt-0.5 size-4 shrink-0 accent-blue"
          />
          <span>
            Start daemon prompts in a git worktree
            <span className="mt-0.5 block text-xs text-muted">
              The daemon works on its own branch beside your folder; you review and merge (or discard) when it
              finishes. The checkbox in the daemon prompt can still turn it off per run.
            </span>
          </span>
        </label>
        <div className="mt-4 max-w-md">
          <label htmlFor="daemon-goals" className="text-sm text-muted">
            Saved goal templates (one per line — offered when starting a daemon)
          </label>
          <textarea
            id="daemon-goals"
            rows={3}
            value={daemonGoalsText}
            onChange={(event) => setDaemonGoalsText(event.target.value)}
            className={`${fieldClass} mt-1 block w-full resize-y`}
          />
          <Button
            className="mt-2 h-8"
            disabled={busy}
            onClick={() => {
              const goals = daemonGoalsText.split('\n').map((line) => line.trim()).filter(Boolean)
              void call(() => desktop.updateSettings({ daemonGoals: goals.length ? goals : undefined }))
            }}
          >
            Save goal templates
          </Button>
        </div>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="quick-hotkey">
          Quick-prompt hotkey
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Press this anywhere in Windows to summon a small prompt box; what you send opens as a new chat. Electron
          accelerator syntax — e.g. <span className="font-mono text-xs">CommandOrControl+Alt+H</span> or{' '}
          <span className="font-mono text-xs">CommandOrControl+Shift+Space</span>.
        </p>
        <input
          aria-label="Quick-prompt hotkey"
          value={hotkeyText}
          onChange={(event) => setHotkeyText(event.target.value)}
          onBlur={() => {
            const value = hotkeyText.trim()
            const next = value && value !== 'CommandOrControl+Alt+H' ? value : undefined
            if (next !== settings.quickHotkey) void call(() => desktop.updateSettings({ quickHotkey: next }))
          }}
          className={`${fieldClass} mt-2 w-72 font-mono text-xs`}
        />
      </div>

      <Row
        title="Chat backup"
        detail={backupNote ?? 'Export every chat to one JSON file, or bring chats back from an earlier backup.'}
      >
        <div className="flex shrink-0 gap-2">
          <Button
            className="h-8"
            disabled={busy}
            onClick={() =>
              void call(async () => {
                const json = await desktop.exportAllChats()
                const saved = await desktop.saveTextFile('hermes-chats-backup.json', json)
                setBackupNote(saved ? 'Backup file saved.' : 'Export cancelled.')
              })
            }
          >
            Export backup
          </Button>
          <Button
            className="h-8"
            disabled={busy}
            onClick={() =>
              void call(async () => {
                const count = await desktop.importChats()
                setBackupNote(
                  count > 0
                    ? `Imported ${count} chat${count === 1 ? '' : 's'} — they are in your chat list now.`
                    : 'Nothing imported — the file was cancelled or held no chats.',
                )
              })
            }
          >
            Import backup
          </Button>
        </div>
      </Row>

      <Row
        title="Full profile backup"
        detail={
          profileNote ??
          'Chats and settings in one file, for moving to another PC. API keys are encrypted per-machine and never included — enter them again after importing.'
        }
      >
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button
            className="h-8"
            disabled={busy}
            onClick={() =>
              void call(async () => {
                const json = await desktop.exportProfile()
                const saved = await desktop.saveTextFile('hermes-profile.json', json)
                setProfileNote(saved ? 'Profile file saved.' : 'Export cancelled.')
              })
            }
          >
            Export profile
          </Button>
          <label className={`inline-flex h-8 items-center rounded-lg border border-line px-3 text-sm ${busy ? 'pointer-events-none opacity-50' : 'cursor-pointer hover:bg-hover'}`}>
            Import profile
            <input
              type="file"
              accept=".json,application/json"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (!file) return
                void call(async () => {
                  const text = await file.text()
                  const count = await desktop.importProfile(text)
                  setProfileNote(`Imported ${count} chat${count === 1 ? '' : 's'} and your settings.`)
                })
              }}
            />
          </label>
        </div>
      </Row>

      <Row
        title="Audit log"
        detail="A plain-text record of tool calls, approvals, undos and daemon events on this PC — handy for reviewing what a background run actually did."
      >
        <Button
          className="h-8 shrink-0"
          disabled={busy}
          onClick={() =>
            void call(async () => {
              const log = await desktop.getAuditLog()
              await desktop.saveTextFile('hermes-audit.jsonl', log)
            })
          }
        >
          Download audit log
        </Button>
      </Row>

      <Row title="Chat history" detail={chats === 0 ? 'There are no chats on this PC.' : `${chats} ${chats === 1 ? 'chat' : 'chats'}, stored on this PC only.`}>
        <Button kind="danger" className="h-8" disabled={chats === 0} onClick={() => setConfirming(true)}>
          Delete all
        </Button>
      </Row>
      <Row
        title="Monthly spend alerts"
        detail="Hermes notifies you (desktop notification and the audit log) when estimated spend over the last 30 days reaches 50%, 80% and 100% of this cap. Leave empty for no alerts."
      >
        <input
          type="number"
          min={0}
          step={1}
          value={monthlyText}
          onChange={(event) => setMonthlyText(event.target.value)}
          onBlur={() => {
            const parsed = Number.parseFloat(monthlyText)
            const next = Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
            if (next !== settings.monthlyBudgetUsd) {
              void call(() =>
                desktop.updateSettings({ monthlyBudgetUsd: next, spendAlertsFired: next === settings.monthlyBudgetUsd ? settings.spendAlertsFired : [] }),
              )
            }
          }}
          placeholder="Off"
          aria-label="Monthly spend alert cap in USD"
          className={`${fieldClass} w-28 shrink-0 text-right`}
        />
      </Row>

      <Row
        title="Secret redaction"
        detail="Likely API keys, tokens and passwords are replaced with [redacted:…] in tool results, attachments and exports before they reach a model. Each removal is noted in the step and the audit log."
      >
        <Toggle
          label="Redact likely secrets"
          checked={settings.redactSecrets !== false}
          disabled={busy}
          onChange={(checked) =>
            void call(() => desktop.updateSettings({ redactSecrets: checked ? undefined : false }))
          }
        />
      </Row>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="snip-hotkey">
          Snip hotkey
        </p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Press this anywhere in Windows, drag a rectangle over anything on the primary screen, and a fresh chat
          opens with the screenshot attached — ready for you to describe what you need.
        </p>
        <input
          aria-label="Snip hotkey"
          value={snipText}
          onChange={(event) => setSnipText(event.target.value)}
          onBlur={() => {
            const value = snipText.trim()
            const next = value && value !== 'CommandOrControl+Shift+S' ? value : undefined
            if (next !== settings.snipHotkey) void call(() => desktop.updateSettings({ snipHotkey: next }))
          }}
          className={`${fieldClass} mt-2 w-72 font-mono text-xs`}
        />
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium">Folder profiles</p>
        <p className="mt-1 max-w-md text-sm text-muted">
          How much an agent may do inside one folder, applied automatically to every chat working there. Read-only
          refuses writes and commands like plan mode; full-auto skips approval prompts (use it only where you trust
          the work).
        </p>
        <div className="mt-3 space-y-2">
          {Object.entries(settings.folderProfiles ?? {}).map(([folder, preset]) => (
            <div key={folder} className="flex items-center gap-2">
              <p className="min-w-0 flex-1 truncate text-sm" title={folder}>
                {folder}
              </p>
              <select
                value={preset}
                disabled={busy}
                aria-label={`Profile for ${folder}`}
                className={`${fieldClass} w-36 shrink-0`}
                onChange={(event) =>
                  void call(() =>
                    desktop.updateSettings({
                      folderProfiles: { ...(settings.folderProfiles ?? {}), [folder]: event.target.value as FolderProfile },
                    }),
                  )
                }
              >
                <option value="readonly">Read-only</option>
                <option value="normal">Normal</option>
                <option value="full">Full-auto</option>
              </select>
              <Button
                className="h-8 shrink-0"
                disabled={busy}
                aria-label={`Remove profile for ${folder}`}
                onClick={() =>
                  void call(async () => {
                    const next = { ...(settings.folderProfiles ?? {}) }
                    delete next[folder]
                    await desktop.updateSettings({ folderProfiles: Object.keys(next).length ? next : undefined })
                  })
                }
              >
                Remove
              </Button>
            </div>
          ))}
          <Button
            className="h-8"
            disabled={busy}
            onClick={() =>
              void call(async () => {
                const picked = await desktop.pickFolder()
                if (!picked) return
                await desktop.updateSettings({
                  folderProfiles: { ...(settings.folderProfiles ?? {}), [picked]: 'normal' as FolderProfile },
                })
              })
            }
          >
            Add a folder…
          </Button>
        </div>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium">Prompt templates</p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Reusable prompts with {'{{slots}}'} — the Templates button in the composer asks for each slot, then drops
          the filled prompt into the message box.
        </p>
        <div className="mt-3 space-y-3">
          {templatesDraft.map((template, index) => (
            <div key={template.id} className="space-y-1.5 rounded-xl border border-line p-3">
              <div className="flex items-center gap-2">
                <input
                  value={template.name}
                  onChange={(event) =>
                    setTemplatesDraft((current) =>
                      current.map((entry, at) => (at === index ? { ...entry, name: event.target.value } : entry)),
                    )
                  }
                  placeholder="Template name — e.g. Review a PR"
                  aria-label="Template name"
                  className={fieldClass}
                />
                <Button
                  className="h-8 shrink-0"
                  aria-label={`Delete template ${template.name || index + 1}`}
                  onClick={() => setTemplatesDraft((current) => current.filter((_, at) => at !== index))}
                >
                  Delete
                </Button>
              </div>
              <textarea
                value={template.prompt}
                onChange={(event) =>
                  setTemplatesDraft((current) =>
                    current.map((entry, at) => (at === index ? { ...entry, prompt: event.target.value } : entry)),
                  )
                }
                placeholder="Prompt text with {{slots}} to fill in…"
                aria-label="Template prompt"
                rows={3}
                className={`${fieldClass} w-full resize-y`}
              />
            </div>
          ))}
          <div className="flex gap-2">
            <Button
              className="h-8"
              disabled={busy}
              onClick={() =>
                setTemplatesDraft((current) => [
                  ...current,
                  { id: crypto.randomUUID(), name: '', prompt: '' },
                ])
              }
            >
              Add template
            </Button>
            <Button
              kind="primary"
              className="h-8"
              disabled={busy || !templatesDirty}
              onClick={() =>
                void call(() =>
                  desktop.updateSettings({
                    promptTemplates: templatesDraft.filter((t) => t.name.trim() && t.prompt.trim()).length
                      ? templatesDraft.filter((t) => t.name.trim() && t.prompt.trim())
                      : undefined,
                  }),
                )
              }
            >
              Save templates
            </Button>
          </div>
        </div>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium">Chains</p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Multi-step prompts that run back to back in one chat: each step’s reply fills {'{{input}}'} in the next
          step. The first step gets whatever you type when starting the run. Launch one from the Chain button in
          the composer.
        </p>
        <div className="mt-3 space-y-3">
          {chainsDraft.map((chain, index) => (
            <div key={chain.id} className="space-y-2 rounded-xl border border-line p-3">
              <div className="flex items-center gap-2">
                <input
                  value={chain.name}
                  onChange={(event) =>
                    setChainsDraft((current) =>
                      current.map((entry, at) => (at === index ? { ...entry, name: event.target.value } : entry)),
                    )
                  }
                  placeholder="Chain name — e.g. Draft & polish"
                  aria-label="Chain name"
                  className={fieldClass}
                />
                <Button
                  className="h-8 shrink-0"
                  aria-label={`Delete chain ${chain.name || index + 1}`}
                  onClick={() => setChainsDraft((current) => current.filter((_, at) => at !== index))}
                >
                  Delete
                </Button>
              </div>
              {chain.steps.map((step, at) => (
                <div key={step.id} className="flex items-start gap-2">
                  <input
                    value={step.label}
                    onChange={(event) =>
                      setChainsDraft((current) =>
                        current.map((entry, ci) =>
                          ci === index
                            ? { ...entry, steps: entry.steps.map((s, si) => (si === at ? { ...s, label: event.target.value } : s)) }
                            : entry,
                        ),
                      )
                    }
                    placeholder="Step label"
                    aria-label="Step label"
                    className={`${fieldClass} w-32 shrink-0`}
                  />
                  <textarea
                    value={step.prompt}
                    onChange={(event) =>
                      setChainsDraft((current) =>
                        current.map((entry, ci) =>
                          ci === index
                            ? { ...entry, steps: entry.steps.map((s, si) => (si === at ? { ...s, prompt: event.target.value } : s)) }
                            : entry,
                        ),
                      )
                    }
                    placeholder="Prompt for this step — {{input}} gets the previous step’s reply…"
                    aria-label="Step prompt"
                    rows={2}
                    className={`${fieldClass} w-full resize-y`}
                  />
                  <Button
                    className="h-8 shrink-0"
                    aria-label={`Delete step ${at + 1}`}
                    onClick={() =>
                      setChainsDraft((current) =>
                        current.map((entry, ci) =>
                          ci === index ? { ...entry, steps: entry.steps.filter((_, si) => si !== at) } : entry,
                        ),
                      )
                    }
                  >
                    ×
                  </Button>
                </div>
              ))}
              <Button
                className="h-8"
                onClick={() =>
                  setChainsDraft((current) =>
                    current.map((entry, ci) =>
                      ci === index
                        ? { ...entry, steps: [...entry.steps, { id: crypto.randomUUID(), label: '', prompt: '' }] }
                        : entry,
                    ),
                  )
                }
              >
                Add step
              </Button>
            </div>
          ))}
          <div className="flex gap-2">
            <Button
              className="h-8"
              disabled={busy}
              onClick={() =>
                setChainsDraft((current) => [
                  ...current,
                  { id: crypto.randomUUID(), name: '', steps: [{ id: crypto.randomUUID(), label: '', prompt: '' }] },
                ])
              }
            >
              Add chain
            </Button>
            <Button
              kind="primary"
              className="h-8"
              disabled={busy || !chainsDirty}
              onClick={() => void call(() => desktop.updateSettings({ chains: cleanedChains.length ? cleanedChains : undefined }))}
            >
              Save chains
            </Button>
          </div>
        </div>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium">Interface size</p>
        <p className="mt-1 max-w-md text-sm text-muted">
          Scales text and spacing across Hermes. 100% is the natural size.
        </p>
        <div className="mt-3 flex items-center gap-3">
          <input
            type="range"
            min={0.8}
            max={1.4}
            step={0.05}
            value={scaleDraft}
            onChange={(event) => setScaleDraft(Number(event.target.value))}
            onPointerUp={commitScale}
            onKeyUp={commitScale}
            onBlur={commitScale}
            aria-label="Interface size"
            className="w-52 accent-blue"
          />
          <span className="font-mono text-sm">{Math.round(scaleDraft * 100)}%</span>
        </div>
      </div>

      {error && <Problem>{error}</Problem>}

      <Confirm
        open={confirming}
        title="Delete every chat?"
        description={chats === 1 ? 'Your chat will be deleted for good.' : `All ${chats} chats will be deleted for good.`}
        action="Delete all chats"
        onConfirm={() => void call(() => desktop.deleteAllConversations())}
        onClose={() => setConfirming(false)}
      />
    </>
  )
}

/** A tiny drawing of the window. "Match Windows" shows half of each. */
function ThemePreview({ theme }: { theme: Theme }) {
  const half = (dark: boolean) => {
    const [ground, surface, line, blue] = dark ? ['#0a0f1b', '#121a2b', '#33415f', '#86abff'] : ['#e7ecf5', '#fbfcfe', '#c5d0e2', '#1d4fd7']
    return (
      <>
        <path fill={ground} d="M0 0h120v72H0z" />
        <path fill={surface} d="M32 14a5 5 0 0 1 5-5h83v63H32z" />
        <path fill={line} d="M7 18h18v4H7zM7 27h14v4H7zM7 36h16v4H7zM44 32h48v4H44zM44 40h36v4H44z" />
        <rect x="80" y="17" width="32" height="9" rx="4" fill={blue} />
        <rect x="42" y="54" width="70" height="11" rx="4" fill="none" stroke={line} />
      </>
    )
  }
  return (
    <svg aria-hidden viewBox="0 0 120 72" className="block w-full">
      {half(theme === 'dark')}
      {theme === 'system' && (
        <>
          <clipPath id="system-half">
            <path d="M72 0h48v72H48z" />
          </clipPath>
          <g clipPath="url(#system-half)">{half(true)}</g>
        </>
      )}
    </svg>
  )
}
