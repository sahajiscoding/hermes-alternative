import { useEffect, useRef, useState } from 'react'
import { desktopClient } from '../client'

/**
 * The summoned quick-prompt window (…?quick=1, opened by the global hotkey):
 * one line in, one new chat out, then the window closes itself.
 */
export default function QuickPrompt() {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const client = window.hermes ? desktopClient(window.hermes) : null

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const submit = async () => {
    const prompt = text.trim()
    if (!prompt || !client || busy) return
    setBusy(true)
    setError(null)
    try {
      const app = await client.getState()
      const model = app.settings.model
      if (!model) throw new Error('Pick a model first — open Hermes, then Settings → Models.')
      await client.send({ text: prompt, model, mode: app.settings.mode })
      window.close()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      setBusy(false)
      inputRef.current?.focus()
    }
  }

  return (
    <div className="flex h-screen flex-col bg-ground px-5 pt-5 pb-3 text-ink select-none">
      <input
        ref={inputRef}
        value={text}
        disabled={!client || busy}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void submit()
          if (event.key === 'Escape') window.close()
        }}
        placeholder={busy ? 'Sending…' : 'Ask Hermes anything…'}
        className="w-full bg-transparent text-lg outline-none placeholder:text-muted disabled:opacity-60"
      />
      {error ? (
        <p className="mt-2 text-sm text-red">{error}</p>
      ) : (
        <p className="mt-auto text-xs text-muted">
          {client
            ? 'Enter sends as a new chat · Esc dismisses · the reply arrives in Hermes'
            : 'This window needs the Hermes desktop app behind it.'}
        </p>
      )}
    </div>
  )
}
