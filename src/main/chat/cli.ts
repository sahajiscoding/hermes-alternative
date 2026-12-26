import type { ChatMode, Settings } from '../../shared/types.js'
import { PROVIDERS } from './providers.js'

export type CliCommand =
  | { kind: 'run'; prompt: string; folder?: string; mode?: ChatMode }
  | { kind: 'acp'; versionOnly: boolean }
  | { kind: 'status' }
  | { kind: 'version' }
  | { kind: 'help' }
  | null

/**
 * What `acp --version` answers.
 *
 * A bridge that launches Hermes asks this before it will use the binary, and
 * compares it against Hermes Agent releases. This is the oldest one whose ACP
 * dialect this app speaks: every feature behind a later version gate (injected
 * MCP tools, attaching to a gateway instead of ACP) is a code path this app
 * doesn't have, so claiming a newer number would only invite calls that fail.
 */
export const ACP_COMPAT_VERSION = '0.20.0'

const MODES: ChatMode[] = ['standard', 'larp', '67', 'crash-out']

/**
 * Parses the headless CLI form: `hermes run <prompt…> [--folder=<path>] [--mode=<mode>]`.
 * Pure (no Electron), so the main process and the tests share one parser.
 * Returns null when the app should open its window as usual.
 *
 * `hermes acp` (or `--acp`) speaks the Agent Client Protocol on stdin/stdout,
 * which is how the Sesori app — and any other ACP client — drives this one.
 */
export function parseCliArgs(argv: string[]): CliCommand {
  const args = argv.filter((arg) => arg !== '--')
  // Before the plain `--version` check: a bridge asks `acp --version` for the
  // protocol version it should assume, not for the app's own version.
  if (args[0] === 'acp' || args.includes('--acp')) return { kind: 'acp', versionOnly: args.includes('--version') }
  if (args.includes('--version') || args.includes('-v')) return { kind: 'version' }
  // `hermes status`: a bridge probes this for the model label it shows.
  if (args[0] === 'status' || args.includes('--status')) return { kind: 'status' }
  const runAt = args.indexOf('run')
  const headless = args.includes('--cli') || args.includes('--headless')
  if (runAt < 0 && !headless) return null

  const rest = runAt >= 0 ? args.slice(runAt + 1) : args.filter((arg) => arg !== '--cli' && arg !== '--headless')
  let folder: string | undefined
  let mode: ChatMode | undefined
  const words: string[] = []
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (arg.startsWith('--folder=')) folder = arg.slice('--folder='.length)
    else if (arg === '--folder' && rest[i + 1]) folder = rest[++i]
    else if (arg.startsWith('--mode=')) mode = parseMode(arg.slice('--mode='.length))
    else if (arg === '--mode' && rest[i + 1]) mode = parseMode(rest[++i])
    else if (arg === '--help' || arg === '-h') return { kind: 'help' }
    else if (!arg.startsWith('--')) words.push(arg)
  }
  const prompt = words.join(' ').trim()
  if (!prompt) return { kind: 'help' }
  return { kind: 'run', prompt, folder, mode }
}

/**
 * `hermes status`: the few facts a bridge wants before it launches an agent —
 * what it would be talking to, and what would answer.
 */
export function statusReport(version: string, settings: Settings): string {
  const model = settings.model
  const provider = model ? (PROVIDERS.find((entry) => entry.id === model.provider)?.name ?? model.provider) : 'none'
  return [
    `Hermes Alternative ${version}`,
    `provider: ${provider}`,
    `model: ${model ? model.id : 'none'}`,
    `folder: ${settings.workspace ?? 'none'}`,
    `phone: ${settings.phoneAccess ? 'on' : 'off'}`,
  ].join('\n')
}

function parseMode(value: string): ChatMode | undefined {
  const mode = value.trim().toLowerCase()
  return (MODES as string[]).includes(mode) ? (mode as ChatMode) : undefined
}

export const CLI_HELP = `Hermes Alternative — command line

Usage:
  hermes run "<prompt>" [--folder=<path>] [--mode=standard|larp|67|crash-out]
  hermes acp [--version]
  hermes status
  hermes --version

Runs one prompt headlessly with your saved settings and API keys, in a folder
(defaults to the current directory), and prints the reply. With no arguments
the app opens its window as usual.

\`acp\` speaks the Agent Client Protocol over stdin/stdout for another app to
drive, such as the Sesori phone app. \`status\` prints the chosen provider and
model, and \`acp --version\` the protocol version a bridge should assume:

  sesori-bridge --hermes-bin "C:\\Program Files\\Hermes Alternative\\Hermes Alternative.exe"`
