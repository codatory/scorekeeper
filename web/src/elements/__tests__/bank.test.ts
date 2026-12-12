// Phase 4: the bank engine. Canonical truth is the folded sums on named tracks;
// stacks, pots, side pots, the odd chip and the settlement are all derived here.

import { describe, expect, it } from 'vitest'

import { applyEvent } from '../../domain/reduce'
import { newRoomState, type RoomState } from '../../domain/types'
import { coalesce } from '../../sync/coalesce'
import { CHESS, BANK, POKER, configDefaults, genericTemplate } from '../../templates'
import * as A from '../../state/actions'
import {
  bankView,
  chipBreakdown,
  oddChipOrder,
  parseBank,
  potAwards,
  settleNets,
  settlement,
  sidePots,
  splitPot,
  stackOf,
  type BankRow,
} from '../bank'
import { genericConfig, genericEngine, genericProblem, genericUses } from '../generic'
import { game } from './helpers'

const T0 = 1765500000000

function run(state: RoomState, action: A.Action): void {
  applyEvent(state, A.toEvent('K7M9', 'cli_me', action))
}

function seated(...names: string[]): RoomState {
  const state = newRoomState('K7M9')
  for (const name of names) run(state, A.addPlayer(state, name))
  return state
}

function row(player_id: string, bet: number, folded = false): BankRow {
  return { player_id, stack: 0, buy_in: 0, cash_out: 0, bet, won: 0, folded, net: 0 }
}

describe('a stack is derived, never stored', () => {
  it('adds what came in and subtracts what went out', () => {
    expect(stackOf({ buy_in: 100, bet_1: 30, won_1: 60, xfer_out: 10, xfer_in: 5, cash_out: 20, fold_1: 1 })).toBe(105)
    expect(stackOf(undefined)).toBe(0)
    expect(stackOf({})).toBe(0)
  })

  it('conserves chips across the table', () => {
    const state = seated('Ana', 'Bram', 'Cy')
    const ids = state.player_order
    run(state, A.startGame(state, POKER, ids, configDefaults(POKER, 3)))
    const g = state.active_game!
    for (const id of ids) run(state, A.buyIn(state, id, 100))
    run(state, A.bet(state, g, ids[0], 40))
    run(state, A.bet(state, g, ids[1], 40))
    run(state, A.fold(state, g, ids[2]))
    for (const action of A.awardPot(state, 1, [{ player_id: ids[0], amount: 80 }])) run(state, action)
    for (const action of A.transfer(state, ids[0], ids[1], 25)) run(state, action)

    const view = bankView(state.active_game!)
    expect(view.rows.reduce((sum, r) => sum + r.stack, 0)).toBe(300)
    expect(view.pot).toBe(0)
    expect(view.rows.reduce((sum, r) => sum + r.net, 0)).toBe(0)
  })

  it('a compensating undo puts the chips back', () => {
    const state = seated('Ana')
    const ids = state.player_order
    run(state, A.startGame(state, POKER, ids, configDefaults(POKER, 1)))
    const g = state.active_game!
    const buy = A.buyIn(state, ids[0], 100)
    run(state, buy)
    run(state, A.bet(state, g, ids[0], 30))
    expect(bankView(state.active_game!).rows[0].stack).toBe(70)
    run(state, buy.undo!)
    expect(bankView(state.active_game!).rows[0].stack).toBe(-30)
  })
})

