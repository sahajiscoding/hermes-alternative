/**
 * A file name a browser download can safely land as, whatever the page
 * called it: no path separators, no characters Windows forbids, bounded
 * length, and never "." or "..". Kept electron-free so tests can reach it.
 */
export function sanitizeDownloadName(raw: string): string {
  const base = raw.replace(/[\\/]+/g, ' ').split(' ').filter(Boolean).join(' ')
  const cleaned = base.replace(/[<>:"/|?*\u0000-\u001f]/g, '_').trim().slice(0, 120)
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'download'
}
