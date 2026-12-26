import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Highlighter, LayoutGrid, Pen, Send, Type, Undo2, X } from 'lucide-react'
import { desktopClient } from '../client'

/**
 * The snip overlay (`?snip=1`, opened by the global hotkey): a transparent
 * full-screen window. Drag a rectangle over anything on the primary screen,
 * then annotate the capture — arrows, highlights, blur, notes — before it
 * lands in a new chat. Esc, or clicking away to another app, cancels.
 */

type Tool = 'pen' | 'arrow' | 'highlight' | 'blur' | 'text'
type Point = { x: number; y: number }
type Stroke =
  | { kind: 'pen'; color: string; width: number; points: Point[] }
  | { kind: 'arrow'; color: string; width: number; from: Point; to: Point }
  | { kind: 'highlight'; color: string; rect: { x: number; y: number; w: number; h: number } }
  | { kind: 'blur'; rect: { x: number; y: number; w: number; h: number } }
  | { kind: 'text'; color: string; size: number; at: Point; text: string }

const COLORS = ['#ef4444', '#facc15', '#22d3ee', '#ffffff', '#111111']

/** Draws one stroke onto a 2D context already scaled into display coordinates. */
function paint(ctx: CanvasRenderingContext2D, stroke: Stroke, exportCanvas?: HTMLCanvasElement): void {
  switch (stroke.kind) {
    case 'pen': {
      if (stroke.points.length < 2) return
      ctx.strokeStyle = stroke.color
      ctx.lineWidth = stroke.width
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y)
      for (const point of stroke.points.slice(1)) ctx.lineTo(point.x, point.y)
      ctx.stroke()
      return
    }
    case 'arrow': {
      const { from, to } = stroke
      ctx.strokeStyle = stroke.color
      ctx.lineWidth = stroke.width
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(from.x, from.y)
      ctx.lineTo(to.x, to.y)
      const angle = Math.atan2(to.y - from.y, to.x - from.x)
      const head = Math.max(10, stroke.width * 4)
      for (const offset of [2.6, -2.6]) {
        ctx.moveTo(to.x, to.y)
        ctx.lineTo(to.x + head * Math.cos(angle + offset), to.y + head * Math.sin(angle + offset))
      }
      ctx.stroke()
      return
    }
    case 'highlight': {
      ctx.fillStyle = stroke.color
      ctx.globalAlpha = 0.35
      const { x, y, w, h } = stroke.rect
      ctx.fillRect(x, y, w, h)
      ctx.globalAlpha = 1
      return
    }
    case 'blur': {
      const { x, y, w, h } = stroke.rect
      if (!exportCanvas) {
        ctx.fillStyle = 'rgba(15,15,20,0.55)'
        ctx.fillRect(x, y, w, h)
        ctx.strokeStyle = 'rgba(255,255,255,0.7)'
        ctx.setLineDash([4, 3])
        ctx.strokeRect(x, y, w, h)
        ctx.setLineDash([])
        return
      }
      // Pixelate: shrink the region to a handful of blocks, then blow it back up chunky.
      const scaleX = exportCanvas.width / (ctx.canvas.clientWidth || w)
      const small = document.createElement('canvas')
      small.width = Math.max(1, Math.round(w / 10))
      small.height = Math.max(1, Math.round(h / 10))
      const sctx = small.getContext('2d')!
      sctx.drawImage(exportCanvas, x * scaleX, y * scaleX, w * scaleX, h * scaleX, 0, 0, small.width, small.height)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(small, x, y, w, h)
      ctx.imageSmoothingEnabled = true
      return
    }
    case 'text': {
      ctx.fillStyle = stroke.color
      ctx.font = `600 ${stroke.size}px system-ui, sans-serif`
      ctx.textBaseline = 'top'
      ctx.fillText(stroke.text, stroke.at.x, stroke.at.y)
      return
    }
  }
}

