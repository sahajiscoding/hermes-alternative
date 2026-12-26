import { useEffect, useState } from 'react'
import type { DesktopApi, UsageStats } from '../../shared/types'
import { formatCost } from '../../shared/pricing'
import { Problem } from '../ui'

/** Lifetime token usage and estimated spend, from what providers reported per reply. */
export function UsagePanel({
  desktop,
  onOpenChat,
}: {
  desktop: DesktopApi
  onOpenChat?: (id: string) => void
}) {
  const [stats, setStats] = useState<UsageStats | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    desktop
      .getUsageStats()
      .then((fresh) => {
        if (live) setStats(fresh)
      })
      .catch((reason: unknown) => {
        if (live) setError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      live = false
    }
  }, [desktop])

  if (error) return <Problem>{error}</Problem>
  if (!stats) return <p className="text-sm text-muted">Counting tokens…</p>

  const maxDay = Math.max(...stats.byDay.map((day) => day.costUsd), 0.000001)
  const tokens = (count: number) => count.toLocaleString()

  return (
    <>
      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="usage-total">
          Estimated spend, all chats
        </p>
        <p className="mt-1 text-sm text-muted">
          From the token counts your providers reported, at the built-in (or your overridden) prices. Estimates, not
          invoices.
        </p>
        <div className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
          <p className="text-2xl font-semibold">{formatCost(stats.totalCostUsd)}</p>
          <p className="text-sm text-muted">
            {tokens(stats.replies)} replies · {tokens(stats.totalInputTokens)} input + {tokens(stats.totalOutputTokens)}{' '}
            output tokens
            {stats.unpricedReplies > 0 &&
              ` · ${stats.unpricedReplies} ${stats.unpricedReplies === 1 ? 'reply has' : 'replies have'} no known price`}
          </p>
        </div>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="usage-days">
          Last 30 days
        </p>
        <div className="mt-3 flex h-24 items-end gap-[3px]" role="img" aria-label="Estimated daily spend for the last 30 days">
          {stats.byDay.map((day) => (
            <div
              key={day.day}
              title={`${day.day}: ${formatCost(day.costUsd)} · ${day.replies} replies`}
              className="min-w-0 flex-1 rounded-t bg-blue/70"
              style={{ height: `${Math.max((day.costUsd / maxDay) * 100, day.replies ? 4 : 1.5)}%` }}
            />
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs text-muted">
          <span>{stats.byDay[0]?.day}</span>
          <span>today</span>
        </div>
      </div>

      <div className="border-b border-line pt-1 pb-5">
        <p className="font-medium" id="usage-models">
          By model
        </p>
        {stats.byModel.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No usage recorded yet.</p>
        ) : (
          <ul className="mt-2 space-y-1.5 text-sm">
            {stats.byModel.map((row) => (
              <li key={`${row.provider}:${row.modelId}`} className="flex items-baseline gap-3">
                <span className="min-w-0 flex-1 truncate font-mono text-[13px]">
                  {row.provider}/{row.modelId}
                </span>
                <span className="shrink-0 text-xs text-muted">
                  {tokens(row.replies)} · {tokens(row.inputTokens + row.outputTokens)} tok
                </span>
                <span className="w-20 shrink-0 text-right">{row.costUsd !== undefined ? formatCost(row.costUsd) : 'unpriced'}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {stats.topConversations.length > 0 && (
        <div className="pt-1">
          <p className="font-medium" id="usage-chats">
            Costliest chats
          </p>
          <ul className="mt-2 space-y-1.5 text-sm">
            {stats.topConversations.map((chat) => (
              <li key={chat.id} className="flex items-baseline gap-3">
                <button
                  type="button"
                  onClick={() => onOpenChat?.(chat.id)}
                  className="min-w-0 flex-1 truncate text-left hover:underline"
                >
                  {chat.title}
                </button>
                <span className="shrink-0 text-xs text-muted">{tokens(chat.replies)} replies</span>
                <span className="w-20 shrink-0 text-right">{formatCost(chat.costUsd)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
