import { useId, type ReactNode } from 'react'
import type { ChatMode } from '../../shared/types'
import { cn } from '../lib/utils'

// Printed colours, so a stamp looks the same in both themes, as it would on paper.
const PAPER = '#f4f6fb'
const NAVY = '#16203a'

const WIDTH = 80
const HEIGHT = 96
const EDGE = perforated(WIDTH, HEIGHT, 8, 2.6)

/** Clockwise outline with a half-round notch every `pitch`, and a quarter at each corner. */
function perforated(width: number, height: number, pitch: number, radius: number): string {
  const sides = [
    { length: width, x: 1, y: 0 },
    { length: height, x: 0, y: 1 },
    { length: width, x: -1, y: 0 },
    { length: height, x: 0, y: -1 },
  ]
  let [cornerX, cornerY] = [0, 0]
  let path = `M${radius} 0`
  sides.forEach(({ length, x, y }, side) => {
    const at = (distance: number) => `${cornerX + x * distance} ${cornerY + y * distance}`
    for (let notch = pitch; notch < length; notch += pitch) {
      path += `L${at(notch - radius)}A${radius} ${radius} 0 0 0 ${at(notch + radius)}`
    }
    path += `L${at(length - radius)}`
    cornerX += x * length
    cornerY += y * length
    const next = sides[(side + 1) % sides.length]
    path += `A${radius} ${radius} 0 0 0 ${cornerX + next.x * radius} ${cornerY + next.y * radius}`
  })
  return `${path}Z`
}

/** Six triangles around one point. */
const HEXAGON = Array.from({ length: 6 }, (_, index) => {
  const corner = (step: number) => {
    const angle = (Math.PI / 3) * step - Math.PI / 2
    return `${(40 + 26 * Math.cos(angle)).toFixed(2)} ${(48 + 26 * Math.sin(angle)).toFixed(2)}`
  }
  return `M40 48L${corner(index)}L${corner(index + 1)}Z`
})
const HEXAGON_INKS = [PAPER, '#ffd98a', NAVY, '#b8720a', '#fff0cc', '#3a4a78']

const ART: Record<ChatMode, { ground: string; art: (id: string) => ReactNode }> = {
  // The Hermes wing
  standard: {
    ground: '#2b58cf',
    art: () => (
      <>
        <path fill={PAPER} d="M17 27h46l-9.5 13H17z" />
        <path fill="#a9c1ff" d="M17 44h33.5L41 57H17z" />
        <path fill="#ff8a93" d="M17 61h21l-9.5 13H17z" />
      </>
    ),
  },
  // A pair of compasses: drawn on purpose
  larp: {
    ground: '#c92f48',
    art: () => (
      <g fill="none" stroke={PAPER} strokeLinecap="round" strokeLinejoin="round">
        <path stroke="#ffb0b8" strokeWidth="3" d="M17 45a28 28 0 0 0 46 29" />
        <path strokeWidth="4.5" d="M41 28 27 70M41 28l18 47M33.5 51h16.5" />
        <circle cx="41" cy="24" r="5" fill={PAPER} stroke="none" />
      </g>
    ),
  },
  '67': {
    ground: '#e4a322',
    art: () => HEXAGON.map((path, index) => <path key={path} d={path} fill={HEXAGON_INKS[index]} />),
  },
  // Something whole, cracked in two
  'crash-out': {
    ground: NAVY,
    art: (id) => (
      <>
        <clipPath id={`${id}l`}>
          <path d="M0 0h45L35 36l12 11-13 15 8 34H0z" />
        </clipPath>
        <clipPath id={`${id}r`}>
          <path d="M80 0H45L35 36l12 11-13 15 8 34h38z" />
        </clipPath>
        <g transform="translate(-2.5 -3)">
          <circle cx="40" cy="48" r="23" fill="#ff6b78" clipPath={`url(#${id}l)`} />
        </g>
        <g transform="translate(3.5 4)">
          <circle cx="40" cy="48" r="23" fill="#ff9aa2" clipPath={`url(#${id}r)`} />
        </g>
      </>
    ),
  },
}

/** The picture for a mode. Always shown next to its name or a label. */
export function Stamp({ mode, className }: { mode: ChatMode; className?: string }) {
  const id = useId()
  const { ground, art } = ART[mode]
  return (
    <svg aria-hidden viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className={cn('shrink-0', className)}>
      <path d={EDGE} fill={PAPER} />
      <rect x="7" y="7" width="66" height="82" fill={ground} />
      {art(id)}
    </svg>
  )
}

/** The same picture at text size, where perforations would only be noise. */
export function MiniStamp({ mode, className }: { mode: ChatMode; className?: string }) {
  const id = useId()
  const { ground, art } = ART[mode]
  return (
    <svg aria-hidden viewBox="7 13 66 70" className={cn('size-4 shrink-0 rounded-[3px]', className)}>
      <rect x="7" y="13" width="66" height="70" fill={ground} />
      {art(id)}
    </svg>
  )
}
