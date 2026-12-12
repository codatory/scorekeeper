// The bank element: chips, pots, side pots and the end-of-night settlement.
//
// Canonical truth is the sums the reducer folds into `counters` -- buy-ins, bets,
// awards, transfers, cash-outs -- exactly as a live counter folds life. No mutable
// balance is stored: a stack is derived, so two offline phones that both tap a bet
// converge on the same arithmetic, and undo stays a compensating event.
//
// What compaction costs us: the ordered bet *sequence* is gone once the log is
// compacted, so street-by-street history is not retained. Side pots do not need it
// -- the classic algorithm runs on each player's total contribution to the hand
// plus who folded -- so per-hand tracks (`bet_3`, `fold_3`, `won_3`) preserve
// exactly what the derivation needs.
//
// Two modes are presets of the same engine: poker (pot, blinds, fold) and bank
// (transfers, negative stacks allowed, no pot). Denominations are display only.

import type { ActiveGame } from '../domain/types'
import { intIn, labelList, pick } from './config'
import type { Element } from './index'
import { numberOption, selectOption, textOption, toggleOption, type TemplateOption } from './options'
import { ownNumber } from '../lib/own'

export const BANK_MODES = [
  { value: 'poker', label: 'Poker — pot, blinds, fold' },
  { value: 'bank', label: 'Board-game bank — transfers, no pot' },
] as const

export type BankMode = (typeof BANK_MODES)[number]['value']

const MODES: readonly BankMode[] = BANK_MODES.map((mode) => mode.value)

/** The cumulative tracks. A hand-scoped track carries the hand number. */
export const BUY_IN = 'buy_in'
export const XFER_IN = 'xfer_in'
export const XFER_OUT = 'xfer_out'
export const CASH_OUT = 'cash_out'

export const betTrack = (hand: number): string => `bet_${hand}`
export const foldTrack = (hand: number): string => `fold_${hand}`
export const wonTrack = (hand: number): string => `won_${hand}`

export interface BankConfig {
  mode: BankMode
  ante: number
  small_blind: number
  big_blind: number
  denominations: number[]
  allow_negative: boolean
  starting_stack: number
}

export function parseBank(config: Record<string, unknown>): BankConfig {
  const mode = pick(config.bank_mode, MODES, 'poker')
  return {
    mode,
    ante: intIn(config.ante, 0, 100000, 0),
    small_blind: intIn(config.small_blind, 0, 100000, 5),
    big_blind: intIn(config.big_blind, 0, 100000, 10),
    denominations: labelList(config.denominations)
      .map((entry) => Number(entry))
      .filter((value) => Number.isFinite(value) && value > 0)
      .map((value) => Math.trunc(value)),
    // A board-game bank routinely runs a player negative; a poker stack does not.
    allow_negative: mode === 'bank' ? config.allow_negative !== false : config.allow_negative === true,
    starting_stack: intIn(config.starting_stack, 0, 1000000, 100),
  }
}

export interface BankRow {
  player_id: string
  stack: number
  buy_in: number
  cash_out: number
  /** What this player has put into the current hand, folded or not. */
  bet: number
  won: number
  folded: boolean
  /** What they are owed (+) or owe (−) once the night ends. */
  net: number
}

export interface SidePot {
  amount: number
  eligible: string[]
}

export interface BankView {
  hand: number
  mode: BankMode
  rows: BankRow[]
  /** What is still in the middle for this hand. */
  pot: number
  side_pots: SidePot[]
  config: BankConfig
}

/**
 * A stack is the sum of everything that added chips minus everything that took
 * them. Fold flags are not chips. Reading the tracks rather than a stored balance
 * is what keeps the derivation honest after a compensating undo.
 */
export function stackOf(tracks: Record<string, number> | undefined): number {
  let stack = 0
  for (const [track, value] of Object.entries(tracks ?? {})) {
    if (!Number.isFinite(value)) continue
    if (track === BUY_IN || track === XFER_IN || track.startsWith('won_')) stack += value
    else if (track === XFER_OUT || track === CASH_OUT || track.startsWith('bet_')) stack -= value
  }
  return stack
}

