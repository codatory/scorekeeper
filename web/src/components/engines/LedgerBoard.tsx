import { useState } from 'react'
import { hasElement } from '../../elements'
import { moonEnabled, moonTotal, queenOfSpadesOf } from '../../elements/moon'
import { roundCountOf, roundLedgerView } from '../../elements/rounds'
import { gameOverReport } from '../../elements/win'
import { bumpCell, goToRound, setCell } from '../../state/actions'
import { elementsFor } from '../../templates'
import { Button } from '../ui'
import { NumberSheet } from '../NumberSheet'
import { rosterName } from '../roster'
import { ledgerColumns, ledgerRows } from '../elements/Rounds'
import { ScoreTable } from '../elements/ScoreTable'
import { UpperBonusChip } from '../elements/UpperBonus'
import { GameOverBanner, LeaderChip, WinHint } from '../elements/Win'
import type { BoardProps } from './types'

/**
 * Players x rounds grid with running totals: the generic ledger, and the same
 * surface behind the freeform engine. A thin shell -- the grid, the win hint and
 * the leader chip are element widgets the television shares.
 *
 * A cell opens exact entry, which covers delta entry too. When the template asks
 * for deltas the write is a SCORE_DELTA of the difference rather than an absolute
 * set, so a burst of taps stays commutative and coalesces on the wire.
 */
export function LedgerBoard({ state, game, dispatch, readOnly }: BoardProps) {
  const view = roundLedgerView(game)
  const uses = elementsFor(game)
  const deltaEntry = game.config.delta_entry === true
  const configured = roundCountOf(game.config)
  const [editing, setEditing] = useState<{ player: string; round: number } | null>(null)
  const highest = view.rounds.length > 0 ? Math.max(...view.rounds) : 0
  const atLimit = configured > 0 && highest >= configured
  const valueOf = (player: string, round: number) =>
    game.rounds.find((r) => r.round === round)?.scores[player] ?? null

  const save = (player: string, round: number, value: number) => {
    const previous = valueOf(player, round) ?? 0
    if (value === previous) return
    if (deltaEntry) dispatch(bumpCell(state, player, round, value - previous))
    else dispatch(setCell(state, game, player, round, value))
  }

  const over = gameOverReport(
    game.config,
    view.rows.map((row) => ({ player_id: row.player_id, value: row.total })),
  )
  const moon = hasElement(uses, 'moon')
  // The queen is a jump a Hearts round actually reaches for; the moon is one tap
  // that writes the negative total the house rule documents. A zero penalty would
  // render two no-op buttons, so non-positive jumps are dropped.
  const quick = moon ? [1, 5, 10, queenOfSpadesOf(game.config)].filter((n) => n > 0) : undefined
  const moonAction =
    moon && moonEnabled(game.config) && editing
      ? {
          label: `Shot the moon (\u2212${moonTotal(game.config)})`,
          onPick: () => save(editing.player, editing.round, -moonTotal(game.config)),
        }
      : undefined

  const columns = ledgerColumns(view, game.config)
  // The sheet names the column the player tapped, which is a category name on a
  // labelled sheet and a round number otherwise.
  const columnLabel = columns.find((column) => column.key === String(editing?.round))?.label
  const sheetTitle = editing
    ? `${rosterName(state, editing.player)} \u2014 ${
        columnLabel && columnLabel !== String(editing.round) ? columnLabel : `round ${editing.round}`
      }`
    : ''

  return (
    <div className="flex flex-col gap-3">
      <GameOverBanner state={state} report={over} />

      <ScoreTable
        state={state}
        columns={columns}
        rows={ledgerRows(view)}
        leaderIds={view.leader?.player_ids}
        currentKey={String(game.current_round)}
        totalLabel="Tot"
        readOnly={readOnly}
        onCell={(player, key) => setEditing({ player, round: Number(key) })}
      />

      <div className="flex flex-wrap items-center gap-2">
        <WinHint view={view} />
        <LeaderChip state={state} leader={view.leader} />
        {hasElement(uses, 'upper_bonus') ? (
          <UpperBonusChip state={state} active={view.bonus_active} bonus={view.bonus} note={view.bonus_note} />
        ) : null}
        <Button
          size="sm"
          className="ml-auto"
          disabled={!!readOnly || atLimit}
          onClick={() => dispatch(goToRound(game, highest + 1))}
        >
          Add round
        </Button>
      </div>
      {atLimit ? <p className="text-xs text-muted">All {configured} rounds are on the sheet.</p> : null}

      {editing ? (
        <NumberSheet
          title={sheetTitle}
          subtitle={deltaEntry ? 'Quick jumps add to the current score.' : undefined}
          value={valueOf(editing.player, editing.round)}
          quick={quick}
          action={moonAction}
          onDismiss={() => setEditing(null)}
          onSave={(value) => save(editing.player, editing.round, value)}
        />
      ) : null}
    </div>
  )
}
