import { useState } from 'react'
import { X } from 'lucide-react'
import type { UpdateState } from '../../shared/types'
import type { Client } from '../client'
import { Button } from '../ui'

const SKIPPED = 'hermes-skipped-update'

/** Shown in the sidebar once there is something newer to install. */
export function UpdateCard({ client, update, onDetails, run }: {
  client: Client
  update?: UpdateState
  onDetails: () => void
  run: (action: Promise<unknown>) => Promise<boolean>
}) {
  const [skipped, setSkipped] = useState(() => localStorage.getItem(SKIPPED))
  if (!update?.version || !client.desktop) return null
  const { desktop } = client
  const { phase, version } = update
  if (phase !== 'available' && phase !== 'downloading' && phase !== 'ready') return null
  if (phase === 'available' && skipped === version) return null

  return (
    <div className="mb-1.5 overflow-hidden rounded-xl border border-line bg-surface p-3 pt-0">
      <div aria-hidden className="airmail -mx-3 mb-2.5 h-1" />
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-medium">{phase === 'ready' ? `Version ${version} is ready` : `Version ${version} is out`}</p>
        {phase === 'available' && (
          <button
            type="button"
            aria-label="Hide until the next version"
            title="Hide until the next version"
            onClick={() => {
              localStorage.setItem(SKIPPED, version)
              setSkipped(version)
            }}
            className="text-muted hover:text-ink"
          >
            <X className="size-4" />
          </button>
        )}
      </div>
      {update.error && <p className="mt-1 text-sm text-red">{update.error}</p>}
      {phase === 'downloading' ? (
        <Progress percent={update.percent ?? 0} className="mt-2.5" />
      ) : (
        <div className="mt-2 flex items-center gap-1">
          <UpdateAction update={update} onDownload={() => run(desktop.downloadUpdate())} onInstall={() => run(desktop.installUpdate())} />
          <Button kind="quiet" className="h-8 px-2.5" onClick={onDetails}>
            What’s new
          </Button>
        </div>
      )}
    </div>
  )
}

export function UpdateAction({ update, onDownload, onInstall }: { update: UpdateState; onDownload: () => void; onInstall: () => void }) {
  if (update.phase === 'ready') {
    return (
      <Button kind="primary" className="h-8" onClick={onInstall}>
        Restart to update
      </Button>
    )
  }
  if (update.canInstall) {
    return (
      <Button kind="primary" className="h-8" onClick={onDownload}>
        Download
      </Button>
    )
  }
  return (
    <a
      href={update.releaseUrl}
      target="_blank"
      rel="noreferrer"
      className="inline-flex h-8 items-center rounded-lg bg-blue px-3.5 text-sm font-medium text-on-blue hover:brightness-110"
    >
      Open download page
    </a>
  )
}

export function Progress({ percent, className }: { percent: number; className?: string }) {
  return (
    <div className={className}>
      <div role="progressbar" aria-label="Download" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-hover">
        <div className="airmail h-full animate-stripe bg-surface" style={{ width: `${percent}%` }} />
      </div>
      <p className="mt-1.5 text-xs text-muted tabular-nums">Downloading, {percent}%</p>
    </div>
  )
}
