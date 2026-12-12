import { useEffect, useState } from 'react'
import { bankView, potAwards, settlement } from '../../elements/bank'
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
import { NumberSheet, wholeNumber } from '../NumberSheet'
import { entityName } from '../roster'
import { formatScore } from '../../lib/format'
import { BankSeat, SettlementList } from '../elements/Bank'
import { Button, Field, Select, TextInput } from '../ui'
import type { BoardProps } from './types'

/** A ceiling on a typed transfer: a whole night's bank is not a bigger number. */
const MAX_TRANSFER = 1_000_000

/**
 * Chips, pots and the settlement. A thin shell: the seat and the settlement list
 * are element widgets the television shares, and every write is an existing score
 * event on a named track, so undo and the offline outbox work unchanged.
 */
export function BankBoard({ state, game, dispatch, readOnly }: BoardProps) {
  const view = bankView(game)
  const [sheet, setSheet] = useState<{ player: string; kind: 'bet' | 'cash_out' } | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [deadSeat, setDeadSeat] = useState('')
  const transfers = settlement(view.rows)
  const poker = view.mode === 'poker'
  // A rebuy while chips are in the middle is refused at the table, not in the
  // reducer: the reducer still folds a buy-in safely whenever it arrives, so a
  // peer that disagrees cannot corrupt the stacks. Between hands it is allowed.
  const handLive = poker && view.pot > 0
  const blindsPosted = view.rows.some((row) => row.bet > 0)
  // Seats come and go between hands; a select seeded once at mount would keep an
  // id that is no longer in the game and move chips to a player who left.
  const seats = game.participants
  const fromSeat = seats.includes(from) ? from : (seats[0] ?? '')
  const toSeat = seats.includes(to) ? to : (seats[1] ?? seats[0] ?? '')
  const deadPot = view.side_pots.some((pot) => pot.eligible.length === 0)
  const awardable = view.pot > 0 && (!deadPot || seats.includes(deadSeat))
  // The same whole-number contract as the entry sheet, with a ceiling: one extra
  // keystroke must not write an irreversible two-event ledger transfer.
  const transferAmount = wholeNumber(amount)
  const transferOk =
    transferAmount !== null && transferAmount > 0 && transferAmount <= MAX_TRANSFER && fromSeat !== toSeat

  // A spectator whose phone turns read-only mid-edit must not still be able to
  // save: the same guard CategoryBoard applies.
  useEffect(() => {
    if (readOnly) setSheet(null)
  }, [readOnly])

  const send = (actions: ReturnType<typeof buyIn>[]) => {
    for (const action of actions) dispatch(action)
  }

  const save = (value: number) => {
    if (!sheet || value === 0) return
    if (sheet.kind === 'bet') dispatch(bet(state, game, sheet.player, value))
    else dispatch(cashOut(state, sheet.player, value))
  }

  // Every slice at once: the pot is bets minus awards, so paying it out empties
  // it and the button disables itself. A per-slice button would stay live after
  // its slice was paid and a second tap would double the winner's stack.
  const award = () => {
    if (!awardable) return
    send(awardPot(state, view.hand, potAwards(game, view, deadPot ? deadSeat : null)))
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
              <Button size="sm" disabled={blindsPosted} onClick={() => send(postBlinds(state, game))}>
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
          denominations={view.config.denominations}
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
          {view.side_pots.map((pot) => (
            <div
              key={`${pot.amount}:${pot.eligible.join('|')}`}
              className="ruled flex flex-wrap items-center gap-2 py-2"
            >
              <span className="num text-xl font-semibold">{formatScore(pot.amount)}</span>
              <span className="min-w-0 flex-1 truncate text-sm text-muted">
                {pot.eligible.length > 0
                  ? pot.eligible.map((id) => entityName(state, game.config, id)).join(', ')
                  : 'everybody folded — the table names who takes it'}
              </span>
            </div>
          ))}
          {!readOnly ? (
            <div className="flex flex-wrap items-end gap-2">
              {deadPot ? (
                <Field label="Dead pot to">
                  <Select value={deadSeat} onChange={(event) => setDeadSeat(event.target.value)}>
                    <option value="">choose a seat</option>
                    {seats.map((id) => (
                      <option key={id} value={id}>
                        {entityName(state, game.config, id)}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}
              <Button size="sm" className="ml-auto" disabled={!awardable} onClick={award}>
                Award pots
              </Button>
            </div>
          ) : null}
          {view.pot <= 0 ? <p className="text-xs text-muted">Paid out. Start the next hand to bet again.</p> : null}
        </div>
      ) : null}

      {!poker && !readOnly ? (
        <div className="card grid gap-2 p-3 sm:grid-cols-[1fr_1fr_auto_auto]">
          <Field label="From">
            <Select value={fromSeat} onChange={(event) => setFrom(event.target.value)}>
              {seats.map((id) => (
                <option key={id} value={id}>
                  {entityName(state, game.config, id)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="To">
            <Select value={toSeat} onChange={(event) => setTo(event.target.value)}>
              {seats.map((id) => (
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
              disabled={!transferOk || !seats.includes(fromSeat) || !seats.includes(toSeat)}
              onClick={() => {
                if (transferAmount === null) return
                send(transfer(state, fromSeat, toSeat, transferAmount))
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
          // Keyed per seat and kind: the sheet sits at a fixed position, so
          // without a key the previous seat's typed amount would carry over.
          key={`${sheet.player}:${sheet.kind}`}
          title={`${entityName(state, game.config, sheet.player)} — ${sheet.kind === 'bet' ? 'bet' : 'cash out'}`}
          value={0}
          min={0}
          onDismiss={() => setSheet(null)}
          onSave={save}
        />
      ) : null}
    </div>
  )
}
