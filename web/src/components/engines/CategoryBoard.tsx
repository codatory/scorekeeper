import { useEffect, useState } from 'react'
import { categoryTallyView } from '../../domain/derive'
import { bumpTrack } from '../../state/actions'
import { formatScore } from '../../lib/format'
import { PlayerToken } from '../ui'
import { cx } from '../../lib/cx'
import { NumberSheet } from '../NumberSheet'
import { rosterName, type BoardProps } from './types'

/**
 * End-of-game sheet for the engine-building games: categories down the side,
 * players across the top, and a total row that decides it.
 */
export function CategoryBoard({ state, game, dispatch, readOnly }: BoardProps) {
  const view = categoryTallyView(game)
  const [editing, setEditing] = useState<{ player: string; category: string } | null>(null)
  const name = (id: string) => rosterName(state, id)
  const label = (category: string) => category.replace(/_/g, ' ')
  // One index per render instead of a find per cell: the grid is players x
  // categories, and a lookup each way was quadratic in the table size.
  const rowByPlayer = new Map(view.rows.map((row) => [row.player_id, row]))
  const valueOf = (player: string, category: string) =>
    rowByPlayer.get(player)?.values[category] ?? 0

  // A board that turns read-only under an open editor (the game moved on, a
  // phone became a spectator) must not keep a sheet that can still dispatch.
  useEffect(() => {
    if (readOnly) setEditing(null)
  }, [readOnly])

  if (view.categories.length === 0) {
    return <p className="text-sm text-muted">This template has no categories. Start it again with a category list.</p>
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="card overflow-x-auto p-3">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              <th className="ruled sticky left-0 bg-[var(--surface)] pr-2 text-left font-medium">Category</th>
              {/* Header, body and total all iterate view.rows -- the derived
                  source -- so a column can never land under the wrong player
                  if the roster and the derived view ever disagree. */}
              {view.rows.map((row) => (
                <th key={row.player_id} className="ruled px-2 text-right font-medium">
                  {name(row.player_id)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.categories.map((category) => (
              <tr key={category}>
                <td className="ruled sticky left-0 bg-[var(--surface)] py-1.5 pr-2 capitalize whitespace-nowrap">
                  {label(category)}
                </td>
                {view.rows.map((row) => (
                  <td key={row.player_id} className="ruled p-0.5 text-right">
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => setEditing({ player: row.player_id, category })}
                      className={cx(
                        'num h-11 w-full min-w-12 rounded-md',
                        !readOnly && 'bg-inset',
                        valueOf(row.player_id, category) === 0 ? 'text-muted' : 'font-semibold',
                      )}
                    >
                      {formatScore(valueOf(row.player_id, category))}
                    </button>
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <td className="sticky left-0 bg-[var(--surface)] py-2 pr-2 font-medium">Total</td>
              {view.rows.map((row) => (
                <td
                  key={row.player_id}
                  className={cx(
                    'num px-2 text-right text-xl font-semibold',
                    view.leader?.player_ids.includes(row.player_id) && 'text-brass',
                  )}
                >
                  {formatScore(row.total)}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap gap-2">
        {game.participants.map((id) => (
          <span key={id} className="chip">
            <PlayerToken name={name(id)} color={state.roster[id]?.color} />
            {name(id)}
          </span>
        ))}
      </div>

      {editing ? (
        <NumberSheet
          title={`${name(editing.player)} \u2014 ${label(editing.category)}`}
          value={valueOf(editing.player, editing.category)}
          onDismiss={() => setEditing(null)}
          onSave={(value) => {
            const previous = valueOf(editing.player, editing.category)
            if (value !== previous) dispatch(bumpTrack(state, editing.player, editing.category, value - previous))
          }}
        />
      ) : null}
    </div>
  )
}