export function bankView(game: ActiveGame): BankView {
  const config = parseBank(game.config)
  const hand = game.current_round
  const betKey = betTrack(hand)
  const foldKey = foldTrack(hand)
  const wonKey = wonTrack(hand)

  const rows = game.participants.map<BankRow>((playerID) => {
    const tracks = game.counters[playerID] ?? {}
    const buyIn = ownNumber(tracks, BUY_IN) ?? 0
    const cashOut = ownNumber(tracks, CASH_OUT) ?? 0
    const stack = stackOf(tracks)
    return {
      player_id: playerID,
      stack,
      buy_in: buyIn,
      cash_out: cashOut,
      bet: ownNumber(tracks, betKey) ?? 0,
      won: ownNumber(tracks, wonKey) ?? 0,
      folded: (ownNumber(tracks, foldKey) ?? 0) !== 0,
      // Cashed-out chips are value the player already holds, so they count toward
      // what they took out of the night.
      net: stack + cashOut - buyIn,
    }
  })

  const pot = rows.reduce((sum, row) => sum + row.bet - row.won, 0)
  return { hand, mode: config.mode, rows, pot, side_pots: sidePots(rows), config }
}

/**
 * The classic side-pot construction, from contribution totals and fold flags.
 * Every distinct contribution level -- folded players included, because their
 * chips stay in -- forms a slice; everybody who contributed at least that level
 * paid into it, and only the live ones at that level can win it.
 *
 * A slice nobody live can win is dead money and stays with the pot below it.
 * Adjacent slices with the same eligible players are one pot. With nobody live
 * the pot is a single slice and no eligible winner: the table awards it by hand.
 */
export function sidePots(rows: BankRow[]): SidePot[] {
  const contributions = rows.map((row) => ({ id: row.player_id, amount: row.bet, live: !row.folded }))
  const total = contributions.reduce((sum, c) => sum + c.amount, 0)
  if (total <= 0) return []
  const live = contributions.filter((c) => c.live && c.amount > 0)
  if (live.length === 0) return [{ amount: total, eligible: [] }]

  const levels = [...new Set(contributions.filter((c) => c.amount > 0).map((c) => c.amount))].sort((a, b) => a - b)
  const pots: SidePot[] = []
  let prev = 0
  for (const level of levels) {
    const paid = contributions.filter((c) => c.amount >= level).length
    const amount = (level - prev) * paid
    prev = level
    if (amount <= 0) continue
    const eligible = live.filter((c) => c.amount >= level).map((c) => c.id)
    const last = pots[pots.length - 1]
    if (eligible.length === 0) {
      if (last) last.amount += amount
      else pots.push({ amount, eligible: [] })
      continue
    }
    if (last && last.eligible.join('|') === eligible.join('|')) last.amount += amount
    else pots.push({ amount, eligible })
  }
  return pots
}

/**
 * Who gets the odd chip: the first live player left of the dealer, then around
 * the table. Seat order and the dealer pointer are canonical, so every peer
 * agrees without rolling anything locally.
 */
export function oddChipOrder(game: ActiveGame, eligible: string[]): string[] {
  const seats = game.participants
  if (seats.length === 0) return [...eligible]
  const start = (((game.dealer_index + 1) % seats.length) + seats.length) % seats.length
  const order: string[] = []
  for (let step = 0; step < seats.length; step++) {
    const id = seats[(start + step) % seats.length]
    if (id !== undefined && eligible.includes(id)) order.push(id)
  }
  for (const id of eligible) if (!order.includes(id)) order.push(id)
  return order
}

/** Split a pot evenly, odd chips to the first seats in `order`. */
export function splitPot(amount: number, eligible: string[], order: string[]): { player_id: string; amount: number }[] {
  const winners = order.filter((id) => eligible.includes(id))
  if (winners.length === 0 || amount <= 0) return []
  const base = Math.floor(amount / winners.length)
  const odd = amount - base * winners.length
  return winners.map((id, index) => ({ player_id: id, amount: base + (index < odd ? 1 : 0) }))
}

/**
 * The awards for the whole pot, one entry per winner. Awarding every slice at
 * once is what makes the operation idempotent: the pot is derived from bets minus
 * awards, so once it is paid out it reads zero and the board offers no second
 * award. A slice nobody can win (everybody folded) goes to the seat the table
 * names, or stays in the middle until they do.
 */
