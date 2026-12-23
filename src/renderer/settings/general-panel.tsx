import { useState } from 'react'
import type { DesktopApi, Settings, Theme } from '../../shared/types'
import { cn } from '../lib/utils'
import { Button, Confirm, Problem, fieldClass } from '../ui'
import { Row, useCall } from './settings-dialog'

const THEMES: [Theme, string][] = [
  ['dark', 'Dark'],
  ['light', 'Light'],
  ['system', 'Match Windows'],
]

export function GeneralPanel({ desktop, settings, chats }: { desktop: DesktopApi; settings: Settings; chats: number }) {
  const { busy, error, call } = useCall()
  const [instructions, setInstructions] = useState(settings.instructions)
  const [confirming, setConfirming] = useState(false)
  const changed = instructions !== settings.instructions

  return (
    <>
      <Row title="Theme">
        <div role="radiogroup" aria-label="Theme" className="flex shrink-0 rounded-lg border border-line p-0.5">
          {THEMES.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={settings.theme === id}
              onClick={() => void call(() => desktop.updateSettings({ theme: id }))}
              className={cn('rounded-md px-3 py-1 text-sm text-muted hover:text-ink', settings.theme === id && 'bg-hover font-medium text-ink')}
            >
              {label}
            </button>
          ))}
        </div>
      </Row>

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

      <Row title="Chat history" detail={chats === 0 ? 'There are no chats on this PC.' : `${chats} ${chats === 1 ? 'chat' : 'chats'}, stored on this PC only.`}>
        <Button kind="danger" className="h-8" disabled={chats === 0} onClick={() => setConfirming(true)}>
          Delete all
        </Button>
      </Row>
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