describe('side pots', () => {
  it('three-way all-in makes a main pot and two side pots', () => {
    const pots = sidePots([row('a', 100), row('b', 200), row('c', 300)])
    expect(pots).toEqual([
      { amount: 300, eligible: ['a', 'b', 'c'] },
      { amount: 200, eligible: ['b', 'c'] },
      { amount: 100, eligible: ['c'] },
    ])
  })

  it('a folded player’s chips stay in, and equal eligibility is one pot', () => {
    const pots = sidePots([row('a', 100, true), row('b', 200), row('c', 200)])
    expect(pots).toEqual([{ amount: 500, eligible: ['b', 'c'] }])
  })

  it('chips above every live contribution are dead money in the pot below', () => {
    const pots = sidePots([row('a', 50, true), row('b', 100), row('c', 300)])
    expect(pots).toEqual([
      { amount: 250, eligible: ['b', 'c'] },
      { amount: 200, eligible: ['c'] },
    ])
  })

  it('an all-fold pot has no eligible winner and is awarded by hand', () => {
    expect(sidePots([row('a', 10, true), row('b', 20, true)])).toEqual([{ amount: 30, eligible: [] }])
    expect(sidePots([row('a', 0)])).toEqual([])
  })

  it('the slices always add up to what was bet', () => {
    const rows = [row('a', 30, true), row('b', 120), row('c', 120), row('d', 400)]
    expect(sidePots(rows).reduce((sum, pot) => sum + pot.amount, 0)).toBe(670)
  })
})

describe('the odd chip', () => {
  const g = game({ participants: ['a', 'b', 'c', 'd'], dealer_index: 0 })

  it('goes to the first live player left of the dealer', () => {
    expect(oddChipOrder(g, ['a', 'b', 'c', 'd'])).toEqual(['b', 'c', 'd', 'a'])
    expect(oddChipOrder({ ...g, dealer_index: 3 }, ['a', 'c'])).toEqual(['a', 'c'])
  })

  it('splits evenly and hands the remainder out in that order', () => {
    expect(splitPot(100, ['a', 'b', 'c'], ['b', 'c', 'a'])).toEqual([
      { player_id: 'b', amount: 34 },
      { player_id: 'c', amount: 33 },
      { player_id: 'a', amount: 33 },
    ])
    expect(splitPot(0, ['a'], ['a'])).toEqual([])
    expect(splitPot(50, [], [])).toEqual([])
  })
})

describe('settlement', () => {
  it('zeroes a five-player night out', () => {
    const rows = [
      { ...row('a', 0), net: -100 },
      { ...row('b', 0), net: -50 },
      { ...row('c', 0), net: 0 },
      { ...row('d', 0), net: 60 },
      { ...row('e', 0), net: 90 },
    ]
    const transfers = settlement(rows)
    expect(transfers.length).toBeLessThanOrEqual(4)
    const balance = new Map(rows.map((r) => [r.player_id, r.net]))
    for (const transfer of transfers) {
      balance.set(transfer.from, (balance.get(transfer.from) ?? 0) + transfer.amount)
      balance.set(transfer.to, (balance.get(transfer.to) ?? 0) - transfer.amount)
    }
    expect([...balance.values()].every((value) => Math.abs(value) < 1e-9)).toBe(true)
    expect(transfers.every((transfer) => transfer.amount > 0)).toBe(true)
  })

  it('reads the same nets out of a finished game’s archive', () => {
    const transfers = settleNets([
      { player_id: 'a', net: -15 },
      { player_id: 'b', net: 15 },
      { player_id: 'c', net: 0 },
    ])
    expect(transfers).toEqual([{ from: 'a', to: 'b', amount: 15 }])
    expect(settleNets([])).toEqual([])
  })

  it('a night that already balances needs no transfers', () => {
    expect(settlement([row('a', 0), row('b', 0)])).toEqual([])
  })
})

describe('the table’s chips', () => {
  it('breaks a stack into the configured denominations, display only', () => {
    expect(chipBreakdown(186, [1, 5, 25, 100])).toEqual([
      { value: 100, count: 1 },
      { value: 25, count: 3 },
      { value: 5, count: 2 },
      { value: 1, count: 1 },
    ])
    expect(chipBreakdown(-20, [1, 5])).toEqual([])
    expect(chipBreakdown(7, [])).toEqual([])
  })

  it('a board-game bank runs negative; a poker stack does not by default', () => {
    expect(parseBank({ bank_mode: 'bank' }).allow_negative).toBe(true)
    expect(parseBank({ bank_mode: 'poker' }).allow_negative).toBe(false)
    expect(parseBank({ bank_mode: 'poker', allow_negative: true }).allow_negative).toBe(true)
  })
})

