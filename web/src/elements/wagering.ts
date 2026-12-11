// The wagering element: two-phase rounds, bids then tricks.
//
// This is the one engine the roadmap says keeps its special case: the phase
// gate, the bid/trick checksums and the deal itself are real engine logic, not
// toggles. Everything around it -- progression, formula, Hook, dealer, win -- is
// a separate element the template composes, so Wizard or Spades can reuse the
// round machinery with a different formula and a different deal.
//
// None of this is canonical state and none of it exists in Go. The reducer only
// stores raw bids, tricks and round pointers.

import { Phases, type ActiveGame } from '../domain/types'
import { dealerId } from './dealer'
import { parseFormula, roundPoints, type FormulaConfig } from './formula'
import { hookReport, parseHook, type HookConfig, type HookReport } from './hook'
import type { Element } from './index'
import { cardsForRound, parseProgression, type ProgressionConfig } from './progression'
import { findRound } from './rounds'

/** The whole wagering config: one slice per composed element, parsed together. */
export type WageringConfig = ProgressionConfig & FormulaConfig & HookConfig

export function parseWageringConfig(config: Record<string, unknown> | undefined): WageringConfig {
  return { ...parseProgression(config), ...parseFormula(config), ...parseHook(config) }
}

/**
 * A deck is 52 cards. The entry grid is a convenience for tapping 0..cards, and
 * `cards` can be recorded by a peer event the reducer bounds only by
 * representability (0..2^31-1), so the grid is never sized from an untrusted
 * count. Above the ceiling the sheet falls back to exact numeric entry.
 */
export const MAX_SHEET_BUTTONS = 52

/** The values the entry sheet offers as buttons, bounded regardless of the deal. */
export function sheetChoices(cards: number | null, maxCards: number): number[] {
  const ceiling = Math.max(0, Math.min(cards ?? maxCards, MAX_SHEET_BUTTONS))
  return Array.from({ length: ceiling + 1 }, (_, n) => n)
}

/** Tricks still unaccounted for in the round, or null when the deal is unknown. */
export function remainingTricks(view: WageringRoundView): number | null {
  return view.cards != null ? view.cards - view.tricks.sum : null
}

export interface Checksum {
  entered: number
  expected: number
  complete: boolean
  sum: number
  cards: number | null
  matches: boolean
}

/** What has been entered so far, against what the round needs. */
function checksum(values: number[], cards: number | null, expected: number): Checksum {
  const sum = values.reduce((a, b) => a + b, 0)
  return {
    entered: values.length,
    expected,
    complete: expected > 0 && values.length === expected,
    sum,
    cards,
    matches: cards != null && sum === cards,
  }
}

function fieldChecksum(
  game: ActiveGame,
  roundNumber: number,
  cards: number | null,
  field: 'bids' | 'tricks',
): Checksum {
  const round = findRound(game, roundNumber)
  const values = game.participants
    .map((p) => round?.[field]?.[p])
    .filter((v): v is number => v != null)
  return checksum(values, cards, game.participants.length)
}

/** Live "Bids: 5 / 7" badge. */
export function bidChecksum(game: ActiveGame, roundNumber: number, cards: number | null): Checksum {
  return fieldChecksum(game, roundNumber, cards, 'bids')
}

/** The taken-tricks counterpart of the bids badge. */
export function trickChecksum(game: ActiveGame, roundNumber: number, cards: number | null): Checksum {
  return fieldChecksum(game, roundNumber, cards, 'tricks')
}

export interface RoundEntry {
  player_id: string
  bid: number | null
  tricks: number | null
  points: number | null
  made: boolean
}

export interface WageringRoundView {
  round: number
  cards: number | null
  dealer_id: string | null
  phase: ActiveGame['round_phase']
  entries: RoundEntry[]
  bids: Checksum
  tricks: Checksum
  hook: HookReport
}

/** Everything the bid/trick screen and the TV table need for one round. */
export function wageringRoundView(
  game: ActiveGame,
  roundNumber: number,
  config: WageringConfig,
  options: { waived?: boolean } = {},
): WageringRoundView {
  const cards = cardsForRound(game, roundNumber, config)
  const round = findRound(game, roundNumber)
  const entries: RoundEntry[] = game.participants.map((playerID) => {
    // The double optional chains guard a stale serialized payload: this module
    // is deliberately defensive about state that did not come through the
    // reducers, where a round can be missing its field maps entirely.
    const bid = round?.bids?.[playerID] ?? null
    const tricks = round?.tricks?.[playerID] ?? null
    const points = roundPoints(bid, tricks, config)
    return {
      player_id: playerID,
      bid,
      tricks,
      points,
      made: bid != null && tricks != null && bid === tricks,
    }
  })
  return {
    round: roundNumber,
    cards,
    dealer_id: dealerId(game),
    phase: game.round_phase,
    entries,
    bids: bidChecksum(game, roundNumber, cards),
    tricks: trickChecksum(game, roundNumber, cards),
    hook: hookReport(game, roundNumber, config, options),
  }
}

export interface WageringStanding {
  player_id: string
  total: number
  made: number
  missed: number
  scored_rounds: number
}

/** Running game totals, in seating order. */
export function wageringStandings(game: ActiveGame, config: FormulaConfig): WageringStanding[] {
  return game.participants.map((playerID) => {
    const standing: WageringStanding = { player_id: playerID, total: 0, made: 0, missed: 0, scored_rounds: 0 }
    for (const round of game.rounds) {
      // Same stale-payload guard as wageringRoundView: a round from an untrusted
      // snapshot can be missing its field maps.
      const bid = round.bids?.[playerID] ?? null
      const tricks = round.tricks?.[playerID] ?? null
      const points = roundPoints(bid, tricks, config)
      if (points == null) continue
      standing.total += points
      standing.scored_rounds += 1
      if (bid === tricks) standing.made += 1
      else standing.missed += 1
    }
    return standing
  })
}

export const wagering: Element = {
  id: 'wagering',
  minPlayers: 2,
  initialPhase: Phases.Bidding,
  scores(game) {
    const standings = wageringStandings(game, parseWageringConfig(game.config))
    return Object.fromEntries(standings.map((row) => [row.player_id, row.total]))
  },
}
