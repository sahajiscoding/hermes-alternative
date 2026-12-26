/** Cosine similarity of two embedding vectors; 0 when they cannot be compared. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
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

/** Orders items by how closely their embedding matches the query vector, best first. */
export function rankBySimilarity<T>(
  items: readonly T[],
  query: readonly number[],
  vectorOf: (item: T) => readonly number[] | undefined,
): T[] {
  return items
    .map((item) => ({ item, score: cosineSimilarity(query, vectorOf(item) ?? []) }))
    .sort((x, y) => y.score - x.score)
    .map((entry) => entry.item)
}