describe('the bank actions', () => {
  function table(count = 3, template = POKER) {
    const state = seated(...Array.from({ length: count }, (_, n) => `P${n}`))
    const ids = state.player_order
    run(state, A.startGame(state, template, ids, configDefaults(template, count)))
    return { state, ids, game: state.active_game! }
  }

  it('posts the blinds left of the dealer in one tap', () => {
    const { state, ids, game } = table(4)
    const actions = A.postBlinds(state, game)
    expect(actions).toHaveLength(2)
    for (const action of actions) run(state, action)
    const view = bankView(state.active_game!)
    expect(view.rows.find((r) => r.player_id === ids[1])?.bet).toBe(5)
    expect(view.rows.find((r) => r.player_id === ids[2])?.bet).toBe(10)
    expect(view.pot).toBe(15)
  })

  it('an ante comes off every seat', () => {
    const { state, ids } = table(3)
    run(state, A.startGame(state, POKER, ids, { ...configDefaults(POKER, 3), ante: 2, small_blind: 0, big_blind: 0 }))
    const actions = A.postBlinds(state, state.active_game!)
    expect(actions).toHaveLength(3)
    for (const action of actions) run(state, action)
    expect(bankView(state.active_game!).pot).toBe(6)
  })

  it('a transfer is two events that move chips, not create them', () => {
    const { state, ids } = table(2, BANK)
    for (const id of ids) run(state, A.buyIn(state, id, 200))
    const actions = A.transfer(state, ids[0], ids[1], 500)
    expect(actions).toHaveLength(2)
    for (const action of actions) run(state, action)
    const view = bankView(state.active_game!)
    expect(view.rows[0].stack).toBe(-300)
    expect(view.rows[1].stack).toBe(700)
    expect(view.rows.reduce((sum, r) => sum + r.stack, 0)).toBe(400)
    expect(view.mode).toBe('bank')
  })

  it('a fold is a flag, and undoing it puts the seat back in', () => {
    const { state, ids, game } = table(2)
    const action = A.fold(state, game, ids[0])
    run(state, action)
    expect(bankView(state.active_game!).rows[0].folded).toBe(true)
    run(state, action.undo!)
    expect(bankView(state.active_game!).rows[0].folded).toBe(false)
  })

  it('a burst of bet taps coalesces into one delta on the wire', () => {
    const { state, ids, game } = table(2)
    const events = [10, 10, 5].map((delta, n) => ({
      ...A.toEvent('K7M9', 'cli_me', A.bet(state, game, ids[0], delta)),
      seq: n + 1,
    }))
    const merged = coalesce(events)
    expect(merged).toHaveLength(1)
    expect((merged[0].payload as { delta: number }).delta).toBe(25)
  })

  it('a second posting of the blinds in the same hand does nothing', () => {
    const { state, ids, game } = table(4)
    const first = A.postBlinds(state, game)
    for (const action of first) run(state, action)
    expect(bankView(state.active_game!).pot).toBe(15)
    expect(A.postBlinds(state, state.active_game!)).toHaveLength(0)
    expect(bankView(state.active_game!).pot).toBe(15)
    // The next hand is a fresh pot, so the blinds post again.
    run(state, A.nextRound(state.active_game!))
    expect(A.postBlinds(state, state.active_game!).length).toBeGreaterThan(0)
    expect(ids).toHaveLength(4)
  })

  it('heads-up the dealer posts the small blind', () => {
    const { state, ids, game } = table(2)
    for (const action of A.postBlinds(state, game)) run(state, action)
    const view = bankView(state.active_game!)
    expect(view.rows.find((r) => r.player_id === ids[0])?.bet).toBe(5)
    expect(view.rows.find((r) => r.player_id === ids[1])?.bet).toBe(10)
  })

  it('awarding the whole pot empties it, so a second award is a no-op', () => {
    const { state, ids, game } = table(3)
    for (const id of ids) run(state, A.buyIn(state, id, 300))
    run(state, A.bet(state, game, ids[0], 50))
    run(state, A.bet(state, game, ids[1], 150))
    run(state, A.bet(state, game, ids[2], 300))
    const view = bankView(state.active_game!)
    expect(view.pot).toBe(500)
    expect(view.side_pots).toHaveLength(3)
    for (const action of A.awardPot(state, view.hand, potAwards(game, view))) run(state, action)
    const paid = bankView(state.active_game!)
    expect(paid.pot).toBe(0)
    expect(paid.rows.reduce((sum, row) => sum + row.stack, 0)).toBe(900)
    // Nothing left to award: the derivation offers no second payout.
    expect(potAwards(state.active_game!, paid)).toEqual([])
  })

  it('a dead pot goes to the seat the table names', () => {
    const { state, ids, game } = table(2)
    run(state, A.bet(state, game, ids[0], 40))
    run(state, A.fold(state, game, ids[0]))
    run(state, A.fold(state, game, ids[1]))
    const view = bankView(state.active_game!)
    expect(view.side_pots).toEqual([{ amount: 40, eligible: [] }])
    expect(potAwards(game, view)).toEqual([])
    for (const action of A.awardPot(state, view.hand, potAwards(game, view, ids[1]))) run(state, action)
    expect(bankView(state.active_game!).pot).toBe(0)
    expect(bankView(state.active_game!).rows[1].stack).toBe(40)
  })

  it('pausing an unarmed seat keeps the configured increment', () => {
    const { state, ids } = table(2)
    run(state, A.startGame(state, POKER, ids, { ...configDefaults(POKER, 2) }))
    const g = state.active_game!
    run(state, A.pauseClock(g, ids[0], T0))
    expect(state.active_game!.clocks[ids[0]].increment_ms).toBe(0)
    const chess = seated('Ana', 'Bram')
    const chessIds = chess.player_order
    run(chess, A.startGame(chess, CHESS, chessIds, { ...configDefaults(CHESS, 2), increment_seconds: 7 }))
    run(chess, A.pauseClock(chess.active_game!, chessIds[0], T0))
    expect(chess.active_game!.clocks[chessIds[0]].increment_ms).toBe(7000)
  })

  it('the podium is the profit, not the stack', () => {
    const { state, ids, game } = table(2)
    run(state, A.buyIn(state, ids[0], 500))
    run(state, A.buyIn(state, ids[1], 100))
    // Ana holds more chips but bought in more; Bram made the profit.
    const result = A.gameResult(state.active_game!)
    expect(result.final_scores).toEqual({ [ids[0]]: 0, [ids[1]]: 0 })
    expect(result.winners).toEqual([ids[0], ids[1]])
    expect(game.engine).toBe('bank')
  })
})

