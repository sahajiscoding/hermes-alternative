import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import type { DesktopApi, ProviderId, ProviderState } from '../../shared/types'
import { PROVIDER_HINTS } from '../lib/providers'
import { Button, Problem, fieldClass } from '../ui'
import { useCall } from './settings-dialog'

interface Props {
  desktop: DesktopApi
  providers: ProviderState[]
  connecting: ProviderId | null
  onConnected: () => void
}

export function ModelsPanel({ desktop, providers, connecting, onConnected }: Props) {
  const [editing, setEditing] = useState<ProviderId | null>(connecting)
  const list = (entries: ProviderState[]) => (
    <ul className="divide-y divide-line rounded-xl border border-line">
      {entries.map((provider) => (
        <li key={provider.id} className="px-4 py-3">
          <Provider
            desktop={desktop}
            provider={provider}
            editing={editing === provider.id}
            onEdit={(open) => setEditing(open ? provider.id : null)}
            onConnected={onConnected}
          />
        </li>
      ))}
    </ul>
  )
  const connected = providers.filter((provider) => provider.connected)
  const others = providers.filter((provider) => !provider.connected)

  return (
    <div className="space-y-5">
      {connected.length > 0 && list(connected)}
      <p className="text-sm leading-relaxed text-pretty text-muted">
        Keys are encrypted with your Windows account and stay on this PC. Messages go straight from here to the provider,
        which may charge you for them.
      </p>
      {others.length > 0 && list(others)}
    </div>
  )
}

function Provider({ desktop, provider, editing, onEdit, onConnected }: {
  desktop: DesktopApi
  provider: ProviderState
  editing: boolean
  onEdit: (open: boolean) => void
  onConnected: () => void
}) {
  const refresh = useCall()
  const { name, connected, keyHint, baseUrl, models, error } = provider
  const details = [
    baseUrl,
    keyHint && `key ending in ${keyHint}`,
    models.length > 0 && `${models.length} ${models.length === 1 ? 'model' : 'models'}`,
  ].filter(Boolean)

  return (
    <>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 font-medium">
            {name}
            {connected && !error && <Check aria-label="Connected" className="size-4 text-blue" />}
          </p>
          <p className="truncate text-sm text-muted">{connected ? details.join(', ') : PROVIDER_HINTS[provider.id]}</p>
        </div>
        {!editing &&
          (connected ? (
            <>
              <Button kind="quiet" className="h-8" onClick={() => void refresh.call(() => desktop.removeCredentials(provider.id))}>
                Disconnect
              </Button>
              <Button className="h-8" onClick={() => onEdit(true)}>
                Change
              </Button>
            </>
          ) : (
            <Button className="h-8" onClick={() => onEdit(true)}>
              Connect
            </Button>
          ))}
      </div>
      {error && !editing && (
        <Problem className="mt-2">
          <p>{error}</p>
          <Button className="mt-2 h-8" disabled={refresh.busy} onClick={() => void refresh.call(() => desktop.refreshModels(provider.id))}>
            {refresh.busy ? 'Checking…' : 'Check again'}
          </Button>
        </Problem>
      )}
      {editing && (
        <CredentialsForm
          desktop={desktop}
          provider={provider}
          onCancel={() => onEdit(false)}
          onConnected={() => {
            onEdit(false)
            onConnected()
          }}
        />
      )}
    </>
  )
}

const ADDRESS_HINT: Partial<Record<ProviderState['id'], string>> = {
  ollama: 'http://127.0.0.1:11434',
  custom: 'http://127.0.0.1:1234/v1',
}

function CredentialsForm({ desktop, provider, onCancel, onConnected }: {
  desktop: DesktopApi
  provider: ProviderState
  onCancel: () => void
  onConnected: () => void
}) {
  const id = useId()
  const { busy, error, call } = useCall()
  const [key, setKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? '')
  const needsUrl = provider.needs !== 'key'
  const needsKey = provider.needs !== 'url'
  const form = useRef<HTMLFormElement>(null)
  // Focusing the field only brings the field into view, not the buttons under it.
  useLayoutEffect(() => {
    form.current!.scrollIntoView({ block: 'nearest' })
  }, [])

  return (
    <form
      ref={form}
      className="mt-3 scroll-mb-4 space-y-3"
      onSubmit={async (event) => {
        event.preventDefault()
        if (await call(() => desktop.saveCredentials(provider.id, { key, baseUrl }))) onConnected()
      }}
    >
      {needsUrl && (
        <div>
          <label htmlFor={`${id}-url`} className="mb-1 block text-sm">
            Server address
          </label>
          <input
            id={`${id}-url`}
            autoFocus
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder={ADDRESS_HINT[provider.id]}
            spellCheck={false}
            className={`${fieldClass} font-mono`}
          />
          {provider.id === 'custom' && (
            <p className="mt-1 text-sm text-muted">Works with LM Studio, vLLM, llama.cpp and other servers that offer an OpenAI-style API.</p>
          )}
        </div>
      )}
      {needsKey && (
        <div>
          <label htmlFor={`${id}-key`} className="mb-1 block text-sm">
            API key{provider.needs === 'url-and-key' && <span className="text-muted"> (if the server asks for one)</span>}
          </label>
          <input
            id={`${id}-key`}
            type="password"
            autoFocus={!needsUrl}
            autoComplete="off"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            placeholder={provider.keyHint && `Replaces the key ending in ${provider.keyHint}`}
            className={`${fieldClass} font-mono`}
          />
        </div>
      )}
      {error && <Problem>{error}</Problem>}
      <div className="flex items-center gap-2">
        {provider.keyUrl && (
          <a href={provider.keyUrl} target="_blank" rel="noreferrer" className="mr-auto text-sm text-blue underline underline-offset-2">
            {provider.id === 'ollama' ? 'Download Ollama' : `Get a key from ${provider.name}`}
          </a>
        )}
        <Button className="ml-auto h-8" onClick={onCancel}>
          Cancel
        </Button>
        <Button kind="primary" type="submit" className="h-8" disabled={busy}>
          {busy ? 'Checking…' : 'Connect'}
        </Button>
      </div>
    </form>
  )
}
