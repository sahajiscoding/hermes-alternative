export interface DiffLine {
  kind: 'same' | 'added' | 'removed'
  text: string
}

/** Past this many lines, a proper comparison costs more than it is worth. */
const LIMIT = 800

/**
 * Compares two pieces of text line by line. Small enough to keep in the window,
 * and good enough to show a person what a change would do to their file.
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const from = before === '' ? [] : before.split(/\r?\n/)
  const to = after === '' ? [] : after.split(/\r?\n/)
  if (from.length > LIMIT || to.length > LIMIT) {
    return [
      ...from.map((text) => ({ kind: 'removed' as const, text })),
      ...to.map((text) => ({ kind: 'added' as const, text })),
    ]
  }

  // The usual table of longest common subsequences, walked backwards at the end.
  const table: number[][] = Array.from({ length: from.length + 1 }, () => new Array<number>(to.length + 1).fill(0))
  for (let i = from.length - 1; i >= 0; i--) {
    for (let j = to.length - 1; j >= 0; j--) {
      table[i][j] = from[i] === to[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }

  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < from.length && j < to.length) {
    if (from[i] === to[j]) {
      lines.push({ kind: 'same', text: from[i] })
      i++
      j++
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      lines.push({ kind: 'removed', text: from[i++] })
    } else {
      lines.push({ kind: 'added', text: to[j++] })
    }
  }
  while (i < from.length) lines.push({ kind: 'removed', text: from[i++] })
  while (j < to.length) lines.push({ kind: 'added', text: to[j++] })
  return lines
}

/** Keeps a few unchanged lines around each change, and hides the rest. */
export function onlyChanges(lines: DiffLine[], context = 2): (DiffLine | { kind: 'gap' })[] {
  const keep = new Array<boolean>(lines.length).fill(false)
  lines.forEach((line, index) => {
    if (line.kind === 'same') return
    for (let i = Math.max(0, index - context); i <= Math.min(lines.length - 1, index + context); i++) keep[i] = true
  })
  const shown: (DiffLine | { kind: 'gap' })[] = []
  let hidden = 0
  lines.forEach((line, index) => {
    if (keep[index]) {
      if (hidden > 0) shown.push({ kind: 'gap' })
      hidden = 0
      shown.push(line)
    } else hidden++
  })
  if (hidden > 0) shown.push({ kind: 'gap' })
  return shown
}
