/**
 * Likely-secret detection for text that is about to leave the PC — tool
 * results on their way back to a model, attachments, chat exports.
 * Heuristic only: it recognises the shapes keys and tokens usually have
 * (sk-…, ghp_…, AKIA…, JWTs, PEM blocks, `password = …` assignments) and
 * replaces them with a marker. Prose like “the password field” is not
 * flagged: assignments need an explicit `:` or `=` next to the name.
 */
export interface SecretHit {
  type: string
  count: number
}

const PATTERNS: { type: string; pattern: RegExp }[] = [
  { type: 'private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { type: 'GitHub token', pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{16,}\b|\bgithub_pat_[A-Za-z0-9_]{16,}\b/g },
  { type: 'Anthropic key', pattern: /\bsk-ant-[A-Za-z0-9_-]{10,}\b/g },
  { type: 'OpenAI key', pattern: /\bsk-(?!ant-)[A-Za-z0-9_-]{16,}\b/g },
  { type: 'AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { type: 'Google API key', pattern: /\bAIza[A-Za-z0-9_-]{20,}\b/g },
  { type: 'Slack token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { type: 'JWT', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g },
  { type: 'bearer token', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi },
  { type: 'password', pattern: /\b(?:password|passwd|pwd)\s*[:=]\s*[^\s,;]+/gi },
  {
    type: 'secret assignment',
    pattern: /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key)\s*[:=]\s*[^\s,;]+/gi,
  },
]

/** What kinds of likely secrets `text` contains, counted per kind. */
export function scanSecrets(text: string): SecretHit[] {
  const hits: SecretHit[] = []
  for (const { type, pattern } of PATTERNS) {
    pattern.lastIndex = 0
    const found = text.match(pattern)
    if (found) hits.push({ type, count: found.length })
  }
  return hits
}

/** `text` with every likely secret replaced by a `[redacted:<kind>]` marker. */
export function redactSecrets(text: string): string {
  let out = text
  for (const { type, pattern } of PATTERNS) {
    pattern.lastIndex = 0
    out = out.replace(pattern, `[redacted:${type}]`)
  }
  return out
}

/** A one-line human summary of what redaction removed, or null when clean. */
export function secretSummary(text: string): string | null {
  const hits = scanSecrets(text)
  if (!hits.length) return null
  const total = hits.reduce((sum, hit) => sum + hit.count, 0)
  return `${total} likely secret${total === 1 ? '' : 's'} redacted (${hits.map((hit) => hit.type).join(', ')})`
}
