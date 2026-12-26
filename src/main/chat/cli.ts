import type { ChatMode } from '../../shared/types.js'

export type CliCommand =
  | { kind: 'run'; prompt: string; folder?: string; mode?: ChatMode }
  | { kind: 'version' }
  | { kind: 'help' }
  | null

const MODES: ChatMode[] = ['standard', 'larp', '67', 'crash-out']

/**
 * Parses the headless CLI form: `hermes run <prompt…> [--folder=<path>] [--mode=<mode>]`.
 * Pure (no Electron), so the main process and the tests share one parser.
 * Returns null when the app should open its window as usual.
 */
export function parseCliArgs(argv: string[]): CliCommand {
  const args = argv.filter((arg) => arg !== '--')
  if (args.includes('--version') || args.includes('-v')) return { kind: 'version' }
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

function parseMode(value: string): ChatMode | undefined {
  const mode = value.trim().toLowerCase()
  return (MODES as string[]).includes(mode) ? (mode as ChatMode) : undefined
}

export const CLI_HELP = `Hermes Alternative — command line

Usage:
  hermes run "<prompt>" [--folder=<path>] [--mode=standard|larp|67|crash-out]
  hermes --version

Runs one prompt headlessly with your saved settings and API keys, in a folder
(defaults to the current directory), and prints the reply. With no arguments
the app opens its window as usual.`