export default function Snip() {
  const client = window.hermes ? desktopClient(window.hermes) : null
  const [phase, setPhase] = useState<'select' | 'loading' | 'markup'>('select')
  const [start, setStart] = useState<Point | null>(null)
  const [current, setCurrent] = useState<Point | null>(null)
  const [imageUrl, setImageUrl] = useState<string>()
  const [tool, setTool] = useState<Tool>('pen')
  const [color, setColor] = useState(COLORS[0])
  const [width, setWidth] = useState(3)
  const [strokes, setStrokes] = useState<Stroke[]>([])
  const [drawing, setDrawing] = useState<Stroke | null>(null)
  const [textDraft, setTextDraft] = useState<{ at: Point; value: string } | null>(null)
  const done = useRef(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  // The app's own background would paint over the transparent window.
  useEffect(() => {
    document.documentElement.style.background = 'transparent'
    document.body.style.background = 'transparent'
  }, [])

  const finish = useCallback(
    (dataUrl: string | null) => {
      if (done.current) return
      done.current = true
      if (!client?.desktop) {
        window.close()
        return
      }
      void client.desktop
        .finishSnip(dataUrl)
        .catch(() => null)
        .finally(() => window.close())
    },
    [client],
  )

  const finishRef = useRef(finish)
  finishRef.current = finish
  const textDraftRef = useRef(textDraft)
  textDraftRef.current = textDraft

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (textDraftRef.current) {
        setTextDraft(null)
        return
      }
      finishRef.current(null)
    }
    const onBlur = () => finishRef.current(null)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  const rect =
    start && current
      ? {
          x: Math.min(start.x, current.x),
          y: Math.min(start.y, current.y),
          width: Math.abs(current.x - start.x),
          height: Math.abs(current.y - start.y),
        }
      : null

  const beginMarkup = useCallback(
    async (selection: { x: number; y: number; width: number; height: number }) => {
      setPhase('loading')
      if (!client?.desktop) {
        window.close()
        return
      }
      const url = await client.desktop.prepareSnip(selection).catch(() => null)
      if (!url) {
        finishRef.current(null)
        return
      }
      setImageUrl(url)
      setPhase('markup')
    },
    [client],
  )

  // Keep the overlay canvas matched to the displayed image size, and repaint.
  const redraw = useCallback(() => {
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    if (!canvas || !wrap) return
    const { clientWidth: w, clientHeight: h } = wrap
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, w, h)
    for (const stroke of strokes) paint(ctx, stroke)
    if (drawing) paint(ctx, drawing)
  }, [strokes, drawing])

  useEffect(() => {
    redraw()
  }, [redraw, phase])

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap || phase !== 'markup') return
    const observer = new ResizeObserver(() => redraw())
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [phase, redraw])

  const canvasPoint = (event: React.PointerEvent): Point => {
    const box = canvasRef.current!.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }

  const normalized = (a: Point, b: Point) => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  })

  const onCanvasDown = (event: React.PointerEvent) => {
    const point = canvasPoint(event)
    if (tool === 'text') {
      setTextDraft({ at: point, value: '' })
      return
    }
    ;(event.target as HTMLElement).setPointerCapture(event.pointerId)
    if (tool === 'pen') setDrawing({ kind: 'pen', color, width, points: [point] })
    else if (tool === 'arrow') setDrawing({ kind: 'arrow', color, width, from: point, to: point })
    else if (tool === 'highlight') setDrawing({ kind: 'highlight', color, rect: { x: point.x, y: point.y, w: 0, h: 0 } })
    else setDrawing({ kind: 'blur', rect: { x: point.x, y: point.y, w: 0, h: 0 } })
  }

  const onCanvasMove = (event: React.PointerEvent) => {
    if (!drawing) return
    const point = canvasPoint(event)
    if (drawing.kind === 'pen') setDrawing({ ...drawing, points: [...drawing.points, point] })
    else if (drawing.kind === 'arrow') setDrawing({ ...drawing, to: point })
    else if (drawing.kind === 'highlight' || drawing.kind === 'blur') {
      const anchor = { x: drawing.rect.x, y: drawing.rect.y }
      setDrawing({ ...drawing, rect: normalized(anchor, point) })
    }
  }

  const onCanvasUp = () => {
    if (!drawing) return
    const keep =
      drawing.kind === 'pen'
        ? drawing.points.length > 1
        : drawing.kind === 'arrow'
          ? Math.hypot(drawing.to.x - drawing.from.x, drawing.to.y - drawing.from.y) > 4
          : drawing.kind === 'text'
            ? false
            : drawing.rect.w > 3 && drawing.rect.h > 3
    if (keep) setStrokes((currentStrokes) => [...currentStrokes, drawing])
    setDrawing(null)
  }

  const commitText = () => {
    if (textDraft && textDraft.value.trim()) {
      setStrokes((currentStrokes) => [
        ...currentStrokes,
        { kind: 'text', color, size: Math.max(14, width * 6), at: textDraft.at, text: textDraft.value.trim() },
      ])
    }
    setTextDraft(null)
  }

  const send = () => {
    const img = imgRef.current
    const wrap = wrapRef.current
    if (!img || !wrap || !img.naturalWidth) return
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    // Replay in display coordinates: shrink the context so one display pixel
    // lands where the corresponding natural pixel sits in the capture.
    const sx = img.naturalWidth / wrap.clientWidth
    const sy = img.naturalHeight / wrap.clientHeight
    ctx.save()
    ctx.scale(sx, sy)
    for (const stroke of strokes) paint(ctx, stroke, canvas)
    ctx.restore()
    finish(canvas.toDataURL('image/jpeg', 0.9))
  }

  if (phase !== 'select') {
    return (
      <div className="fixed inset-0 flex flex-col bg-black/60 select-none">
        <div className="flex justify-center pt-3">
          <div className="flex items-center gap-1 rounded-full bg-neutral-900/95 px-2 py-1.5 shadow-xl">
            {(
              [
                ['pen', Pen, 'Draw'],
                ['arrow', ArrowUpRight, 'Arrow'],
                ['highlight', Highlighter, 'Highlight'],
                ['blur', LayoutGrid, 'Blur out (pixelate)'],
                ['text', Type, 'Add text'],
              ] as const
            ).map(([name, Icon, label]) => (
              <button
                key={name}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={tool === name}
                onClick={() => setTool(name)}
                className={
                  tool === name
                    ? 'rounded-full bg-white p-1.5 text-black'
                    : 'rounded-full p-1.5 text-white/80 hover:bg-white/10 hover:text-white'
                }
              >
                <Icon className="size-4" />
              </button>
            ))}
            <span className="mx-1 h-4 w-px bg-white/20" />
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Color ${c}`}
                aria-pressed={color === c}
                onClick={() => setColor(c)}
                className="rounded-full p-0.5"
                style={{ outline: color === c ? '2px solid white' : 'none' }}
              >
                <span className="block size-3.5 rounded-full border border-black/30" style={{ background: c }} />
              </button>
            ))}
            <span className="mx-1 h-4 w-px bg-white/20" />
            <input
              type="range"
              min={1}
              max={8}
              step={1}
              value={width}
              onChange={(event) => setWidth(Number(event.target.value))}
              aria-label="Stroke width"
              className="w-16 accent-white"
            />
            <span className="mx-1 h-4 w-px bg-white/20" />
            <button
              type="button"
              title="Undo last mark"
              aria-label="Undo last mark"
              disabled={!strokes.length}
              onClick={() => setStrokes((currentStrokes) => currentStrokes.slice(0, -1))}
              className="rounded-full p-1.5 text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-30"
            >
              <Undo2 className="size-4" />
            </button>
            <button
              type="button"
              title="Cancel snip"
              aria-label="Cancel snip"
              onClick={() => finish(null)}
              className="rounded-full p-1.5 text-white/80 hover:bg-white/10 hover:text-white"
            >
              <X className="size-4" />
            </button>
            <button
              type="button"
              onClick={send}
              disabled={!imageUrl}
              className="ml-1 flex items-center gap-1.5 rounded-full bg-blue px-3 py-1.5 text-xs font-medium text-white hover:brightness-110 disabled:opacity-40"
            >
              <Send className="size-3.5" /> Send to chat
            </button>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          {phase === 'loading' || !imageUrl ? (
            <p className="text-sm text-white/80">Capturing…</p>
          ) : (
            <div ref={wrapRef} className="relative inline-block max-h-full max-w-full shadow-2xl">
              <img
                ref={imgRef}
                src={imageUrl}
                alt="Snipped area"
                draggable={false}
                className="block max-h-[calc(100vh-7rem)] max-w-full object-contain"
                onLoad={() => redraw()}
              />
              <canvas
                ref={canvasRef}
                className="absolute inset-0 h-full w-full touch-none"
                style={{ cursor: tool === 'text' ? 'text' : 'crosshair' }}
                onPointerDown={onCanvasDown}
                onPointerMove={onCanvasMove}
                onPointerUp={onCanvasUp}
                onPointerCancel={() => setDrawing(null)}
              />
              {textDraft && (
                <input
                  autoFocus
                  value={textDraft.value}
                  onChange={(event) => setTextDraft({ ...textDraft, value: event.target.value })}
                  onKeyDown={(event) => {
                    event.stopPropagation()
                    if (event.key === 'Enter') commitText()
                    if (event.key === 'Escape') setTextDraft(null)
                  }}
                  onBlur={commitText}
                  placeholder="Text…"
                  aria-label="Snip annotation text"
                  className="absolute z-10 rounded bg-black/70 px-1.5 py-0.5 text-sm text-white outline-none"
                  style={{
                    left: textDraft.at.x,
                    top: Math.max(0, textDraft.at.y - 4),
                    color,
                    minWidth: 140,
                  }}
                />
              )}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 cursor-crosshair select-none"
      onMouseDown={(event) => {
        setStart({ x: event.clientX, y: event.clientY })
        setCurrent({ x: event.clientX, y: event.clientY })
      }}
      onMouseMove={(event) => {
        if (start) setCurrent({ x: event.clientX, y: event.clientY })
      }}
      onMouseUp={() => {
        if (rect && rect.width >= 8 && rect.height >= 8) {
          void beginMarkup(rect)
        } else {
          setStart(null)
          setCurrent(null)
        }
      }}
    >
      <p className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-3 py-1 text-xs text-white">
        Drag to snip · Esc cancels
      </p>
      {rect && rect.width > 0 && rect.height > 0 && (
        <div
          className="absolute border-2 border-blue bg-blue/10 shadow-[0_0_0_9999px_rgba(0,0,0,0.4)]"
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        >
          <span className="absolute -bottom-6 left-0 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[11px] text-white">
            {Math.round(rect.width)} × {Math.round(rect.height)}
          </span>
        </div>
      )}
    </div>
  )
}
