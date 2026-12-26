import zlib from 'node:zlib'

/**
 * Best-effort text out of a PDF: inflate the content streams and pull the
 * strings out of the text-showing operators. No layout fancywork — reading
 * order is approximate and scanned-image PDFs yield nothing (they have no
 * text layer) — but for reports, manuals and exported documents this turns
 * "binary blob" into something the model can actually summarize.
 */
export function extractPdfText(buffer: Buffer): string {
  const pages: string[] = []
  const streamPattern = /stream\r?\n/g
  let match: RegExpExecArray | null
  while ((match = streamPattern.exec(buffer.toString('latin1'))) !== null) {
    const start = match.index + match[0].length
    const end = buffer.indexOf('endstream', start)
    if (end < 0) break
    const raw = buffer.subarray(start, end)
    let data: Buffer
    try {
      data = zlib.inflateSync(raw)
    } catch {
      try {
        data = zlib.inflateRawSync(raw)
      } catch {
        continue
      }
    }
    const text = textFromContent(data.toString('latin1'))
    if (text.trim()) pages.push(text)
  }
  return pages.join('\n\n--- page break ---\n\n').trim()
}

/** The readable strings inside one decompressed content stream. */
function textFromContent(content: string): string {
  const lines: string[] = []
  let current = ''
  const flush = () => {
    const line = current.replace(/[ \t]+/g, ' ').trim()
    if (line) lines.push(line)
    current = ''
  }
  // Tokenize just enough: literal strings, hex strings, arrays, and the
  // operators that show text or move to a new line.
  const tokenPattern = /\((?:\\.|[^()\\])*\)|<([0-9a-fA-F\s]+)>|\[|\]|(-?[\d.]+)|(\bBT\b|\bET\b|\bTj\b|\bTJ\b|\bTd\b|\bTD\b|\bTm\b|\bT\*\b|\b'\b|")/g
  let strings: string[] = []
  let pending: string[] = []
  let token: RegExpExecArray | null
  while ((token = tokenPattern.exec(content)) !== null) {
    const [whole, hex, , operator] = token
    if (whole === '[') {
      strings = []
      continue
    }
    if (whole === ']') {
      const joined = strings.join('')
      if (joined) pending.push(joined)
      strings = []
      continue
    }
    if (whole.startsWith('(')) {
      strings.push(unescapeLiteral(whole.slice(1, -1)))
      continue
    }
    if (hex !== undefined) {
      strings.push(decodeHex(hex.replace(/\s+/g, '')))
      continue
    }
    if (operator) {
      if (operator === 'Tj' || operator === "'" || operator === '"') {
        current += pending.pop() ?? strings.join('')
        strings = []
      } else if (operator === 'TJ') {
        current += pending.pop() ?? ''
      } else if (operator === 'Td' || operator === 'TD' || operator === 'T*') {
        flush()
      } else if (operator === 'ET') {
        flush()
      }
    }
  }
  flush()
  return lines.join('\n')
}

function unescapeLiteral(text: string): string {
  return text
    .replace(/\\([nrtbf()\\])/g, (_all, ch: string) => {
      switch (ch) {
        case 'n': return '\n'
        case 'r': return '\r'
        case 't': return '\t'
        case 'b': return '\b'
        case 'f': return '\f'
        default: return ch
      }
    })
    .replace(/\\(\d{1,3})/g, (_all, oct: string) => String.fromCharCode(parseInt(oct, 8) & 0xff))
    .replace(/\\\r?\n/g, '')
}

function decodeHex(hex: string): string {
  const clean = hex.length % 2 ? `${hex}0` : hex
  const bytes: number[] = []
  for (let i = 0; i < clean.length; i += 2) bytes.push(parseInt(clean.slice(i, i + 2), 16))
  // UTF-16BE text shows up as a BOM or a leading zero byte pattern.
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = ''
    for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes[i] << 8) + bytes[i + 1])
    return out
  }
  return Buffer.from(bytes).toString('latin1')
}
