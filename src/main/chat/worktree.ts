import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { ChatError } from './providers.js'

const execFileAsync = promisify(execFile)

/** One daemon worktree: an isolated checkout on its own branch, forked from `base`. */
export interface DaemonWorktreeInfo {
  root: string
  path: string
  branch: string
  base: string
}

async function git(cwd: string, args: string[]): Promise<string> {
  // -c safe.directory=* : a folder owned by another user (or created by a
  // service account) must not make every repository command fail.
  const { stdout } = await execFileAsync('git', ['-c', 'safe.directory=*', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  return stdout
}

function gitError(error: unknown): ChatError {
  const stderr = (error as { stderr?: string })?.stderr?.trim()
  const message = error instanceof Error ? error.message : String(error)
  return new ChatError(stderr ? `git: ${stderr.split('\n')[0]}` : message)
}

/** True when `root` is inside a git working tree. */
export async function isGitRepo(root: string): Promise<boolean> {
  try {
    await git(root, ['rev-parse', '--git-dir'])
    return true
  } catch {
    return false
  }
}

/**
 * Creates (or reuses) a worktree beside the folder, on branch
 * `hermes/daemon-<id8>`, forked from HEAD. The chat then works in the
 * worktree while the real folder stays untouched until a merge.
 */
export async function createDaemonWorktree(root: string, conversationId: string): Promise<DaemonWorktreeInfo> {
  if (!(await isGitRepo(root))) {
    throw new ChatError(`“${path.basename(root)}” is not a git repository, so the daemon cannot use a worktree there.`)
  }
  const short = conversationId.slice(0, 8)
  const branch = `hermes/daemon-${short}`
  const wtPath = path.join(path.dirname(root), `${path.basename(root)}-hermes-${short}`)

  let base: string
  try {
    base = (await git(root, ['rev-parse', 'HEAD'])).trim()
  } catch (error) {
    throw new ChatError(`This repository has no commits yet, so there is nothing for a worktree to fork from. (${gitError(error).message})`)
  }

  try {
    const existing = (await git(root, ['worktree', 'list', '--porcelain'])).trim()
    // git prints forward slashes even on Windows; compare normalized paths.
    const norm = (value: string) => value.replace(/\\/g, '/')
    if (existing.split('\n').some((line) => line === `worktree ${norm(wtPath)}`)) {
      return { root, path: wtPath, branch, base }
    }
    const branches = (await git(root, ['branch', '--list', branch])).trim()
    if (fs.existsSync(wtPath)) fs.rmSync(wtPath, { recursive: true, force: true })
    if (branches) {
      await git(root, ['worktree', 'add', wtPath, branch])
    } else {
      await git(root, ['worktree', 'add', '-b', branch, wtPath, base])
    }
  } catch (error) {
    if (error instanceof ChatError) throw error
    throw gitError(error)
  }
  return { root, path: wtPath, branch, base }
}

/** Everything the worktree has that `base` does not — committed or merely edited. */
export async function daemonWorktreeDiff(info: DaemonWorktreeInfo): Promise<string> {
  try {
    // Intent-to-add so brand-new (still untracked) files appear in the diff too.
    await git(info.path, ['add', '-A', '-N']).catch(() => undefined)
    const diff = await git(info.path, ['diff', info.base])
    return diff.length > 200_000 ? `${diff.slice(0, 200_000)}\n… (diff truncated)` : diff
  } catch (error) {
    throw gitError(error)
  }
}

/** Merges the daemon branch into the original folder's current branch. */
/** Commits whatever the daemon left uncommitted in its worktree. True when it committed. */
export async function commitDaemonWorktree(info: DaemonWorktreeInfo): Promise<boolean> {
  try {
    // The daemon may not have committed: sweep its working tree into the branch first.
    await git(info.path, ['add', '-A']).catch(() => undefined)
    const pending = (await git(info.path, ['status', '--porcelain'])).trim()
    if (!pending) return false
    const message = 'Hermes daemon changes'
    try {
      await git(info.path, ['-c', 'commit.gpgsign=false', 'commit', '-qm', message])
    } catch {
      await git(info.path, [
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=Hermes',
        '-c',
        'user.email=hermes@localhost',
        'commit',
        '-qm',
        message,
      ])
    }
    return true
  } catch (error) {
    throw gitError(error)
  }
}

export async function mergeDaemonWorktree(info: DaemonWorktreeInfo): Promise<string> {
  try {
    await commitDaemonWorktree(info)
    const current = (await git(info.root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
    const out = await git(info.root, ['merge', '--no-ff', '-m', `Hermes daemon: ${info.branch}`, info.branch])
    await removeDaemonWorktree(info)
    return `Merged ${info.branch} into ${current}.\n${out.trim()}`
  } catch (error) {
    throw gitError(error)
  }
}

/** Removes the worktree checkout and its branch. Unmerged work is lost. */
export async function removeDaemonWorktree(info: DaemonWorktreeInfo): Promise<void> {
  try {
    await git(info.root, ['worktree', 'remove', '--force', info.path])
  } catch {
    // Already gone, or never registered; the folder delete below still applies.
  }
  try {
    fs.rmSync(info.path, { recursive: true, force: true })
  } catch {
    // Best effort.
  }
  try {
    await git(info.root, ['branch', '-D', info.branch])
  } catch {
    // Branch may already be merged/deleted. Fine.
  }
}

/** Pushes the daemon branch to origin and sets its upstream. */
export async function pushDaemonBranch(info: DaemonWorktreeInfo): Promise<void> {
  try {
    await git(info.path, ['push', '-u', 'origin', info.branch])
  } catch (error) {
    throw gitError(error)
  }
}

/** Opens a GitHub pull request for the daemon branch via the gh CLI. Resolves with its URL. */
export async function openDaemonPullRequest(info: DaemonWorktreeInfo, goal: string): Promise<string> {
  const stat = (await git(info.path, ['diff', '--stat', `${info.base}...HEAD`])).trim()
  const title = `Hermes daemon: ${goal}`.slice(0, 200)
  const body = [
    'Opened by Hermes from a daemon worktree.',
    '',
    `Goal: ${goal}`,
    '',
    stat ? `Changes:\n\n\`\`\`\n${stat}\n\`\`\`` : 'No committed changes on the branch yet.',
  ].join('\n')
  let url: string
  try {
    const { stdout } = await execFileAsync(
      'gh',
      ['pr', 'create', '--title', title, '--body', body, '--head', info.branch],
      { cwd: info.path, encoding: 'utf8' },
    )
    url = stdout
  } catch (error) {
    const code = (error as { code?: string })?.code
    if (code === 'ENOENT') {
      throw new ChatError(
        'The GitHub CLI (gh) was not found. Install it from cli.github.com, run `gh auth login`, then try again.',
      )
    }
    throw gitError(error)
  }
  const lines = url.trim().split('\n').filter(Boolean)
  return lines.at(-1) ?? url.trim()
}
