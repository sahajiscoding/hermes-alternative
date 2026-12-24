import type { ProviderId } from '../../shared/types'

/** What each provider is for, in a few words. */
export const PROVIDER_HINTS: Record<ProviderId, string> = {
  anthropic: 'Claude models',
  openai: 'GPT models',
  gemini: 'Gemini models',
  groq: 'Open models, answered fast',
  openrouter: 'Many providers, one key',
  deepseek: 'DeepSeek models',
  mistral: 'Mistral and Codestral models',
  xai: 'Grok models',
  cerebras: 'Open models, answered very fast',
  moonshot: 'Kimi models',
  ollama: 'Runs here, no key needed',
  custom: 'LM Studio, vLLM and others',
}
