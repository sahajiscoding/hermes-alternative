import type { ReactNode } from 'react'
import type { ChatMode } from '../../shared/types'
import { MODES } from '../lib/models'
import { Stamp } from './stamp'

/** An empty chat: the envelope to write on, and the stamps that decide how it gets answered. */
export function NewChat({ model, mode, composer, onMode }: {
  model: string | null
  mode: ChatMode
  composer: ReactNode
  onMode: (mode: ChatMode) => void
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="m-auto w-full max-w-3xl px-4 py-8 sm:px-6">
        <h2 className="mb-5 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
          {model ? `Write to ${model}` : 'Choose a model to write to'}
        </h2>
        {composer}
        <fieldset className="mt-7">
          <legend className="mb-2 text-sm text-muted">Pick a stamp to set how it answers</legend>
          <div className="-mx-2 grid grid-cols-2 gap-1 sm:grid-cols-4">
            {MODES.map(({ id, name, summary }) => (
              <label
                key={id}
                className="group flex cursor-pointer gap-3 rounded-xl p-2.5 transition-colors hover:bg-hover/50 has-checked:bg-hover has-focus-visible:outline-2 has-focus-visible:outline-blue sm:flex-col"
              >
                <input type="radio" name="mode" value={id} checked={id === mode} onChange={() => onMode(id)} className="sr-only" />
                <Stamp mode={id} className="h-14 self-start stamp-shadow transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:-rotate-2 sm:h-20" />
                <span className="min-w-0 text-sm">
                  <span className="block font-medium">{name}</span>
                  <span className="mt-0.5 block text-pretty text-muted">{summary}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
    </div>
  )
}
