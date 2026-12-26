import { redactSecrets } from './secrets.js'
import type { Conversation } from './types.js'

/**
 * A whole conversation as one Markdown file, for `/export`: what was said,
 * what was attached, what the model did along the way, and what it cost in
 * tokens when the provider shared the numbers. Thinking is left out — it is
 * not the conversation, and it can be long.
 */
export function conversationToMarkdown(conversation: Conversation, redact = false): string {
  const lines: string[] = [`# ${conversation.title || 'Untitled chat'}`, '']
  const meta = [`${new Date(conversation.createdAt).toLocaleString()}`]
  if (conversation.plan) meta.push('plan mode (read-only)')
  if (conversation.workspace) meta.push(`folder: ${conversation.workspace}`)
  if (conversation.summary) meta.push(`${conversation.compactedCount ?? 0} earlier messages compacted into a summary`)
  lines.push(`_${meta.join(' · ')}_`, '')

  if (conversation.summary) {
    lines.push('## Summary of earlier turns', '', conversation.summary, '')
  }

  for (const message of conversation.messages) {
    const who =
      message.role === 'user' ? 'You' : message.model ? `${message.model.provider}/${message.model.id}` : 'Assistant'
    lines.push(`## ${who} — ${new Date(message.createdAt).toLocaleString()}`, '')
    if (message.attachments?.length) {
      for (const att of message.attachments) lines.push(`- attached ${att.kind === 'image' ? 'image' : 'file'}: ${att.name}`)
      lines.push('')
    }
    if (message.content) lines.push(message.content, '')
    for (const step of message.steps ?? []) {
      const detail = step.result ? `: ${oneLine(step.result).slice(0, 300)}` : ''
      lines.push(`- tool ${step.name} (${step.status})${detail}`)
    }
    if (message.steps?.length) lines.push('')
    if (message.error) lines.push(`_Failed: ${message.error}_`, '')
    if (message.usage) {
      const parts: string[] = []
      if (message.usage.inputTokens != null) parts.push(`${message.usage.inputTokens.toLocaleString()} in`)
      if (message.usage.outputTokens != null) parts.push(`${message.usage.outputTokens.toLocaleString()} out`)
      if (parts.length) lines.push(`_Tokens: ${parts.join(' · ')}_`, '')
    }
  }
  const text = `${lines.join('\n').trim()}\n`
  return redact ? redactSecrets(text) : text
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * The same conversation as a standalone HTML page — readable in a browser
 * and printable to a real PDF. Markdown structure is converted plainly
 * (headings, code fences, lists, paragraphs); inline formatting inside a
 * paragraph is left as-is rather than half-parsed.
 */
export function conversationToHtml(conversation: Conversation, redact = false): string {
  const body = conversationToMarkdown(conversation, redact)
    .split('\n')
    .map((line) => {
      const trimmed = line.trim()
      if (trimmed.startsWith('# ')) return `<h1>${escapeHtml(trimmed.slice(2))}</h1>`
      if (trimmed.startsWith('## ')) return `<h2>${escapeHtml(trimmed.slice(3))}</h2>`
      if (trimmed.startsWith('### ')) return `<h3>${escapeHtml(trimmed.slice(4))}</h3>`
      if (trimmed.startsWith('- ')) return `<p class="li">• ${escapeHtml(trimmed.slice(2))}</p>`
      if (!trimmed) return ''
      return `<p>${escapeHtml(trimmed)}</p>`
    })
    .join('\n')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(conversation.title || 'Chat')}</title>
<style>
body { font-family: Georgia, 'Times New Roman', serif; max-width: 760px; margin: 2rem auto; padding: 0 1.25rem; line-height: 1.55; color: #1a1a1a; }
h1 { font-size: 1.5rem; } h2 { font-size: 1.15rem; margin-top: 2rem; border-bottom: 1px solid #ddd; padding-bottom: .25rem; }
h3 { font-size: 1rem; } .li { margin: .15rem 0 .15rem 1rem; } p { margin: .5rem 0; white-space: pre-wrap; }
code, pre { font-family: ui-monospace, Consolas, monospace; font-size: .85em; }
</style></head><body>
${body}
</body></html>`
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
