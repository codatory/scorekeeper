// The bank element's widgets: a seat's chips in both skins, and the settlement
// that ends the night. The settlement is the differentiator, so it is a panel of
// its own rather than a footnote.

import type { ActiveGame, RoomState } from '../../domain/types'
import { bankView, chipBreakdown, settlement, type BankRow, type SettlementTransfer } from '../../elements/bank'
import { formatScore } from '../../lib/format'
import { cx } from '../../lib/cx'
import { entityColor, entityName } from '../roster'
import { Flash, TvPlayer, columnsFor, sizeFor } from '../tv'
import { Button, PlayerToken } from '../ui'

export function BankSeat({
  state,
  game,
  row,
  denominations,
  readOnly,
  rebuyBlocked,
  onBuyIn,
  onBet,
  onFold,
  onCashOut,
}: {
  state: RoomState
  game: ActiveGame
  row: BankRow
  /** From the view the board already computed, rather than re-deriving per seat. */
  denominations: number[]
  readOnly?: boolean
  /** Chips are in the middle: a rebuy waits for the hand to be awarded. */
  rebuyBlocked?: boolean
  onBuyIn: (playerId: string) => void
  onBet: (playerId: string) => void
  onFold: (playerId: string) => void
  onCashOut: (playerId: string) => void
}) {
  const name = entityName(state, game.config, row.player_id)
  const chips = chipBreakdown(row.stack, denominations)
  const negative = row.stack < 0

  return (
    <div className="card p-3">
      <div className="flex items-center gap-3">
        <PlayerToken name={name} color={entityColor(state, game.config, row.player_id)} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{name}</div>
          <div className="text-xs text-muted">
            in {formatScore(row.buy_in)}
            {row.cash_out > 0 ? ` · out ${formatScore(row.cash_out)}` : ''}
            {row.folded ? ' · folded' : ''}
          </div>
        </div>
        <div className="text-right">
          <div className={cx('num text-3xl font-semibold', negative && 'text-crimson')}>{formatScore(row.stack)}</div>
          {row.bet > 0 ? <div className="num text-xs text-muted">bet {formatScore(row.bet)}</div> : null}
        </div>
      </div>

      {chips.length > 0 ? (
        <div className="mt-1 flex flex-wrap gap-1 text-xs text-muted">
          {chips.map((chip) => (
            <span key={chip.value} className="chip num px-2 py-0">
              {chip.count}×{chip.value}
            </span>
          ))}
        </div>
      ) : null}

      {!readOnly ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={rebuyBlocked} onClick={() => onBuyIn(row.player_id)}>
            Buy in
          </Button>
          <Button size="sm" disabled={row.folded} onClick={() => onBet(row.player_id)}>
            Bet
          </Button>
          <Button size="sm" variant="quiet" disabled={row.folded} onClick={() => onFold(row.player_id)}>
            Fold
          </Button>
          <Button size="sm" variant="quiet" disabled={row.folded} onClick={() => onCashOut(row.player_id)}>
            Cash out
          </Button>
          {rebuyBlocked ? <span className="text-xs text-muted">Rebuy waits for the pot to be awarded.</span> : null}
        </div>
      ) : null}
    </div>
  )
}

/** Who pays whom. Greedy, and it zeroes everyone out -- see settlement(). */
export function SettlementList({
  state,
  game,
  transfers,
}: {
  state: RoomState
  game: ActiveGame
  transfers: SettlementTransfer[]
}) {
  if (transfers.length === 0) {
    return <p className="text-sm text-muted">Nobody owes anybody yet.</p>
  }
  return (
    <ol className="flex flex-col gap-1">
      {transfers.map((transfer, index) => (
        <li key={`${transfer.from}-${transfer.to}-${index}`} className="ruled flex items-baseline gap-2 py-1.5 text-sm">
          <span className="min-w-0 flex-1 truncate">
            {entityName(state, game.config, transfer.from)}
            <span className="text-muted"> pays </span>
            {entityName(state, game.config, transfer.to)}
          </span>
          <span className="num text-lg font-semibold">{formatScore(transfer.amount)}</span>
        </li>
      ))}
    </ol>
  )
}

export function BankTv({ state, game }: { state: RoomState; game: ActiveGame }) {
  const view = bankView(game)
  const size = sizeFor(view.rows.length)
  const transfers = settlement(view.rows)

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline gap-4">
        <h2 className="display text-5xl">
          <span className="mr-2 text-brass" aria-hidden="true">
            &#9830;
          </span>
          Hand {view.hand}
        </h2>
        {view.mode === 'poker' ? <span className="pill num text-2xl">Pot {formatScore(view.pot)}</span> : null}
        {view.side_pots.length > 1 ? <span className="pill text-xl">{view.side_pots.length} pots</span> : null}
      </div>

      <div className={cx('grid gap-4', columnsFor(view.rows.length))}>
        {view.rows.map((row) => (
          <div key={row.player_id} className="card flex flex-col items-center gap-2 p-5">
            <TvPlayer state={state} config={game.config} id={row.player_id} />
            <Flash value={row.stack} className={cx('num text-7xl font-semibold', row.stack < 0 && 'text-crimson', size)}>
              {formatScore(row.stack)}
            </Flash>
            <span className="text-lg text-muted">
              {row.folded ? 'folded' : `bet ${formatScore(row.bet)}`}
              {` · net ${formatScore(row.net)}`}
            </span>
          </div>
        ))}
      </div>

      {transfers.length > 0 ? (
        <div className="card p-5">
          <h3 className="display mb-2 text-3xl">Settle up</h3>
          <SettlementList state={state} game={game} transfers={transfers} />
        </div>
      ) : null}
    </div>
  )
}