export function potAwards(game: ActiveGame, view: BankView, deadSeat: string | null = null): { player_id: string; amount: number }[] {
  // The pot is bets minus awards, so an empty pot means every slice is already
  // paid. side_pots still describes the hand's structure -- it is built from
  // contributions -- so this guard, not the slice list, is what makes a second
  // award a no-op.
  if (view.pot <= 0) return []
  const out: { player_id: string; amount: number }[] = []
  for (const pot of view.side_pots) {
    if (pot.eligible.length === 0) {
      if (deadSeat !== null && pot.amount > 0) out.push({ player_id: deadSeat, amount: pot.amount })
      continue
    }
    out.push(...splitPot(pot.amount, pot.eligible, oddChipOrder(game, pot.eligible)))
  }
  return out
}

export interface SettlementTransfer {
  from: string
  to: string
  amount: number
}

/**
 * Who pays whom at the end of the night.
 *
 * Greedy largest-debtor against largest-creditor. The exact minimum transfer set
 * is NP-hard in general -- it contains subset-sum -- and is unnecessary at table
 * scale: greedy zeroes everyone out in at most n-1 transfers, which is what a
 * night of five players needs.
 */
export function settlement(rows: BankRow[]): SettlementTransfer[] {
  return settleNets(rows.map((row) => ({ player_id: row.player_id, net: row.net })))
}

/**
 * The same greedy settlement over bare net positions, which is all a finished
 * game's archive carries: the recap reads `final_scores` as the net each player
 * left with, so "who pays whom" survives the game being cleared from the table.
 */
export function settleNets(nets: { player_id: string; net: number }[]): SettlementTransfer[] {
  // Chips are whole in practice; the tolerance keeps a float residue from
  // looping forever on a fraction of a cent.
  const EPSILON = 1e-9
  const debtors = nets
    .filter((row) => row.net < -EPSILON)
    .map((row) => ({ id: row.player_id, amount: -row.net }))
    .sort((a, b) => b.amount - a.amount)
  const creditors = nets
    .filter((row) => row.net > EPSILON)
    .map((row) => ({ id: row.player_id, amount: row.net }))
    .sort((a, b) => b.amount - a.amount)

  const out: SettlementTransfer[] = []
  let d = 0
  let c = 0
  while (d < debtors.length && c < creditors.length) {
    const pay = Math.min(debtors[d].amount, creditors[c].amount)
    if (pay > EPSILON) out.push({ from: debtors[d].id, to: creditors[c].id, amount: pay })
    debtors[d].amount -= pay
    creditors[c].amount -= pay
    if (debtors[d].amount <= EPSILON) d++
    if (creditors[c].amount <= EPSILON) c++
  }
  return out
}

/** Display only: how a stack breaks into the denominations the table configured. */
export function chipBreakdown(stack: number, denominations: number[]): { value: number; count: number }[] {
  let remaining = Math.max(0, Math.trunc(stack))
  const out: { value: number; count: number }[] = []
  for (const value of [...denominations].sort((a, b) => b - a)) {
    if (value <= 0) continue
    const count = Math.floor(remaining / value)
    if (count > 0) out.push({ value, count })
    remaining -= count * value
  }
  return out
}

export function bankModeOption(): TemplateOption {
  return selectOption('bank_mode', 'Mode', 'poker', BANK_MODES)
}

export function blindOptions(): TemplateOption[] {
  return [
    numberOption('small_blind', 'Small blind', 5, 0, 100000),
    numberOption('big_blind', 'Big blind', 10, 0, 100000),
    numberOption('ante', 'Ante', 0, 0, 100000),
  ]
}

export function denominationsOption(): TemplateOption {
  return textOption('denominations', 'Chip values', '1,5,25,100', 'Display only: the breakdown helper counts these.')
}

export function allowNegativeOption(): TemplateOption {
  return toggleOption('allow_negative', 'Allow negative stacks', false, 'A board-game bank usually does; a poker stack does not.')
}

export function startingStackOption(): TemplateOption {
  return numberOption('starting_stack', 'Default buy-in', 100, 0, 1000000)
}

export const bank: Element = {
  id: 'bank',
  options: [bankModeOption(), ...blindOptions(), denominationsOption(), allowNegativeOption(), startingStackOption()],
  // The night's winner is whoever made the most, not whoever holds the most:
  // a player who bought in twice and broke even did not beat the table.
  scores(game) {
    return Object.fromEntries(bankView(game).rows.map((row) => [row.player_id, row.net]))
  },
}
