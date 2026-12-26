import { BrowserWindow } from 'electron'
import { ChatError } from './providers.js'

/**.
 * What the browser tools need from a browser. The Electron implementation
 * below drives a real window the user can watch; tests drive a fake. Every
 * method resolves with text for the model (screenshot: a data URL), and
 * throws a ChatError a human can act on when the window or page isn't there.
 */
export interface BrowserDriver {
  open(url: string): Promise<string>
  snapshot(): Promise<string>
  click(target: string): Promise<string>
  type(target: string, text: string, submit: boolean): Promise<string>
  screenshot(): Promise<string>
  close(): Promise<string>
}

interface PageTarget {
  selector: string
  label: string
  kind: string
  href?: string
}

interface PageSnapshot {
  url: string
  title: string
  text: string
  targets: PageTarget[]
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The Hermes browser: a Chromium window of its own, sandboxed, with no
 * Node integration and pages that can only navigate to http(s). The model
 * is handed actions one approval at a time by the chat service; the user
 * can watch, take over, or close the window whenever they like.
 */
export class ElectronBrowserDriver implements BrowserDriver {
  private window: BrowserWindow | null = null
  private targets: string[] = []

  async open(rawUrl: string): Promise<string> {
    let url: URL
    try {
      url = new URL(rawUrl)
    } catch {
      throw new ChatError(`“${rawUrl}” is not a web address.`)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new ChatError('browser_open only opens http and https pages.')
    }
    const win = this.ensureWindow()
    win.showInactive()
    await this.load(win, url.href)
    const { title, current } = await this.pageInfo(win)
    return `${title || 'Untitled page'}\n${current}\n\nCall browser_snapshot to see what is on the page.`
  }

  async snapshot(): Promise<string> {
    const win = this.requireWindow()
    const page = (await win.webContents.executeJavaScript(SNAPSHOT_JS)) as PageSnapshot
    this.targets = page.targets.map((target) => target.selector)
    const lines = page.targets
      .map((target, index) => {
        const where = target.href ? ` → ${target.href}` : ''
        return `[${index}] ${target.kind}${target.label ? ` “${target.label}”` : ''}${where}`
      })
      .join('\n')
    const text = page.text.trim().slice(0, 9_000)
    return [
      `${page.title || 'Untitled page'}`,
      page.url,
      '',
      text || '(no readable text on this page)',
      '',
      lines ? `Things you can use:\n${lines}` : 'Nothing clickable was found on this page.',
    ].join('\n')
  }

