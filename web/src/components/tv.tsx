// Television presentation primitives: the 10-foot skin every element widget
// shares, so a phone board and its TV counterpart cannot drift in sizing or in
// the way a missing roster row is printed.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { RoomState } from '../domain/types'
import { entityColor, entityName } from './roster'
import { PlayerToken } from './ui'
import { cx } from '../lib/cx'

/**
 * Token and name, the one way, so a roster row that went missing cannot show a
 * raw id on one view and a name on the next. Anything extra (the dealer chip)
 * rides along inside the same row.
 */
export function TvPlayer({
  state,
  config = {},
  id,
  size = 'text-2xl',
  children,
}: {
  state: RoomState
  /** The game's config, when the seat might be one the table owns rather than a person. */
  config?: Record<string, unknown>
  id: string
  size?: string
  children?: ReactNode
}) {
  return (
    <span className="flex items-center gap-3">
      <PlayerToken name={entityName(state, config, id)} color={entityColor(state, config, id)} large />
      <span className={cx('truncate', size)}>{entityName(state, config, id)}</span>
      {children}
    </span>
  )
}

/** Re-mounts its span when the value changes so the highlight animation replays. */
export function Flash({
  value,
  children,
  className,
}: {
  value: number | string | null
  children: ReactNode
  className?: string
}) {
  const previous = useRef(value)
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    if (previous.current === value) return
    previous.current = value
    setNonce((n) => n + 1)
    const timer = setTimeout(() => setNonce(0), 900)
    return () => clearTimeout(timer)
  }, [value])
  return (
    <span key={nonce} className={cx(nonce > 0 && 'flash', className)}>
      {children}
    </span>
  )
}

/** Font size follows the crowd: 2 players get a poster, 12 get a table. */
export function sizeFor(count: number): string {
  if (count <= 3) return 'text-6xl'
  if (count <= 5) return 'text-5xl'
  if (count <= 8) return 'text-4xl'
  return 'text-3xl'
}

/** ...and so do the counter tiles. */
export function columnsFor(count: number): string {
  if (count <= 4) return 'grid-cols-2'
  if (count <= 9) return 'grid-cols-3'
  return 'grid-cols-4'
}
