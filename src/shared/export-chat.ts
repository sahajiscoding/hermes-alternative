import type { Conversation } from './types.js'

/**
 * A whole conversation as one Markdown file, for `/export`: what was said,
 * what was attached, what the model did along the way, and what it cost in
 * tokens when the provider shared the numbers. Thinking is left out — it is
 * not the conversation, and it can be long.
 */
export function conversationToMarkdown(conversation: Conversation): string {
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
  return `${lines.join('\n').trim()}\n`
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}
