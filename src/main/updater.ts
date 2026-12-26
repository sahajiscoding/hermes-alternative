import type { UpdateState } from '../shared/types.js'

const REPO = 'sahajiscoding/hermes-alternative'
export const RELEASES_URL = `https://github.com/${REPO}/releases/latest`

/** The part that can replace the running app. Only the installed build has one. */
export interface Installer {
  /** Resolves with the version it can install, or null if there is none. */
  check(): Promise<string | null>
  download(onProgress: (percent: number) => void): Promise<void>
  install(): void
}

interface Release {
  tag_name: string
  html_url: string
  body: string | null
}

/**
 * Asks GitHub for the latest release. When this build can update itself the
 * installer takes over from there, otherwise the UI links to the download page.
 */
export class Updater {
  state: UpdateState
  private checking = false

  constructor(
    currentVersion: string,
    private readonly installer: Installer | null,
    private readonly emit: (state: UpdateState) => void,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.state = { phase: 'idle', currentVersion, canInstall: false, releaseUrl: RELEASES_URL }
  }

  /** Background checks stay quiet when they fail. A check the user asked for doesn't. */
  async check({ background = false } = {}): Promise<void> {
    if (this.checking || this.state.phase === 'downloading' || this.state.phase === 'ready') return
    this.checking = true
    try {
      if (!background) this.set({ phase: 'checking', error: undefined })
      await this.look()
    } catch (error) {
      if (!background) this.set({ phase: 'error', error: (error as Error).message })
    } finally {
      this.checking = false
    }
  }

  private async look(): Promise<void> {
    const release = await this.latestRelease()

    const version = release?.tag_name.replace(/^v/, '')
    if (!release || !version || !isNewer(version, this.state.currentVersion)) {
      this.set({ phase: 'current', version: undefined, notes: undefined, error: undefined, checkedAt: Date.now() })
      return
    }

    // A release published without update metadata can still be downloaded by hand.
    const installable = await this.installer?.check().catch((error) => {
      console.error('[updater] This release can’t be installed automatically:', error)
      return null
    })
    this.set({
      phase: 'available',
      version,
      notes: release.body?.trim() || undefined,
      releaseUrl: release.html_url,
      canInstall: installable === version,
      error: undefined,
      checkedAt: Date.now(),
    })
  }

  async download(): Promise<void> {
    if (this.state.phase !== 'available' || !this.state.canInstall || !this.installer) return
    this.set({ phase: 'downloading', percent: 0, error: undefined })
    const report = (percent: number) => {
      const rounded = Math.floor(percent)
      if (this.state.phase === 'downloading' && rounded !== this.state.percent) this.set({ percent: rounded })
    }
    try {
      try {
        await this.installer.download(report)
      } catch {
        // Most drops are transient; restarting once beats failing outright.
        this.set({ percent: 0 })
        await this.installer.download(report)
      }
      this.set({ phase: 'ready', percent: undefined })
    } catch (error) {
      console.error('[updater] Download failed:', error)
      const detail = (error as Error)?.message?.split('\n')[0]?.trim().slice(0, 160)
      this.set({
        phase: 'available',
        percent: undefined,
        error: detail
          ? `The download didn’t finish (${detail}). Try again, or download it manually from the release page.`
          : 'The download didn’t finish. Try again, or download it manually from the release page.',
      })
    }
  }

  install(): void {
    if (this.state.phase === 'ready') this.installer?.install()
  }

  private async latestRelease(): Promise<Release | null> {
    let response: Response
    try {
      response = await this.fetcher(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'Hermes-Alternative' },
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      throw new Error('Couldn’t reach GitHub. Check your connection and try again.')
    }
    if (response.status === 404) return null
    if (response.status === 403 || response.status === 429) {
      throw new Error('GitHub is limiting requests from your network. Try again in an hour.')
    }
    if (!response.ok) throw new Error(`GitHub answered with an error (${response.status}). Try again later.`)
    return (await response.json()) as Release
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch }
    this.emit(this.state)
  }
}

export function isNewer(candidate: string, current: string): boolean {
  const parse = (version: string) => version.split('-')[0].split('.').map((part) => Number.parseInt(part, 10) || 0)
  const [a, b] = [parse(candidate), parse(current)]
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return false
}
