import { execFile } from 'node:child_process'
import { ChatError } from './providers.js'

/**
 * Native control of the user's own apps, without the model writing shell
 * commands. Windows UI Automation exposes each window's controls by name —
 * the same trick the Hermes browser snapshot uses — so the model acts on
 * numbered elements (`desktop_click` "[3] Button") instead of guessing
 * pixels. Where an app exposes no elements (Blender's viewport, canvases),
 * coordinate clicks and hotkeys from a screenshot fill the gap.
 *
 * Every action is a PowerShell script run locally (EncodedCommand, so the
 * model's text can never break out of the quoting). The service layer
 * approval-gates every tool before it gets here.
 */
export interface DesktopDriver {
  launch(app: string): Promise<string>
  snapshot(target?: string, name?: string): Promise<string>
  click(target: string): Promise<string>
  type(target: string, text: string, submit: boolean): Promise<string>
  hotkey(keys: string): Promise<string>
  clickXY(x: number, y: number): Promise<string>
  rightClick(spot: ClickSpot): Promise<string>
  doubleClick(spot: ClickSpot): Promise<string>
  drag(fromX: number, fromY: number, toX: number, toY: number): Promise<string>
  close(target: string): Promise<string>
  wait(ms: number): Promise<string>
  scroll(direction: 'up' | 'down', amount: number, x?: number, y?: number): Promise<string>
}

/** Where a click lands: a snapshot number, or normalized screen coordinates. */
export interface ClickSpot {
  target?: string
  x?: number
  y?: number
}

interface DesktopElement {
  name: string
  type: string
  aid: string
  rid: string
  x: number
  y: number
  w: number
  h: number
}

interface WindowSnapshot {
  title: string
  handle: number
  elements: DesktopElement[]
}

const MAX_SHOWN = 60

const VK: Record<string, number> = {
  ctrl: 0x11, control: 0x11, alt: 0x12, shift: 0x10, win: 0x5b, meta: 0x5b, cmd: 0x5b,
  enter: 0x0d, return: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, space: 0x20,
  backspace: 0x08, delete: 0x2e, del: 0x2e, insert: 0x2d, home: 0x24, end: 0x23,
  pageup: 0x21, pagedown: 0x22, up: 0x26, down: 0x28, left: 0x25, right: 0x27,
  capslock: 0x14, printscreen: 0x2c, minus: 0xbd, equal: 0xbb, dash: 0xbd,
}

/**
 * "ctrl+shift+t" → virtual-key codes. Pure and exported for tests; the
 * driver turns the codes into key down/up events.
 */
export function parseHotkey(keys: string): number[] {
  const parts = keys.toLowerCase().split('+').map((part) => part.trim()).filter(Boolean)
  if (!parts.length) throw new ChatError('No keys were given. Try something like “ctrl+s”.')
  return parts.map((part) => {
    if (part in VK) return VK[part]
    if (/^[a-z]$/.test(part)) return part.toUpperCase().charCodeAt(0)
    if (/^[0-9]$/.test(part)) return part.charCodeAt(0)
    const fKey = /^f([1-9]|1[0-2])$/.exec(part)
    if (fKey) return 0x6f + Number(fKey[1])
    const punctuation: Record<string, number> = {
      '-': 0xbd, '=': 0xbb, '[': 0xdb, ']': 0xdd, ';': 0xba, "'": 0xde, ',': 0xbc, '.': 0xbe, '/': 0xbf, '\\': 0xdc, '`': 0xc0,
    }
    if (part in punctuation) return punctuation[part]
    throw new ChatError(
      `I don’t know the key “${part}”. Keys look like “ctrl+s”, “alt+tab”, “enter”, “f5” or “ctrl+shift+t”.`,
    )
  })
}

/** Quotes a value as a PowerShell single-quoted string. */
const psq = (value: string) => `'${value.replace(/'/g, "''")}'`

