// The upper-section bonus widget: who earned the +35, or why it is not running.

import type { RoomState } from '../../domain/types'
import { UPPER_BONUS, UPPER_THRESHOLD } from '../../elements/upperBonus'
import { rosterName } from '../roster'

export function UpperBonusChip({
  state,
  active,
  bonus,
  note,
}: {
  state: RoomState
  /** False when the rule is switched off or cannot run; the chip then says nothing. */
  active: boolean
  bonus: Record<string, number>
  note: string | null
}) {
  if (note) return <span className="chip text-muted">{note}</span>
  if (!active) return null
  const earned = Object.entries(bonus).filter(([, points]) => points > 0)
  if (earned.length === 0) {
    return <span className="chip text-muted">Upper bonus: +{UPPER_BONUS} at {UPPER_THRESHOLD}</span>
  }
  return (
    <span className="chip text-brass">
      Upper bonus +{UPPER_BONUS}: {earned.map(([id]) => rosterName(state, id)).join(', ')}
    </span>
  )
}
