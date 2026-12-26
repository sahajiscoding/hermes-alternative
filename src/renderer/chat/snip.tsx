import { useCallback, useEffect, useRef, useState } from 'react'
import { desktopClient } from '../client'

/**
 * The snip overlay (`?snip=1`, opened by the global hotkey): a transparent
 * full-screen window. Drag a rectangle over anything on the primary screen;
 * the main process crops it and opens a chat with the screenshot attached.
 * Esc, or clicking away to another app, cancels.
 */
export default function Snip() {
  const client = window.hermes ? desktopClient(window.hermes) : null
  const [start, setStart] = useState<{ x: number; y: number } | null>(null)
  const [current, setCurrent] = useState<{ x: number; y: number } | null>(null)
  const done = useRef(false)

  // The app's own background would paint over the transparent window.
  useEffect(() => {
    document.documentElement.style.background = 'transparent'
    document.body.style.background = 'transparent'
  }, [])

  const finish = useCallback(
    (rect: { x: number; y: number; width: number; height: number } | null) => {
      if (done.current) return
      done.current = true
      if (!client?.desktop) {
        window.close()
        return
      }
      void client.desktop
        .finishSnip(rect)
        .catch(() => null)
        .finally(() => window.close())
    },
    [client],
  )

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finish(null)
    }
    const onBlur = () => finish(null)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onBlur)
    }
  }, [finish])

  const rect =
    start && current
      ? {
          x: Math.min(start.x, current.x),
          y: Math.min(start.y, current.y),
          width: Math.abs(current.x - start.x),
          height: Math.abs(current.y - start.y),
        }
      : null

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
          finish(rect)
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
