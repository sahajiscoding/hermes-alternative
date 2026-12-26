import type { DesktopApi, UpdateState } from '../../shared/types'
import { Markdown } from '../chat/markdown'
import { Progress, UpdateAction } from '../chat/update-card'
import { Button, Problem } from '../ui'
import { Row, useCall } from './settings-dialog'
import { Toggle } from './toggle'

export function UpdatesPanel({ desktop, update, automatic }: { desktop: DesktopApi; update: UpdateState; automatic: boolean }) {
  const { error, call } = useCall()
  const { phase, version, currentVersion, notes, checkedAt } = update
  const newer = phase === 'available' || phase === 'downloading' || phase === 'ready'
  const checked = checkedAt && new Date(checkedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

  const status =
    phase === 'checking'
      ? 'Checking for updates…'
      : phase === 'current'
        ? `This is the newest version. Checked ${checked}.`
        : phase === 'ready'
          ? `Version ${version} is downloaded. It installs when you restart Hermes.`
          : newer
            ? `Version ${version} is available.`
            : 'Not checked yet.'

  return (
    <>
      <Row title={`Hermes ${currentVersion}`} detail={phase === 'error' ? undefined : <p role="status">{status}</p>}>
        {newer ? (
          phase !== 'downloading' && (
            <UpdateAction
              update={update}
              onDownload={() => void call(() => desktop.downloadUpdate())}
              onInstall={() => void call(() => desktop.installUpdate())}
            />
          )
        ) : (
          <Button className="h-8" disabled={phase === 'checking'} onClick={() => void call(() => desktop.checkForUpdates())}>
            Check now
          </Button>
        )}
      </Row>
      {(error || update.error) && <Problem className="mt-4">{error ?? update.error}</Problem>}
      {phase === 'downloading' && <Progress percent={update.percent ?? 0} className="py-4" />}
      {phase === 'available' && !update.canInstall && (
        <p className="py-4 text-sm leading-relaxed text-muted">
          This copy can’t update itself. Download the new version, close Hermes, then run the new file. Your chats and keys
          stay where they are.
        </p>
      )}
      {phase === 'available' && update.canInstall && update.error && (
        <p className="py-4 text-sm leading-relaxed text-muted">
          Still stuck?{' '}
          <a
            href={update.releaseUrl}
            target="_blank"
            rel="noreferrer"
            className="text-blue underline underline-offset-4 hover:brightness-110"
          >
            Download Hermes {version} from the release page
          </a>{' '}
          instead — quit Hermes, run the new file, and your chats and keys stay put.
        </p>
      )}
      <Row title="Check automatically" detail="When Hermes starts, and every four hours while it’s open.">
        <Toggle
          label="Check automatically"
          checked={automatic}
          onChange={(autoCheckUpdates) => void call(() => desktop.updateSettings({ autoCheckUpdates }))}
        />
      </Row>
      {newer && notes && (
        <section className="py-4">
          <h3 className="mb-2 font-medium">What’s new in {version}</h3>
          <div className="text-sm">
            <Markdown text={notes} />
          </div>
        </section>
      )}
    </>
  )
}