describe('betting as a generic mode', () => {
  it('composes the bank element and resolves the engine', () => {
    const config = genericConfig({ scoring_mode: 'bank', dealer_rotation: true })
    expect(genericEngine(config)).toBe('bank')
    expect(genericUses(config).map((use) => use.id)).toEqual(['bank', 'dealer', 'win'])
    expect(config.small_blind).toBe(5)
    expect(config.denominations).toBe('1,5,25,100')
  })

  it('refuses partnerships at a bank table with a reason', () => {
    expect(genericProblem({ scoring_mode: 'bank', teams_enabled: true }, 4)).toMatch(/individuals/)
    expect(Object.hasOwn(genericConfig({ scoring_mode: 'bank', teams_enabled: true }), 'teams')).toBe(false)
  })

  it('starts, bets and settles through the real reducer', () => {
    const state = seated('Ana', 'Bram')
    const ids = state.player_order
    const config = genericConfig({ scoring_mode: 'bank', game_title: 'Table bank' })
    run(state, A.startGame(state, genericTemplate(config), ids, config))
    const g = state.active_game!
    for (const id of ids) run(state, A.buyIn(state, id, 100))
    for (const action of A.transfer(state, ids[0], ids[1], 150)) run(state, action)
    run(state, A.finishGame(g))
    const archived = state.completed_games[0]
    expect(archived.engine).toBe('bank')
    expect(archived.final_scores).toEqual({ [ids[0]]: -150, [ids[1]]: 150 })
    expect(settleNets(Object.entries(archived.final_scores).map(([player_id, net]) => ({ player_id, net })))).toEqual([
      { from: ids[0], to: ids[1], amount: 150 },
    ])
  })
})
