// The players x columns x total table the ledger and category views share, in
// both skins. One skeleton, so the phone board and the television cannot drift
// in column handling, in the leader highlight, or in how a missing cell prints.
//
// Cells may be null (a ledger round nobody scored) and print as a middot.

import type { RoomState } from '../../domain/types'
import { formatScore } from '../../lib/format'
import { cx } from '../../lib/cx'
import { entityColor, entityName } from '../roster'
import { teamsOn } from '../../elements/teams'
import { Flash, TvPlayer, sizeFor } from '../tv'
import { PlayerToken } from '../ui'

export interface ScoreColumn {
  key: string
  label: string
  capitalize?: boolean
}

export interface ScoreRow {
  player_id: string
  cells: (number | null)[]
  total: number
}

export function ScoreTable({
  state,
  config = {},
  columns,
  rows,
  leaderIds,
  variant = 'phone',
  size,
  currentKey,
  totalLabel = 'Total',
  readOnly,
  onCell,
}: {
  state: RoomState
  /** The game's config: a row may be a partnership rather than a person. */
  config?: Record<string, unknown>
  columns: ScoreColumn[]
  rows: ScoreRow[]
  leaderIds?: string[]
  variant?: 'phone' | 'tv'
  /** TV font size; defaults to the crowd size for the row count. */
  size?: string
  /** The column the table is currently playing, highlighted on the phone. */
  currentKey?: string
  totalLabel?: string
  readOnly?: boolean
  onCell?: (playerId: string, columnKey: string) => void
}) {
  const tv = variant === 'tv'
  const textSize = size ?? sizeFor(rows.length)
  const leads = (id: string) => leaderIds?.includes(id) ?? false
  const nameOf = (id: string) => entityName(state, config, id)

  return (
    <div className={tv ? 'overflow-x-auto' : 'card overflow-x-auto p-3'}>
      <table className={cx('w-full border-collapse', !tv && 'text-sm')}>
        <thead>
          <tr className={tv ? 'text-left text-xl uppercase tracking-wide text-muted' : undefined}>
            <th
              className={
                tv
                  ? 'py-2 pr-4 font-medium'
                  : 'ruled sticky left-0 bg-[var(--surface)] pr-2 text-left font-medium'
              }
            >
              {teamsOn(config) ? 'Team' : 'Player'}
            </th>
            {columns.map((column) => (
              <th
                key={column.key}
                className={cx(
                  tv ? 'px-3 text-right font-medium' : 'ruled px-2 text-right font-medium',
                  column.capitalize && 'capitalize',
                  !tv && column.key === currentKey && 'text-brass',
                )}
              >
                {column.label}
              </th>
            ))}
            <th className={tv ? 'pl-4 text-right font-medium' : 'ruled px-2 text-right font-medium'}>{totalLabel}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.player_id} className={tv ? 'border-t border-rule' : undefined}>
              <td
                className={
                  tv ? 'py-3 pr-4' : 'ruled sticky left-0 bg-[var(--surface)] py-1.5 pr-2 whitespace-nowrap'
                }
              >
                {tv ? (
                  <TvPlayer state={state} config={config} id={row.player_id} size={textSize} />
                ) : (
                  <span className="flex items-center gap-2">
                    <PlayerToken
                      name={nameOf(row.player_id)}
                      color={entityColor(state, config, row.player_id)}
                      ring={leads(row.player_id)}
                    />
                    <span className="truncate">{nameOf(row.player_id)}</span>
                  </span>
                )}
              </td>
              {row.cells.map((value, index) => (
                <td
                  key={columns[index]?.key ?? index}
                  className={tv ? cx('num px-3 text-right', textSize) : 'ruled p-0.5 text-right'}
                >
                  {tv ? (
                    <Flash value={value}>{value === null ? '\u00b7' : formatScore(value)}</Flash>
                  ) : (
                    <button
                      type="button"
                      disabled={readOnly || !onCell}
                      aria-label={`${nameOf(row.player_id)}, ${columns[index]?.label ?? ''}: ${
                        value === null ? 'not scored' : formatScore(value)
                      }`}
                      onClick={() => onCell?.(row.player_id, columns[index]?.key ?? '')}
                      className={cx(
                        'num h-11 w-full min-w-11 rounded-md text-base',
                        value === null ? 'text-muted' : 'font-semibold',
                        !readOnly && onCell && 'bg-inset',
                      )}
                    >
                      {value === null ? '\u00b7' : formatScore(value)}
                    </button>
                  )}
                </td>
              ))}
              <td
                className={
                  tv
                    ? cx('num pl-4 text-right font-semibold', leads(row.player_id) && 'text-brass', textSize)
                    : 'ruled num px-2 text-right text-lg font-semibold'
                }
              >
                {tv ? <Flash value={row.total}>{formatScore(row.total)}</Flash> : formatScore(row.total)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
