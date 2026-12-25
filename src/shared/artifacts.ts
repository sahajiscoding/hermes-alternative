import type { ArtifactFile } from './types.js'

export type { ArtifactFile }

const EXTENSIONS: Record<string, string> = {
  ts: 'ts',
  tsx: 'tsx',
  typescript: 'ts',
  js: 'js',
  javascript: 'js',
  jsx: 'jsx',
  py: 'py',
  python: 'py',
  html: 'html',
  css: 'css',
  json: 'json',
  md: 'md',
  markdown: 'md',
  sh: 'sh',
  bash: 'sh',
  yml: 'yml',
  yaml: 'yaml',
  txt: 'txt',
  text: 'txt',
}

/**
 * Pulls the files out of a reply. A model with no folder writes its work as
 * fenced blocks with the file’s path in the info string (```ts src/app.ts);
 * a heading just above the block that looks like a path works too. Blocks
 * with neither get a `file-N` name the user can rename before saving.
 */
export function extractArtifacts(markdown: string): ArtifactFile[] {
  const files: ArtifactFile[] = []
  let unnamed = 0
  const fence = /```([^\n`]*)\n([\s\S]*?)(?:\n```|`{3,})/g
  let cursor = 0
  for (const match of markdown.matchAll(fence)) {
    const [, info, body] = match
    const content = body.endsWith('\n') || body === '' ? body : `${body}\n`
    if (!content.trim()) continue
    const tokens = info.trim().split(/\s+/).filter(Boolean)
    const named = tokens.map(clean).find(looksLikePath)
    const heading = match.index !== undefined ? headingPath(markdown.slice(cursor, match.index)) : undefined
    if (match.index !== undefined) cursor = match.index + match[0].length
    const language = tokens.map(clean).find((token) => /^[a-z0-9+#-]+$/i.test(token) && !looksLikePath(token)) ?? ''
    const path =
      named ??
      heading ??
      `file-${++unnamed}.${EXTENSIONS[language.toLowerCase()] ?? (/^[a-z0-9]+$/i.test(language) ? language.toLowerCase() : 'txt')}`
    files.push({ path: path.replace(/\\/g, '/'), content })
  }
  return files
}

/** The last heading above a block, when it is a single path-like word. */
function headingPath(before: string): string | undefined {
  let found: string | undefined
  for (const match of before.matchAll(/^#{1,6}\s+(\S+)\s*$/gm)) {
    const token = clean(match[1])
    if (looksLikePath(token)) found = token
  }
  return found
}

/** Strips the quotes and backticks models love to wrap paths in. */
function clean(token: string): string {
  return token.replace(/^["'`]+|["'`]+$/g, '').replace(/^\.\//, '')
}

/** A word that reads as a file path: it carries an extension, like “src/app.ts”. */
function looksLikePath(token: string): boolean {
  return /\.[a-z0-9]{1,10}$/i.test(token)
}
