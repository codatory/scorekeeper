import { useState } from 'react'
import { bankView, oddChipOrder, settlement, splitPot } from '../../elements/bank'
import {
  awardPot,
  bet,
  buyIn,
  cashOut,
  fold,
  nextRound,
  postBlinds,
  transfer,
} from '../../state/actions'
import { NumberSheet } from '../NumberSheet'
import { entityName } from '../roster'
import { BankSeat, SettlementList } from '../elements/Bank'
import { Button, Field, Select, TextInput } from '../ui'
import type { BoardProps } from './types'

/**
 * Chips, pots and the settlement. A thin shell: the seat and the settlement list
 * are element widgets the television shares, and every write is an existing score
 * event on a named track, so undo and the offline outbox work unchanged.
 */
export function BankBoard({ state, game, dispatch, readOnly }: BoardProps) {
  const view = bankView(game)
  const [sheet, setSheet] = useState<{ player: string; kind: 'buy_in' | 'bet' | 'cash_out' } | null>(null)
  const [from, setFrom] = useState(game.participants[0] ?? '')
  const [to, setTo] = useState(game.participants[1] ?? '')
  const [amount, setAmount] = useState('')
  const transfers = settlement(view.rows)
  const poker = view.mode === 'poker'
  // A rebuy while chips are in the middle is refused at the table, not in the
  // reducer: the reducer still folds a buy-in safely whenever it arrives, so a
  // peer that disagrees cannot corrupt the stacks. Between hands it is allowed.
  const handLive = poker && view.pot > 0

  const send = (actions: ReturnType<typeof buyIn>[]) => {
    for (const action of actions) dispatch(action)
  }

  const save = (value: number) => {
    if (!sheet || value === 0) return
    if (sheet.kind === 'buy_in') dispatch(buyIn(state, sheet.player, value))
    else if (sheet.kind === 'bet') dispatch(bet(state, game, sheet.player, value))
    else dispatch(cashOut(state, sheet.player, value))
  }

  const award = (potIndex: number) => {
    const pot = view.side_pots[potIndex]
    if (!pot) return
    const order = oddChipOrder(game, pot.eligible)
    send(awardPot(state, view.hand, splitPot(pot.amount, pot.eligible, order)))
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="card flex flex-wrap items-center gap-2 p-3">
        <span className="display text-2xl">
          <span className="mr-1 text-brass" aria-hidden="true">
            &#9830;
          </span>
          Hand {view.hand}
        </span>
        {poker ? <span className="chip num">Pot {view.pot}</span> : <span className="chip">Transfers</span>}
        {!readOnly ? (
          <>
            {poker ? (
              <Button size="sm" onClick={() => send(postBlinds(state, game))}>
                Post blinds
              </Button>
            ) : null}
            <Button size="sm" className="ml-auto" onClick={() => dispatch(nextRound(game))}>
              Next hand
            </Button>
          </>
        ) : null}
      </div>

      {view.rows.map((row) => (
        <BankSeat
          key={row.player_id}
          state={state}
          game={game}
          row={row}
          readOnly={readOnly}
          onBuyIn={(player) => dispatch(buyIn(state, player, view.config.starting_stack))}
          onBet={(player) => setSheet({ player, kind: 'bet' })}
          onFold={(player) => dispatch(fold(state, game, player))}
          onCashOut={(player) => setSheet({ player, kind: 'cash_out' })}
          rebuyBlocked={handLive}
        />
      ))}

      {poker && view.side_pots.length > 0 ? (
        <div className="card flex flex-col gap-2 p-3">
          <h3 className="display text-lg">Pots</h3>
          {view.side_pots.map((pot, index) => (
            <div key={index} className="ruled flex flex-wrap items-center gap-2 py-2">
              <span className="num text-xl font-semibold">{pot.amount}</span>
              <span className="min-w-0 flex-1 truncate text-sm text-muted">
                {pot.eligible.length > 0
                  ? pot.eligible.map((id) => entityName(state, game.config, id)).join(', ')
                  : 'everybody folded — award it by hand'}
              </span>
              {!readOnly && pot.eligible.length > 0 ? (
                <Button size="sm" onClick={() => award(index)}>
                  {pot.eligible.length > 1 ? 'Split' : 'Award'}
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {!poker && !readOnly ? (
        <div className="card grid gap-2 p-3 sm:grid-cols-[1fr_1fr_auto_auto]">
          <Field label="From">
            <Select value={from} onChange={(event) => setFrom(event.target.value)}>
              {game.participants.map((id) => (
                <option key={id} value={id}>
                  {entityName(state, game.config, id)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="To">
            <Select value={to} onChange={(event) => setTo(event.target.value)}>
              {game.participants.map((id) => (
                <option key={id} value={id}>
                  {entityName(state, game.config, id)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Amount">
            <TextInput inputMode="numeric" value={amount} onChange={(event) => setAmount(event.target.value)} />
          </Field>
          <div className="flex items-end">
            <Button
              size="sm"
              disabled={from === to || from === '' || to === '' || !Number.isFinite(Number(amount)) || Number(amount) <= 0}
              onClick={() => {
                send(transfer(state, from, to, Math.trunc(Number(amount))))
                setAmount('')
              }}
            >
              Transfer
            </Button>
          </div>
        </div>
      ) : null}

      <div className="card p-3">
        <h3 className="display mb-1 text-lg">Settle up</h3>
        <p className="mb-2 text-xs text-muted">Who pays whom to zero the night out. Buy-ins against final stacks.</p>
        <SettlementList state={state} game={game} transfers={transfers} />
      </div>

      {sheet ? (
        <NumberSheet
          title={`${entityName(state, game.config, sheet.player)} — ${
            sheet.kind === 'buy_in' ? 'buy in' : sheet.kind === 'bet' ? 'bet' : 'cash out'
          }`}
          value={sheet.kind === 'buy_in' ? view.config.starting_stack : 0}
          onDismiss={() => setSheet(null)}
          onSave={save}
        />
      ) : null}
    </div>
  )
}
