// The categories element's widgets: the end-of-game sheet in both skins.
//
// The phone reads categories down the side and players across; the television
// reads players down the side, because a 10-foot view is scanned by row. Both
// come from the same derived view, so the totals cannot disagree.

import type { ActiveGame, RoomState } from '../../domain/types'
import { categoryTallyView, type CategoryRow, type CategoryView } from '../../elements/categories'
import { formatScore } from '../../lib/format'
import { cx } from '../../lib/cx'
import { entityName } from '../roster'
import { ScoreTable } from './ScoreTable'

/** Underscores are a config convention, not a word a player should read. */
export function categoryLabel(category: string): string {
  return category.replace(/_/g, ' ')
}

/**
 * One cell's value, the one way. The sheet indexes rows for its grid; the board
 * looks up the single cell it is editing. Both read the value through here so
 * the fallback cannot drift between them.
 */
export function categoryCell(row: CategoryRow | undefined, category: string): number {
  return row?.values[category] ?? 0
}

export function CategorySheet({
  state,
  config = {},
  view,
  readOnly,
  onCell,
}: {
  state: RoomState
  config?: Record<string, unknown>
  view: CategoryView
  readOnly?: boolean
  onCell: (playerId: string, category: string) => void
}) {
  // One index per render instead of a find per cell: the grid is players x
  // categories, and a lookup each way was quadratic in the table size.
  const rowByPlayer = new Map(view.rows.map((row) => [row.player_id, row]))
  const valueOf = (player: string, category: string) => categoryCell(rowByPlayer.get(player), category)

  return (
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
                {entityName(state, config, row.player_id)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {view.categories.map((category) => (
            <tr key={category}>
              <td className="ruled sticky left-0 bg-[var(--surface)] py-1.5 pr-2 capitalize whitespace-nowrap">
                {categoryLabel(category)}
              </td>
              {view.rows.map((row) => (
                <td key={row.player_id} className="ruled p-0.5 text-right">
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => onCell(row.player_id, category)}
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
  )
}

export function CategoryTv({ state, game }: { state: RoomState; game: ActiveGame }) {
  const view = categoryTallyView(game)
  return (
    <ScoreTable
      state={state}
      config={game.config}
      variant="tv"
      columns={view.categories.map((category) => ({
        key: category,
        label: categoryLabel(category),
        capitalize: true,
      }))}
      rows={view.rows.map((row) => ({
        player_id: row.player_id,
        cells: view.categories.map((category) => row.values[category] ?? 0),
        total: row.total,
      }))}
      leaderIds={view.leader?.player_ids}
    />
  )
}
