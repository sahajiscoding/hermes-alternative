import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { DesktopApi, Settings } from '../../shared/types'
import { Button, Confirm, Problem, fieldClass } from '../ui'
import { Row, useCall } from './settings-dialog'
import { Toggle } from './toggle'

export function MemoryPanel({ desktop, settings }: { desktop: DesktopApi; settings: Settings }) {
  const { busy, error, call } = useCall()
  const [draft, setDraft] = useState('')
  const [clearing, setClearing] = useState(false)
  const entries = [...(settings.memory ?? [])].reverse()
  const autoLearn = settings.memoryAutoLearn !== false
  const [embedModel, setEmbedModel] = useState(settings.embeddingModel ?? '')

  return (
    <>
      <Row
        title="Learn automatically"
        detail="After a reply, Hermes asks the model for up to three durable facts about you — preferences, projects, tools — and carries them into future chats. Daemon and fix-loop rounds teach nothing."
      >
        <Toggle
          label="Learn memory automatically"
          checked={autoLearn}
          disabled={busy}
          onChange={(checked) =>
            void call(() => desktop.updateSettings({ memoryAutoLearn: checked ? undefined : false }))
          }
        />
      </Row>

      <Row
        title="Recall by meaning"
        detail="With more than 30 memories, Hermes scores each fact against your latest message (through your provider's embeddings endpoint) and carries only the closest matches — plus your five newest — into the prompt. Turn off to always carry the newest facts."
      >
        <Toggle
          label="Semantic memory recall"
          checked={settings.memorySemantic !== false}
          disabled={busy}
          onChange={(checked) =>
            void call(() => desktop.updateSettings({ memorySemantic: checked ? undefined : false }))
          }
        />
      </Row>

      <Row
        title="Embedding model"
        detail="Optional override for the model that embeds memories and powers semantic search. Leave empty for your provider's default (text-embedding-3-small)."
      >
        <input
          value={embedModel}
          disabled={busy}
          onChange={(event) => setEmbedModel(event.target.value)}
          onBlur={() => void call(() => desktop.updateSettings({ embeddingModel: embedModel.trim() || undefined }))}
          placeholder="text-embedding-3-small"
          aria-label="Embedding model"
          className={fieldClass}
        />
      </Row>

      <Row
        title="Add a fact"
        detail="Something Hermes should remember in every chat, such as “Prefers concise answers”."
      >
        <form
          className="flex shrink-0 items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const text = draft.trim()
            if (!text) return
            setDraft('')
            void call(() => desktop.addMemory(text))
          }}
        >
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Remember that…"
            aria-label="Fact to remember"
            className={`${fieldClass} w-56 sm:w-64`}
          />
          <Button type="submit" kind="primary" className="h-8" disabled={busy || !draft.trim()}>
            Add
          </Button>
        </form>
      </Row>

      {entries.length === 0 ? (
        <p className="py-4 text-sm text-muted">
          Hermes remembers nothing yet. Facts learned from chats or added by hand will appear here — they ride along
          in the system prompt of future chats on this PC, and nowhere else.
        </p>
      ) : (
        <div className="py-2">
          {entries.map((entry) => (
            <div key={entry.id} className="flex items-center gap-3 border-b border-line py-2 last:border-0">
              <p className="min-w-0 flex-1 text-sm">{entry.text}</p>
              <span className="shrink-0 text-xs text-muted">
                {new Date(entry.createdAt).toLocaleDateString()}
              </span>
              <button
                type="button"
                aria-label={`Forget: ${entry.text}`}
                title="Forget this"
                disabled={busy}
                onClick={() => void call(() => desktop.deleteMemory(entry.id))}
                className="shrink-0 rounded-md p-1.5 text-muted hover:bg-hover hover:text-ink disabled:opacity-40"
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {entries.length > 0 && (
        <Row
          title="Forget everything"
          detail="Removes all remembered facts. Lessons a folder taught itself (in its .hermes memory file) are not affected."
        >
          <Button kind="danger" className="h-8 shrink-0" disabled={busy} onClick={() => setClearing(true)}>
            Clear memory
          </Button>
        </Row>
      )}
      {error && <Problem>{error}</Problem>}

      <Confirm
        open={clearing}
        title="Forget everything Hermes remembers?"
        description="Every remembered fact will be removed from future chats."
        action="Clear memory"
        onConfirm={() => void call(() => desktop.clearMemory())}
        onClose={() => setClearing(false)}
      />
    </>
  )
}
