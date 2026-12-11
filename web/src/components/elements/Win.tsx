// The win element's widgets: how the game is won, who is ahead, and the banner
// that says play has reached its end.

import type { RoomState } from '../../domain/types'
import type { LedgerView } from '../../elements/rounds'
import type { GameOverReport, Leader } from '../../elements/win'
import { entityName } from '../roster'

export function WinHint({ view }: { view: LedgerView }) {
  return <span className="chip">{winHint(view)}</span>
}

function winHint(view: LedgerView): string {
  if (view.win_condition === 'target_score' && view.target !== null) return `Closest to ${view.target}`
  if (view.win_condition === 'lowest') return 'Lowest total wins'
  return 'Highest total wins'
}

export function LeaderChip({
  state,
  config = {},
  leader,
}: {
  state: RoomState
  config?: Record<string, unknown>
  leader: Leader | null
}) {
  if (!leader) return null
  return (
    <span className="chip text-brass">
      {leader.tied ? 'Tied: ' : 'Leading: '}
      {leader.player_ids.map((id) => entityName(state, config, id)).join(', ')}
    </span>
  )
}

/**
 * Detection, not an event: reaching the threshold ends play, but finishing is
 * still an explicit tap so two offline phones cannot race to credit the ledger.
 */
export function GameOverBanner({
  state,
  config = {},
  report,
}: {
  state: RoomState
  config?: Record<string, unknown>
  report: GameOverReport | null
}) {
  if (!report || !report.over) return null
  const names = report.reached.map((id) => entityName(state, config, id)).join(' and ')
  return (
    <div role="status" className="card border-brass p-3 text-sm">
      <span className="font-medium">Game over at {report.threshold}</span> &mdash; {names} reached it. Finish the
      game to credit the evening.
    </div>
  )
}
