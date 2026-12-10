import { useState } from 'react'
import { roundLedgerView, type LedgerView } from '../../domain/derive'
import { goToRound, setCell, bumpCell } from '../../state/actions'
import { formatScore } from '../../lib/format'
import { Button, PlayerToken } from '../ui'
import { cx } from '../../lib/cx'
import { NumberSheet } from '../NumberSheet'
import { rosterName, type BoardProps } from './types'

/**
 * Players x rounds grid with running totals: the generic ledger, and the same
 * surface behind the freeform engine.
 *
 * A cell opens exact entry, which covers delta entry too -- the field arrives
 * prefilled and the quick jumps add to it. When the template asks for deltas the
 * write is a SCORE_DELTA of the difference rather than an absolute set, so a
 * burst of taps stays commutative and coalesces on the wire.
 */
export function LedgerBoard({ state, game, dispatch, readOnly }: BoardProps) {
  const view = roundLedgerView(game)
  const deltaEntry = game.config.delta_entry === true
  const [editing, setEditing] = useState<{ player: string; round: number } | null>(null)
  const highest = view.rounds.length > 0 ? Math.max(...view.rounds) : 0
  const name = (id: string) => rosterName(state, id)
  const valueOf = (player: string, round: number) =>
    game.rounds.find((r) => r.round === round)?.scores[player] ?? null

  const save = (player: string, round: number, value: number) => {
    const previous = valueOf(player, round) ?? 0
    if (value === previous) return
    if (deltaEntry) dispatch(bumpCell(state, player, round, value - previous))
    else dispatch(setCell(state, game, player, round, value))
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="card overflow-x-auto p-3">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              <th className="ruled sticky left-0 bg-[var(--surface)] pr-2 text-left font-medium">Player</th>
              {view.rounds.map((round) => (
                <th key={round} className={cx('ruled px-2 text-right font-medium', round === game.current_round && 'text-brass')}>
                  {round}
                </th>
              ))}
              <th className="ruled px-2 text-right font-medium">Tot</th>
            </tr>
          </thead>
          <tbody>
            {view.rows.map((row) => (
              <tr key={row.player_id}>
                <td className="ruled sticky left-0 bg-[var(--surface)] py-1.5 pr-2 whitespace-nowrap">
                  <span className="flex items-center gap-2">
                    <PlayerToken
                      name={name(row.player_id)}
                      color={state.roster[row.player_id]?.color}
                      ring={view.leader?.player_ids.includes(row.player_id)}
                    />
                    <span className="truncate">{name(row.player_id)}</span>
                  </span>
                </td>
                {row.cells.map((entry) => (
                  <td key={entry.round} className="ruled p-0.5 text-right">
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => setEditing({ player: row.player_id, round: entry.round })}
                      className={cx(
                        'num h-11 w-full min-w-11 rounded-md text-base',
                        entry.value === null ? 'text-muted' : 'font-semibold',
                        !readOnly && 'bg-inset',
                      )}
                    >
                      {entry.value === null ? '\u00b7' : formatScore(entry.value)}
                    </button>
                  </td>
                ))}
                <td className="ruled num px-2 text-right text-lg font-semibold">{formatScore(row.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="chip">{winHint(view)}</span>
        {view.leader ? (
          <span className="chip text-brass">
            {view.leader.tied ? 'Tied: ' : 'Leading: '}
            {view.leader.player_ids.map(name).join(', ')}
          </span>
        ) : null}
        <Button size="sm" className="ml-auto" disabled={!!readOnly} onClick={() => dispatch(goToRound(game, highest + 1))}>
          Add round
        </Button>
      </div>

      {editing ? (
        <NumberSheet
          title={`${name(editing.player)} \u2014 round ${editing.round}`}
          subtitle={deltaEntry ? 'Quick jumps add to the current score.' : undefined}
          value={valueOf(editing.player, editing.round)}
          onDismiss={() => setEditing(null)}
          onSave={(value) => save(editing.player, editing.round, value)}
        />
      ) : null}
    </div>
  )
}

function winHint(view: LedgerView): string {
  if (view.win_condition === 'target_score' && view.target !== null) return `Closest to ${view.target}`
  if (view.win_condition === 'lowest') return 'Lowest total wins'
  return 'Highest total wins'
}
