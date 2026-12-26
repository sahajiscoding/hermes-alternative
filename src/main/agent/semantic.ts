import fs from 'node:fs'
import path from 'node:path'
import { ChatError } from '../chat/providers.js'

/**
 * Meaning-based search over the chat's folder. Files are chunked, embedded
 * through the connected provider's embeddings endpoint, and cached under
 * `.hermes/semantic-index.json` (keyed by each file's size + mtime, so
 * unchanged files are never re-embedded). Queries return the closest
 * chunks with their file and line — the model then reads the exact lines
 * with read_file. Plain `search_files` stays the tool for exact strings.
 */
export type Embedder = (texts: string[]) => Promise<number[][]>

interface Chunk {
  file: string
  startLine: number
  text: string
  vector: number[]
}

interface IndexFile {
  size: number
  mtime: number
  chunks: Omit<Chunk, 'file'>[]
}

const INDEX_NAME = 'semantic-index.json'
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-electron', '.next', 'build', 'target'])
const READABLE = /\.(md|txt|ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|c|cpp|h|hpp|cs|json|yaml|yml|toml|html|css|scss|sh|ps1|sql|vue|svelte)$/i
const MAX_FILE_BYTES = 200_000
const MAX_FILES = 400
const CHUNK_LINES = 40
const EMBED_BATCH = 20

export async function semanticSearch(
  root: string,
  query: string,
  embed: Embedder,
  limit = 8,
): Promise<string> {
  const wanted = query.trim()
  if (!wanted) throw new ChatError('semantic_search needs a “query”.')
  const cacheDir = path.join(root, '.hermes')
  const indexPath = path.join(cacheDir, INDEX_NAME)
  const index = readIndex(indexPath)

  const files = collectFiles(root)
  const chunks: Chunk[] = []
  let rebuilt = 0
  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join('/')
    const stat = fs.statSync(file)
    const cached = index[rel]
    if (cached && cached.size === stat.size && cached.mtime === Math.trunc(stat.mtimeMs)) {
      for (const chunk of cached.chunks) chunks.push({ ...chunk, file: rel })
      continue
    }
    const pieces = chunkFile(file, rel)
    if (pieces.length) {
      for (let at = 0; at < pieces.length; at += EMBED_BATCH) {
        const batch = pieces.slice(at, at + EMBED_BATCH)
        const vectors = await embed(batch.map((piece) => piece.text))
        batch.forEach((piece, offset) => {
          piece.vector = vectors[offset] ?? []
        })
      }
      index[rel] = {
        size: stat.size,
        mtime: Math.trunc(stat.mtimeMs),
        chunks: pieces.map(({ startLine, text, vector }) => ({ startLine, text, vector })),
      }
      rebuilt++
      for (const piece of pieces) chunks.push({ ...piece, file: rel })
    } else {
      delete index[rel]
    }
  }
  // Forget files that are gone, so the cache cannot grow forever.
  const present = new Set(files.map((file) => path.relative(root, file).split(path.sep).join('/')))
  for (const rel of Object.keys(index)) if (!present.has(rel)) delete index[rel]
  try {
    fs.mkdirSync(cacheDir, { recursive: true })
    fs.writeFileSync(indexPath, JSON.stringify(index))
  } catch {
    // A read-only folder still gets answers; it just re-embeds next time.
  }

  if (!chunks.length) {
    return `No readable text files were found in this folder for semantic search (looked for source, docs and config files). Use list_files and search_files instead.`
  }
  const [queryVector] = await embed([wanted])
  const scored = chunks
    .map((chunk) => ({ chunk, score: cosine(queryVector ?? [], chunk.vector) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(20, Math.trunc(limit) || 8)))

  const body = scored
    .map(
      ({ chunk, score }) =>
        `${chunk.file}:${chunk.startLine} (match ${(score * 100).toFixed(0)}%)\n${chunk.text.trim()}`,
    )
    .join('\n\n')
  return `Semantic matches for “${wanted}” (${chunks.length} chunks searched${rebuilt ? `, ${rebuilt} file${rebuilt === 1 ? '' : 's'} newly indexed` : ''}). Read the exact lines with read_file:\n\n${body}`.slice(0, 24_000)
}

function readIndex(indexPath: string): Record<string, IndexFile> {
  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as Record<string, IndexFile>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function collectFiles(root: string): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (found.length >= MAX_FILES) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && entry.name !== '.hermes') walk(full)
      } else if (entry.isFile() && READABLE.test(entry.name)) {
        try {
          if (fs.statSync(full).size <= MAX_FILE_BYTES) found.push(full)
        } catch {
          // Vanished between listing and stat — not worth a fuss.
        }
      }
    }
  }
  walk(root)
  return found
}

function chunkFile(file: string, rel: string): Chunk[] {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return []
  }
  if (!text.trim()) return []
  const lines = text.split('\n')
  const chunks: Chunk[] = []
  for (let at = 0; at < lines.length; at += CHUNK_LINES) {
    const piece = lines.slice(at, at + CHUNK_LINES).join('\n')
    if (piece.trim()) chunks.push({ file: rel, startLine: at + 1, text: piece, vector: [] })
  }
  return chunks
}

export function cosine(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  if (!normA || !normB) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}