const PRELUDE = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HNative {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@
$True_ = [System.Windows.Automation.Condition]::TrueCondition
function Get-WindowByTitle($root, $target) {
  $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $True_)
  foreach ($w in $wins) {
    try {
      if ($w.Current.ControlType -eq [System.Windows.Automation.ControlType]::Window -and $w.Current.Name -like "*$target*") { return $w }
    } catch {}
  }
  return $null
}
function Get-FocusedWindow($root) {
  try {
    $el = [System.Windows.Automation.AutomationElement]::FocusedElement
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    while ($el -ne $null -and $el.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window) {
      $el = $walker.Parent($el)
    }
    if ($el -ne $null) { return $el }
  } catch {}
  $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $True_)
  foreach ($w in $wins) {
    try { if ($w.Current.ControlType -eq [System.Windows.Automation.ControlType]::Window) { return $w } } catch {}
  }
  return $null
}
function Find-Control($win, $rid, $name, $type) {
  $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $True_)
  if ($rid) {
    foreach ($e in $all) {
      try { if (($e.GetRuntimeId() -join ',') -eq $rid) { return $e } } catch {}
    }
    return $null
  }
  foreach ($e in $all) {
    try {
      $tn = $e.Current.ControlType.ProgrammaticName -replace 'ControlType\\.', ''
      if ($e.Current.Name -eq $name -and $tn -eq $type) { return $e }
    } catch {}
  }
  return $null
}
function Click-At($x, $y) {
  [HNative]::SetCursorPos([int]$x, [int]$y) | Out-Null
  Start-Sleep -Milliseconds 80
  [HNative]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 40
  [HNative]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
}
function Key-Down($vk) { [HNative]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero) }
function Key-Up($vk) { [HNative]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero) }
`

const snapshotScript = (target: string | null, handle: number, nameFilter = '') => `
$target = ${target === null ? '$null' : psq(target)}
$nameFilter = ${psq(nameFilter)}
$handle = ${Math.trunc(handle) || 0}
$root = [System.Windows.Automation.AutomationElement]::RootElement
$win = $null
if ($handle -ne 0) {
  try { $win = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$handle) } catch {}
} elseif ($target) {
  $win = Get-WindowByTitle $root $target
  if ($win -ne $null) {
    [HNative]::SetForegroundWindow([IntPtr]$win.Current.NativeWindowHandle) | Out-Null
    Start-Sleep -Milliseconds 350
  }
} else {
  $win = Get-FocusedWindow $root
}
if ($win -eq $null) {
  $titles = @()
  $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $True_)
  foreach ($w in $wins) {
    try {
      if ($w.Current.ControlType -eq [System.Windows.Automation.ControlType]::Window -and $w.Current.Name) { $titles += $w.Current.Name }
    } catch {}
  }
  @{ window = $null; windows = $titles } | ConvertTo-Json -Compress -Depth 3
  return
}
$types = @('Button','Edit','ComboBox','ListItem','MenuItem','TabItem','CheckBox','RadioButton','Hyperlink','Document','List','DataItem','TreeItem','SplitButton','Spinner')
$found = @()
$all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $True_)
foreach ($e in $all) {
  if ($found.Count -ge 120) { break }
  try {
    $c = $e.Current
    if (-not $c.IsEnabled) { continue }
    $tn = $c.ControlType.ProgrammaticName -replace 'ControlType\\.', ''
    if ($types -notcontains $tn) { continue }
    $nm = $c.Name.Trim()
    if ($nameFilter -and $nm -notlike "*$nameFilter*") { continue }
    if (-not $nm -and -not $c.AutomationId) { continue }
    $r = $c.BoundingRectangle
    if ($r.Width -le 0 -or $r.Height -le 0) { continue }
    if ([double]::IsInfinity($r.X) -or [double]::IsInfinity($r.Y)) { continue }
    $found += @{ name = $nm; type = $tn; aid = $c.AutomationId; rid = ($e.GetRuntimeId() -join ','); x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height }
  } catch { continue }
}
@{ title = $win.Current.Name; handle = $win.Current.NativeWindowHandle; elements = $found } | ConvertTo-Json -Compress -Depth 4
`

const findScript = (handle: number, element: DesktopElement) => `
$win = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]${Math.trunc(handle)})
$targetEl = Find-Control $win ${psq(element.rid)} ${psq(element.name)} ${psq(element.type)}
if ($targetEl -eq $null) {
  @{ error = 'That control could not be found again — the window may have changed. Take a fresh desktop_snapshot.' } | ConvertTo-Json -Compress
  return
}
`

const clickScript = (handle: number, element: DesktopElement) => findScript(handle, element) + `
$how = ''
try {
  $inv = $targetEl.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $inv.Invoke()
  $how = 'invoked'
} catch {}
if (-not $how) {
  try {
    $sel = $targetEl.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
    $sel.Select()
    $how = 'selected'
  } catch {}
}
if (-not $how) {
  $r = $targetEl.Current.BoundingRectangle
  Click-At ($r.X + $r.Width / 2) ($r.Y + $r.Height / 2)
  $how = 'clicked'
}
Start-Sleep -Milliseconds 300
@{ ok = $true; how = $how } | ConvertTo-Json -Compress
`

const typeScript = (handle: number, element: DesktopElement, text: string, submit: boolean) => findScript(handle, element) + `
$text = ${psq(text)}
$how = ''
try {
  $vp = $targetEl.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  $vp.SetValue($text)
  $how = 'set its value directly'
} catch {
  $r = $targetEl.Current.BoundingRectangle
  Click-At ($r.X + $r.Width / 2) ($r.Y + $r.Height / 2)
  Start-Sleep -Milliseconds 180
  Key-Down 0x11; Key-Down 0x41; Key-Up 0x41; Key-Up 0x11
  Set-Clipboard -Value $text
  Start-Sleep -Milliseconds 60
  Key-Down 0x11; Key-Down 0x56; Key-Up 0x56; Key-Up 0x11
  $how = 'typed into it'
}
${submit ? "Key-Down 0x0D; Start-Sleep -Milliseconds 60; Key-Up 0x0D\n" : ''}@{ ok = $true; how = $how } | ConvertTo-Json -Compress
`

const hotkeyScript = (vks: number[]) => `
$vks = @(${vks.join(',')})
foreach ($vk in $vks) { Key-Down $vk; Start-Sleep -Milliseconds 30 }
Start-Sleep -Milliseconds 60
for ($i = $vks.Count - 1; $i -ge 0; $i--) { Key-Up $vks[$i]; Start-Sleep -Milliseconds 20 }
@{ ok = $true } | ConvertTo-Json -Compress
`

const VIRTUAL_SCREEN = '[System.Windows.Forms.SystemInformation]::VirtualScreen'

const clickXYScript = (x: number, y: number) => `
$b = ${VIRTUAL_SCREEN}
$px = $b.X + [int](${x} / 1000.0 * $b.Width)
$py = $b.Y + [int](${y} / 1000.0 * $b.Height)
Click-At $px $py
@{ ok = $true } | ConvertTo-Json -Compress
`

const scrollScript = (delta: number, x: number | undefined, y: number | undefined) => `
$b = ${VIRTUAL_SCREEN}
$nx = ${x === undefined ? -1 : x}
$ny = ${y === undefined ? -1 : y}
if ($nx -ge 0) { $px = $b.X + [int]($nx / 1000.0 * $b.Width) } else { $px = $b.X + [int]($b.Width / 2) }
if ($ny -ge 0) { $py = $b.Y + [int]($ny / 1000.0 * $b.Height) } else { $py = $b.Y + [int]($b.Height / 2) }
[HNative]::SetCursorPos($px, $py) | Out-Null
Start-Sleep -Milliseconds 60
[HNative]::mouse_event(0x0800, 0, 0, [uint32]${delta}, [UIntPtr]::Zero)
@{ ok = $true } | ConvertTo-Json -Compress
`

const launchScript = (app: string) => `
try {
  Start-Process -FilePath ${psq(app)} -ErrorAction Stop
  @{ ok = $true } | ConvertTo-Json -Compress
} catch {
  @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
}
`

const rightClickScript = (handle: number | null, element: DesktopElement | null, x: number, y: number) => `
${handle !== null && element ? findScript(handle, element) + '$r = $targetEl.Current.BoundingRectangle\n$cx = [int]($r.X + $r.Width / 2); $cy = [int]($r.Y + $r.Height / 2)' : `$b = ${VIRTUAL_SCREEN}\n$cx = $b.X + [int](${x} / 1000.0 * $b.Width); $cy = $b.Y + [int](${y} / 1000.0 * $b.Height)`}
[HNative]::SetCursorPos($cx, $cy) | Out-Null
Start-Sleep -Milliseconds 80
[HNative]::mouse_event(8, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 40
[HNative]::mouse_event(16, 0, 0, 0, [UIntPtr]::Zero)
@{ ok = $true } | ConvertTo-Json -Compress
`

const doubleClickScript = (handle: number | null, element: DesktopElement | null, x: number, y: number) => `
${handle !== null && element ? findScript(handle, element) + '$r = $targetEl.Current.BoundingRectangle\n$cx = [int]($r.X + $r.Width / 2); $cy = [int]($r.Y + $r.Height / 2)' : `$b = ${VIRTUAL_SCREEN}\n$cx = $b.X + [int](${x} / 1000.0 * $b.Width); $cy = $b.Y + [int](${y} / 1000.0 * $b.Height)`}
[HNative]::SetCursorPos($cx, $cy) | Out-Null
Start-Sleep -Milliseconds 60
[HNative]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [HNative]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 70
[HNative]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [HNative]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
@{ ok = $true } | ConvertTo-Json -Compress
`

const dragScript = (fromX: number, fromY: number, toX: number, toY: number) => `
$b = ${VIRTUAL_SCREEN}
$x1 = $b.X + [int](${fromX} / 1000.0 * $b.Width); $y1 = $b.Y + [int](${fromY} / 1000.0 * $b.Height)
$x2 = $b.X + [int](${toX} / 1000.0 * $b.Width); $y2 = $b.Y + [int](${toY} / 1000.0 * $b.Height)
[HNative]::SetCursorPos($x1, $y1) | Out-Null
Start-Sleep -Milliseconds 80
[HNative]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
for ($i = 1; $i -le 12; $i++) {
  $t = $i / 12.0
  [HNative]::SetCursorPos([int]($x1 + ($x2 - $x1) * $t), [int]($y1 + ($y2 - $y1) * $t)) | Out-Null
  Start-Sleep -Milliseconds 35
}
[HNative]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
@{ ok = $true } | ConvertTo-Json -Compress
`

const closeScript = (target: string) => `
$wanted = ${psq(target)}
$proc = Get-Process | Where-Object { $_.MainWindowTitle -like "*$wanted*" } | Select-Object -First 1
if (-not $proc) {
  $proc = Get-Process -Name $wanted -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
}
if (-not $proc) {
  @{ error = 'No open window or app matches that. desktop_snapshot with no target lists what is focused; name a window title or an app like “notepad”.' } | ConvertTo-Json -Compress
  return
}
$title = $proc.MainWindowTitle
$asked = $proc.CloseMainWindow()
@{ ok = $true; title = $title; asked = [bool]$asked } | ConvertTo-Json -Compress
`

/** Runs one PowerShell script, returning its stdout. Windows only. */
export type PowerShellRunner = (script: string) => Promise<string>

const powerShellRunner: PowerShellRunner = (script) =>
  new Promise((resolve, reject) => {
    const encoded = Buffer.from(PRELUDE + script, 'utf16le').toString('base64')
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', encoded],
      { timeout: 60_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = (stderr || stdout || error.message).trim().slice(0, 300)
          reject(new ChatError(`Desktop control could not run: ${detail || 'PowerShell failed.'}`))
        } else {
          resolve(stdout)
        }
      },
    )
  })

/** The JSON object in a script's output, tolerating stray whitespace lines. */
function parseJson(stdout: string): Record<string, unknown> {
  const start = stdout.indexOf('{')
  if (start < 0) throw new ChatError('Desktop control answered something unexpected. Try a desktop_snapshot.')
  try {
    return JSON.parse(stdout.slice(start)) as Record<string, unknown>
  } catch {
    throw new ChatError('Desktop control answered something unexpected. Try a desktop_snapshot.')
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The Windows implementation: UI Automation for elements, native input
 * events for keys and coordinates. Remembers the last snapshot's controls
 * so numbers the model saw stay meaningful between calls.
 */
export class ElectronDesktopDriver implements DesktopDriver {
  private lastWindow: { title: string; handle: number } | null = null
  private lastElements: DesktopElement[] = []

  constructor(private readonly run: PowerShellRunner = powerShellRunner) {}

  async launch(app: string): Promise<string> {
    const wanted = app.trim()
    if (!wanted) throw new ChatError('Which app should I open? Give a name like “blender” or a full path.')
    const answered = parseJson(await this.run(launchScript(wanted)))
    if (answered.error) {
      throw new ChatError(
        `“${wanted}” could not be opened (${String(answered.error)}). Try its full path, e.g. C:\\Program Files\\Blender Foundation\\Blender 4.x\\blender.exe.`,
      )
    }
    await sleep(1500)
    const view = await this.snapshot()
    return `Opened “${wanted}”.\n\n${view}`
  }

  async snapshot(target?: string, name?: string): Promise<string> {
    const view = await this.fetchWindow(target?.trim() ? target.trim() : null, 0, name?.trim() || '')
    return this.describe(view, name?.trim() || '')
  }

  async click(target: string): Promise<string> {
    const { window, element } = this.remembered(target)
    const answered = parseJson(await this.run(clickScript(window.handle, element)))
    this.throwIfError(answered)
    const view = await this.fetchWindow(null, window.handle)
    return `Clicked [${target}] “${element.name || element.type}” (${String(answered.how ?? 'done')}).\n\n${this.describe(view)}`
  }

  async type(target: string, text: string, submit: boolean): Promise<string> {
    const { window, element } = this.remembered(target)
    const answered = parseJson(await this.run(typeScript(window.handle, element, text, submit)))
    this.throwIfError(answered)
    const view = await this.fetchWindow(null, window.handle)
    return `Put text into [${target}] “${element.name || element.type}” (${String(answered.how ?? 'done')})${submit ? ', then pressed Enter' : ''}.\n\n${this.describe(view)}`
  }

  async hotkey(keys: string): Promise<string> {
    const vks = parseHotkey(keys)
    await this.run(hotkeyScript(vks))
    return `Pressed ${keys}. Take a desktop_snapshot or app_screenshot to see the result — some apps (like Blender's viewport) show nothing in a snapshot.`
  }

  async clickXY(xInput: number, yInput: number): Promise<string> {
    const x = coordinate(xInput, 'x')
    const y = coordinate(yInput, 'y')
    await this.run(clickXYScript(x, y))
    return `Clicked the screen at (${x}, ${y}) of 1000 — coordinates span all displays. app_screenshot shows the result.`
  }

  async rightClick(spot: ClickSpot): Promise<string> {
    const { handle, element, x, y } = this.spot(spot)
    await this.run(rightClickScript(handle, element, x, y))
    return element
      ? `Right-clicked [${spot.target}] “${element.name || element.type}”. app_screenshot shows any menu that opened.`
      : `Right-clicked the screen at (${x}, ${y}). app_screenshot shows any menu that opened.`
  }

  async doubleClick(spot: ClickSpot): Promise<string> {
    const { handle, element, x, y } = this.spot(spot)
    await this.run(doubleClickScript(handle, element, x, y))
    return element
      ? `Double-clicked [${spot.target}] “${element.name || element.type}”.`
      : `Double-clicked the screen at (${x}, ${y}).`
  }

  async drag(fromX: number, fromY: number, toX: number, toY: number): Promise<string> {
    const coords = [coordinate(fromX, 'x'), coordinate(fromY, 'y'), coordinate(toX, 'x'), coordinate(toY, 'y')]
    await this.run(dragScript(coords[0], coords[1], coords[2], coords[3]))
    return `Dragged from (${coords[0]}, ${coords[1]}) to (${coords[2]}, ${coords[3]}).`
  }

  async close(target: string): Promise<string> {
    const wanted = target.trim()
    if (!wanted) throw new ChatError('Which window or app should I close? Give a window title part or an app name like “notepad”.')
    const answered = parseJson(await this.run(closeScript(wanted)))
    this.throwIfError(answered)
    return `Asked “${String(answered.title ?? wanted)}” to close. If it has unsaved work it may ask about that first — desktop_snapshot or app_screenshot shows where things stand.`
  }

  async wait(msInput: number): Promise<string> {
    const ms = Number.isFinite(msInput) ? Math.min(30_000, Math.max(100, Math.trunc(msInput))) : 1000
    await sleep(ms)
    return `Waited ${ms} ms.`
  }

  /** Resolves a click spot (snapshot number or coordinates) against the last snapshot. */
  private spot(spot: ClickSpot): { handle: number | null; element: DesktopElement | null; x: number; y: number } {
    if (spot.target !== undefined) {
      const { window, element } = this.remembered(spot.target)
      return { handle: window.handle, element, x: 0, y: 0 }
    }
    if (spot.x === undefined || spot.y === undefined) {
      throw new ChatError('Give either a snapshot number (target) or both x and y coordinates.')
    }
    return { handle: null, element: null, x: coordinate(spot.x, 'x'), y: coordinate(spot.y, 'y') }
  }

  async scroll(direction: 'up' | 'down', amountInput: number, x?: number, y?: number): Promise<string> {
    const notches = Number.isFinite(amountInput) && amountInput > 0 ? Math.min(20, Math.trunc(amountInput)) : 3
    const delta = direction === 'down' ? -120 * notches : 120 * notches
    await this.run(scrollScript(delta, x === undefined ? undefined : coordinate(x, 'x'), y === undefined ? undefined : coordinate(y, 'y')))
    return `Scrolled ${direction} by ${notches} ${notches === 1 ? 'notch' : 'notches'}.`
  }

  private async fetchWindow(target: string | null, handle: number, nameFilter = ''): Promise<WindowSnapshot> {
    const answered = parseJson(await this.run(snapshotScript(target, handle, nameFilter)))
    if (answered.window === null) {
      const titles = Array.isArray(answered.windows) ? (answered.windows as string[]).filter(Boolean) : []
      throw new ChatError(
        target
          ? `No open window matches “${target}”. Windows that are open: ${titles.slice(0, 12).join(', ') || '(none found)'}.`
          : 'No window could be found to look at. Open an app first, or name it: desktop_snapshot with a target.',
      )
    }
    const elements = (Array.isArray(answered.elements) ? answered.elements : []).slice(0, MAX_SHOWN) as DesktopElement[]
    const view: WindowSnapshot = {
      title: typeof answered.title === 'string' && answered.title ? answered.title : '(untitled window)',
      handle: typeof answered.handle === 'number' ? answered.handle : 0,
      elements,
    }
    this.lastWindow = { title: view.title, handle: view.handle }
    this.lastElements = elements
    return view
  }

  private describe(view: WindowSnapshot, nameFilter = ''): string {
    const lines = view.elements.map(
      (element, index) => `[${index}] ${element.type} “${element.name || element.aid || '(unnamed)'}”`,
    )
    return [
      `Window: “${view.title}” — ${view.elements.length} control${view.elements.length === 1 ? '' : 's'}${nameFilter ? ` matching “${nameFilter}”` : ''}${view.elements.length >= MAX_SHOWN ? ' (showing the first 60)' : ''}.`,
      lines.length ? lines.join('\n') : 'This window exposes no named controls — use app_screenshot with desktop_click_xy and desktop_hotkey instead.',
      'Act with desktop_click or desktop_type on these numbers. Areas without controls (viewports, canvases) take app_screenshot + desktop_click_xy.',
    ].join('\n')
  }

  private remembered(target: string): { window: { title: string; handle: number }; element: DesktopElement } {
    const index = Number(target)
    if (!this.lastWindow || !Number.isInteger(index) || index < 0 || index >= this.lastElements.length) {
      throw new ChatError(
        `There is no control [${target}] in the last snapshot${this.lastWindow ? ` of “${this.lastWindow.title}”` : ''}. Take a desktop_snapshot first, then use a number from it.`,
      )
    }
    return { window: this.lastWindow, element: this.lastElements[index] }
  }

  private throwIfError(answered: Record<string, unknown>): void {
    if (answered.error) throw new ChatError(String(answered.error))
  }
}

function coordinate(value: number, axis: 'x' | 'y'): number {
  if (!Number.isFinite(value) || value < 0 || value > 1000) {
    throw new ChatError(`That ${axis} (${value}) is outside the screen. Use 0 to 1000, as in a screenshot.`)
  }
  return Math.trunc(value)
}
