import { ArrowRight } from 'lucide-react'
import type { ProviderId, ProviderState } from '../../shared/types'
import { PROVIDER_HINTS } from '../lib/providers'
import { Stamp } from './stamp'

/** First run. `onConnect` is null on phones, which can't add providers. */
export function Welcome({ providers, onConnect }: { providers: ProviderState[]; onConnect: ((provider: ProviderId) => void) | null }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="m-auto w-full max-w-2xl px-5 py-8 sm:px-6">
        <div className="envelope flex items-start justify-between gap-6 rounded-2xl p-5 shadow-lg shadow-black/10 sm:p-7">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">Connect a model to start chatting</h2>
            <p className="mt-3 max-w-md leading-relaxed text-pretty text-muted">
              {onConnect
                ? 'Your messages go straight to the provider you choose, using your own key. With Ollama, they never leave this PC.'
                : 'Open Settings in Hermes on your PC and add a provider. This page updates by itself.'}
            </p>
          </div>
          <Stamp mode="standard" className="h-20 rotate-3 stamp-shadow sm:h-24" />
        </div>
        {onConnect && (
          <ul className="mt-6 grid gap-x-3 gap-y-1 sm:grid-cols-2">
            {providers.map(({ id, name }) => (
              <li key={id}>
                <button
                  type="button"
                  onClick={() => onConnect(id)}
                  className="group flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-left transition-colors hover:bg-hover"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{name}</span>
                    <span className="block text-sm text-muted">{PROVIDER_HINTS[id]}</span>
                  </span>
                  <ArrowRight className="size-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-blue" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