  async click(target: string): Promise<string> {
    const win = this.requireWindow()
    const selector = this.resolve(target)
    const found = await win.webContents.executeJavaScript(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.focus(); el.click(); return true })()`,
    )
    if (!found) throw new ChatError(`Nothing on the page matches “${target}”. Snapshot again and use a number from it.`)
    await sleep(700)
    const { title, current } = await this.pageInfo(win)
    return `Clicked. Now at ${current} — ${title || 'untitled'}. Snapshot to see the page.`
  }

  async type(target: string, text: string, submit: boolean): Promise<string> {
    const win = this.requireWindow()
    const selector = this.resolve(target)
    const result = (await win.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return { ok: false }
        el.scrollIntoView({ block: 'center' })
        el.focus()
        if (el.isContentEditable) {
          document.execCommand('selectAll', false, null)
          document.execCommand('insertText', false, ${JSON.stringify(text)})
        } else {
          const proto = Object.getPrototypeOf(el)
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
          if (setter && 'value' in el) setter.call(el, ${JSON.stringify(text)})
          else el.value = ${JSON.stringify(text)}
        }
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
        let submitted = false
        if (${submit ? 'true' : 'false'}) {
          const ev = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })
          const notPrevented = el.dispatchEvent(ev)
          el.dispatchEvent(new Event('keyup', { bubbles: true }))
          if (notPrevented && el.form) {
            try { el.form.requestSubmit() } catch { if (el.form.submit) el.form.submit() }
            submitted = true
          }
        }
        return { ok: true, submitted }
      })()`,
    )) as { ok: boolean; submitted?: boolean }
    if (!result.ok) throw new ChatError(`Nothing on the page matches “${target}”. Snapshot again and use a number from it.`)
    await sleep(700)
    const { title, current } = await this.pageInfo(win)
    return `Typed ${text.length} characters.${result.submitted ? ' Enter was pressed.' : ''} Now at ${current} — ${title || 'untitled'}.`
  }

  async screenshot(): Promise<string> {
    const win = this.requireWindow()
    const image = await win.webContents.capturePage()
    const sized = image.getSize().width > 1280 ? image.resize({ width: 1280 }) : image
    return `data:image/jpeg;base64,${sized.toJPEG(65).toString('base64')}`
  }

  async close(): Promise<string> {
    if (!this.window || this.window.isDestroyed()) {
      this.window = null
      return 'The Hermes browser window was already closed.'
    }
    const win = this.window
    this.window = null
    win.close()
    return 'Closed the Hermes browser window.'
  }

  private ensureWindow(): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) return this.window
    const win = new BrowserWindow({
      width: 1100,
      height: 800,
      title: 'Hermes Browser',
      webPreferences: {
        partition: 'persist:hermes-browser',
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
      },
    })
    // New windows (target=_blank and friends) load in this window instead of spawning popups.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void this.load(win, url).catch(() => {})
      return { action: 'deny' }
    })
    win.webContents.on('will-navigate', (event, url) => {
      if (!/^https?:/i.test(url)) event.preventDefault()
    })
    win.webContents.session.on('will-download', (event) => event.preventDefault())
    win.on('closed', () => {
      if (this.window === win) this.window = null
    })
    this.window = win
    return win
  }

  private requireWindow(): BrowserWindow {
    if (!this.window || this.window.isDestroyed()) {
      throw new ChatError('The Hermes browser window is not open. Open a page with browser_open first.')
    }
    return this.window
  }

  private load(win: BrowserWindow, url: string): Promise<void> {
    const wc = win.webContents
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        wc.off('did-finish-load', done)
        wc.off('did-fail-load', fail)
      }
      const done = () => {
        cleanup()
        resolve()
      }
      const fail = (_event: unknown, code: number, description: string) => {
        cleanup()
        reject(new ChatError(`Could not load the page: ${description}${code ? ` (${code})` : ''}.`))
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new ChatError('The page took too long to load.'))
      }, 20_000)
      wc.once('did-finish-load', done)
      wc.once('did-fail-load', fail)
      void wc.loadURL(url).catch(() => {})
    })
  }

  private async pageInfo(win: BrowserWindow): Promise<{ title: string; current: string }> {
    const info = (await win.webContents.executeJavaScript(
      '({ title: document.title, current: location.href })',
    )) as { title: string; current: string }
    return info
  }

  /** A snapshot number means that snapshot's element; anything else is a CSS selector. */
  private resolve(target: string): string {
    if (!/^\d+$/.test(target.trim())) return target
    const selector = this.targets[Number(target)]
    if (!selector) {
      throw new ChatError(
        `There is no snapshot item ${target}. Call browser_snapshot first and use a number from its list.`,
      )
    }
    return selector
  }
}

/** Runs in the page: the readable text, plus numbered actionable elements with selectors that survive the trip back. */
const SNAPSHOT_JS = `(() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'
  }
  const selectorFor = (el) => {
    const parts = []
    let node = el
    while (node && node.nodeType === 1 && node !== document.body) {
      let part = node.tagName.toLowerCase()
      if (node.id) {
        part += '#' + CSS.escape(node.id)
        parts.unshift(part)
        break
      }
      const siblings = [...node.parentNode.children].filter((c) => c.tagName === node.tagName)
      if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')'
      parts.unshift(part)
      node = node.parentNode
    }
    return parts.join(' > ')
  }
  const labelOf = (el) =>
    (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || el.title || '')
      .trim()
      .replace(/\\s+/g, ' ')
      .slice(0, 60)
  const kindOf = (el) => {
    const role = el.getAttribute('role')
    if (role) return role
    if (el.tagName === 'A') return 'link'
    if (el.tagName === 'BUTTON') return 'button'
    if (el.tagName === 'TEXTAREA') return 'textbox'
    if (el.tagName === 'SELECT') return 'select'
    if (el.tagName === 'INPUT') {
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'submit' || type === 'button') return 'button'
      return 'textbox'
    }
    return 'element'
  }
  const targets = [...document.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[role="link"],[role="textbox"],[role="checkbox"],[role="radio"],[contenteditable="true"]')]
    .filter(visible)
    .slice(0, 60)
    .map((el) => ({
      selector: selectorFor(el),
      label: labelOf(el),
      kind: kindOf(el),
      href: el.tagName === 'A' && el.href ? el.href : undefined,
    }))
  return {
    url: location.href,
    title: document.title,
    text: (document.body ? document.body.innerText : '').slice(0, 12000),
    targets,
  }
})()`
