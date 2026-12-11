// The rounds element's widgets: the ledger grid in both skins. The win hint,
// leader chip and end-of-game banner belong to the win element, next door.

import type { ActiveGame, RoomState } from '../../domain/types'
import { roundLabelsOf, roundLedgerView, type LedgerView } from '../../elements/rounds'
import { ScoreTable, type ScoreColumn, type ScoreRow } from './ScoreTable'

export function ledgerColumns(view: LedgerView, config: Record<string, unknown>): ScoreColumn[] {
  // One parse per render, not one per column.
  const labels = roundLabelsOf(config)
  return view.rounds.map((round) => ({ key: String(round), label: labels[round - 1] ?? String(round) }))
}

export function ledgerRows(view: LedgerView): ScoreRow[] {
  return view.rows.map((row) => ({
    player_id: row.player_id,
    cells: row.cells.map((cell) => cell.value),
    total: row.total,
  }))
}

/** The television keeps the last nine rounds: a poster, not a spreadsheet. */
export function LedgerTv({ state, game }: { state: RoomState; game: ActiveGame }) {
  const view = roundLedgerView(game)
  const rounds = view.rounds.slice(-9)
  const visible = new Set(rounds)
  // The same column/row mapping the phone uses, over the trimmed window, so the
  // two skins cannot drift in labels or in how a missing cell is carried.
  const windowed: LedgerView = {
    ...view,
    rounds,
    rows: view.rows.map((row) => ({ ...row, cells: row.cells.filter((cell) => visible.has(cell.round)) })),
  }
  return (
    <ScoreTable
      state={state}
      config={game.config}
      variant="tv"
      columns={ledgerColumns(windowed, game.config)}
      rows={ledgerRows(windowed)}
      leaderIds={view.leader?.player_ids}
    />
  )
}
