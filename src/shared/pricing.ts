import type { ModelRef, PricePer1M } from './types.js'

export type { PricePer1M }

/**
 * Built-in price estimates in USD per million tokens, matched against the
 * model id. Providers change prices often, so these are approximations for
 * display — Settings → General lets the user override any model by its id.
 * Order matters: specific (mini/flash/haiku) entries come before their bases.
 */
const TABLE: { match: RegExp; price: PricePer1M }[] = [
  // OpenAI
  { match: /gpt-4o-mini|gpt-4\.1-mini/, price: { input: 0.15, output: 0.6 } },
  { match: /gpt-4o|gpt-4\.1/, price: { input: 2.5, output: 10 } },
  { match: /o3-mini/, price: { input: 1.1, output: 4.4 } },
  { match: /o1-mini/, price: { input: 1.1, output: 4.4 } },
  { match: /o1/, price: { input: 15, output: 60 } },
  { match: /gpt-4-turbo|gpt-4-1106|gpt-4-0613/, price: { input: 10, output: 30 } },
  // Anthropic
  { match: /haiku/, price: { input: 0.8, output: 4 } },
  { match: /claude-opus/, price: { input: 15, output: 75 } },
  { match: /claude-sonnet|claude-.*-4/, price: { input: 3, output: 15 } },
  { match: /claude-3-5-sonnet/, price: { input: 3, output: 15 } },
  { match: /claude-3/, price: { input: 3, output: 15 } },
  // Google
  { match: /gemini-2\.5-flash|gemini-2\.0-flash/, price: { input: 0.3, output: 2.5 } },
  { match: /gemini-.*flash/, price: { input: 0.15, output: 0.6 } },
  { match: /gemini-.*pro/, price: { input: 1.25, output: 10 } },
  // DeepSeek
  { match: /deepseek-reasoner/, price: { input: 0.55, output: 2.19 } },
  { match: /deepseek-chat/, price: { input: 0.27, output: 1.1 } },
  // xAI, Mistral, Moonshot
  { match: /grok-.*mini/, price: { input: 0.3, output: 0.5 } },
  { match: /grok/, price: { input: 3, output: 15 } },
  { match: /mistral-large|mistral-medium/, price: { input: 2, output: 6 } },
  { match: /mistral-small|codestral/, price: { input: 0.2, output: 0.6 } },
  { match: /kimi|moonshot/, price: { input: 0.6, output: 2.5 } },
  // Groq and Cerebras hosted models are usually free or near-free; leave unpriced.
]

/** The price for a model id: the user's override first, then the built-in table. */
export function priceFor(modelId: string, overrides?: Record<string, PricePer1M>): PricePer1M | undefined {
  const exact = overrides?.[modelId]
  if (exact && Number.isFinite(exact.input) && Number.isFinite(exact.output)) return exact
  for (const { match, price } of TABLE) {
    if (match.test(modelId)) return price
  }
  return undefined
}

/** Estimated cost of one reply's usage, when its model has a known price. */
export function estimateCost(
  model: ModelRef,
  usage: { inputTokens?: number; outputTokens?: number } | undefined,
  overrides?: Record<string, PricePer1M>,
): number | undefined {
  if (!usage) return undefined
  const price = priceFor(model.id, overrides)
  if (!price) return undefined
  return (((usage.inputTokens ?? 0) * price.input + (usage.outputTokens ?? 0) * price.output) / 1_000_000)
}

/** $0.0042 → "$0.0042", $1.20 → "$1.20". */
export function formatCost(cost: number): string {
  if (cost < 0.01) return `$${cost.toFixed(4)}`
  if (cost < 1) return `$${cost.toFixed(3)}`
  return `$${cost.toFixed(2)}`
}
