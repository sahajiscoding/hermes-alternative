import { useEffect, useState } from 'react'
import icon from './assets/icon.svg'
import dark from './assets/app-dark.png'
import light from './assets/app-light.png'
import usageShot from './assets/usage.png'

const REPO = 'sahajiscoding/hermes-alternative'
const REPO_URL = `https://github.com/${REPO}`

interface Download {
  url: string
  size: string
}

interface Release {
  version: string
  installer?: Download
  portable?: Download
}

/** File names contain the version, so ask GitHub which ones are current. */
async function latestRelease(): Promise<Release> {
  const response = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`)
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
  const { tag_name, assets } = (await response.json()) as {
    tag_name: string
    assets: { name: string; browser_download_url: string; size: number }[]
  }
  const find = (matches: (name: string) => boolean): Download | undefined => {
    const asset = assets.find(({ name }) => name.endsWith('.exe') && matches(name))
    return asset && { url: asset.browser_download_url, size: `${Math.round(asset.size / 1_000_000)} MB` }
  }
  return {
    version: tag_name.replace(/^v/, ''),
    installer: find((name) => /setup/i.test(name)),
    portable: find((name) => !/setup/i.test(name)),
  }
}

const FACTS = [
  ['Your keys, your models', 'Works with Anthropic, OpenAI, Google Gemini, Groq, OpenRouter, DeepSeek, Mistral, xAI, Cerebras and Kimi, plus any server with an OpenAI-style API.'],
  ['Or nothing leaves your PC', 'Connect Ollama and the model runs on your own machine, offline if you like.'],
  ['Chats stay with you', 'Conversations are saved on your PC and keys are encrypted by Windows. There is no account and no telemetry.'],
  ['Four ways to answer', 'Standard replies, design rules against generic pages, a six-angle review, or a mode that tries to break your work.'],
  ['It can work on your code', 'Give a chat a folder and the model reads it, proposes changes you approve one at a time, and runs commands — builds, tests, installs. Every change can be undone — one file, or a whole reply at once — and when a change has several parts, untick the hunks you decline so only the rest is applied. No folder picked? It builds first and asks where to save it.'],
  ['It learns your folders', 'Lessons and reusable skills are saved inside the folder, so the next chat starts out knowing what the last one figured out.'],
  ['It keeps working while you don’t', 'Daemon agents take a goal and keep going in the background, round by round, until the work is done. Let them work in an isolated git worktree and merge when you are happy, cap what they may spend, and close the window — Hermes can hide to the tray and carry on without you.'],
  ['Big jobs fan out', 'The orchestrator splits a broad goal into subtasks, sends read-only helpers to explore them in parallel, and weaves their reports into one answer. One approval covers the whole run.'],
  ['A safety net for flaky providers', 'Fallback models take over a reply when the chosen provider is down or rate-limited, and the Usage dashboard shows what everything cost — per model, per day, per chat.'],
  ['It can run itself', 'Scheduled tasks fire on a cron, when a folder changes, or from a webhook your other tools can call — and a morning brief gathers the night’s runs into one chat. Summon a quick prompt from anywhere in Windows with a global hotkey, or jump around the app with Ctrl+K.'],
  ['Pick it up on your phone', 'Scan a code on the same Wi-Fi and carry on from the sofa — including answering the agent’s permission prompts, if you allow it. Off until you turn it on.'],
  ['Updates itself', 'The installed app checks for new versions and installs them when you say so.'],
]

export default function LandingPage() {
  const [release, setRelease] = useState<Release | null>(null)
  useEffect(() => {
    // Without an answer, the buttons still lead to the release page.
    latestRelease().then(setRelease, () => {})
  }, [])

  const fallback = `${REPO_URL}/releases/latest`
  return (
    <div className="min-h-dvh">
      <div aria-hidden className="airmail h-2" />
      <header className="mx-auto flex max-w-6xl items-center gap-3 px-5 py-5 sm:px-8">
        <img src={icon} alt="" className="size-9" />
        <span className="text-lg font-semibold">Hermes Alternative</span>
        <a href={REPO_URL} className="ml-auto text-muted underline-offset-4 hover:text-ink hover:underline">
          Source code
        </a>
      </header>

      <main className="mx-auto max-w-6xl px-5 pb-20 sm:px-8">
        <section className="pt-10 sm:pt-16">
          <h1 className="max-w-2xl text-4xl leading-[1.1] font-semibold tracking-tight text-balance sm:text-5xl">
            AI chat for Windows that runs on your own keys
          </h1>
          <p className="mt-5 max-w-xl text-lg leading-relaxed text-pretty text-muted">
            Talk to the model you want, pay the provider directly, and keep your conversations on your PC.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <a href={release?.installer?.url ?? fallback} className="rounded-lg bg-blue px-5 py-3 font-medium text-on-blue hover:brightness-110">
              Download for Windows
            </a>
            <a href={release?.portable?.url ?? fallback} className="rounded-lg border border-line px-5 py-3 font-medium hover:bg-hover">
              Portable version
            </a>
          </div>
          <p className="mt-3 min-h-6 text-sm text-muted">
            {release && `Version ${release.version}${release.installer ? `, ${release.installer.size}` : ''}. `}
            Windows 10 or 11, 64-bit. Free and open source.
          </p>
        </section>

        <picture>
          <source srcSet={dark} media="(prefers-color-scheme: dark)" />
          <img
            src={light}
            alt="A chat in Hermes: a daemon agent fixing a test suite, with an orchestrated investigation and a background round counter"
            width={2800}
            height={1760}
            className="mt-12 h-auto w-full rounded-xl border border-line shadow-2xl shadow-black/15"
          />
        </picture>

        <section aria-label="Features" className="mt-20">
          <dl className="grid gap-x-14 border-t border-line md:grid-cols-2">
            {FACTS.map(([title, text]) => (
              <div key={title} className="border-b border-line py-5">
                <dt className="font-semibold">{title}</dt>
                <dd className="mt-1 leading-relaxed text-pretty text-muted">{text}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="mt-16">
          <h2 className="text-xl font-semibold">Know what everything costs</h2>
          <p className="mt-2 max-w-2xl leading-relaxed text-muted">
            Every reply carries the token counts your provider reported; Hermes turns them into estimated spend — by
            model, by day and by chat — so a daemon left running all night never surprises you.
          </p>
          <img
            src={usageShot}
            alt="Hermes Usage dashboard: total estimated spend, a 30-day chart, spend by model, and costliest chats"
            width={2800}
            height={1760}
            className="mt-6 h-auto w-full rounded-xl border border-line shadow-2xl shadow-black/10"
          />
        </section>

        <section className="mt-14 max-w-2xl">
          <h2 className="text-xl font-semibold">Windows may warn you the first time</h2>
          <p className="mt-2 leading-relaxed text-muted">
            The app isn’t signed with a paid certificate, so SmartScreen can say it protected your PC. Choose “More info”, then
            “Run anyway”. If you’d rather not, you can{' '}
            <a href={`${REPO_URL}#build-it-yourself`} className="text-blue underline underline-offset-2">
              build it from source
            </a>
            .
          </p>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap gap-x-6 gap-y-2 px-5 py-6 text-sm text-muted sm:px-8">
          <a href={`${REPO_URL}/releases`} className="hover:text-ink">All releases</a>
          <a href={`${REPO_URL}/issues`} className="hover:text-ink">Report a problem</a>
          <a href={`${REPO_URL}/blob/main/LICENSE`} className="hover:text-ink">MIT License</a>
        </div>
      </footer>
    </div>
  )
}
