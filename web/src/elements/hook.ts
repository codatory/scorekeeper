// The Hook element: "screw the dealer".
//
// Oh Hell's house rule, kept separate from the scoring formula because a table
// waives it independently. It reads the dealer element's chip and the
// progression element's deal, so the three are composed together rather than
// one owning the others' internals.

import type { ActiveGame } from '../domain/types'
import { boolOff } from './config'
import { dealerId } from './dealer'
import type { Element } from './index'
import { toggleOption } from './options'
import { cardsForRound, type ProgressionConfig } from './progression'
import { findRound } from './rounds'

export interface HookConfig {
  hook: boolean
}

/** Hook defaults on, so only an explicit false -- in any shape JSON or a form emits -- turns it off. */
export function parseHook(config: Record<string, unknown> | undefined): HookConfig {
  return { hook: !boolOff((config ?? {}).hook) }
}

export interface HookReport {
  enabled: boolean
  dealer_id: string | null
  cards: number | null
  /** Sum of every bid except the dealer's. */
  other_bids: number
  /** The bid number that would tie the table exactly, or null when not applicable. */
  forbidden_bid: number | null
  /** The dealer is the only player left to bid. */
  awaiting_dealer: boolean
  all_bid: boolean
  /** The dealer has already bid the forbidden number. */
  violated: boolean
}

/** A bid the hand could actually hold, or null when the number is out of range. */
function bidInHand(bid: number, cards: number): number | null {
  return bid >= 0 && bid <= cards ? bid : null
}

/**
 * The Hook ("screw the dealer"): with hook enabled the dealer may not bid the
 * number that makes the table's bids sum exactly to the cards dealt, because
 * that guarantees the dealer is the one who breaks.
 *
 * `waived` suppresses the report entirely. The board does not use it: a table
 * overrides the rule by tapping the forbidden number twice (arm, then commit),
 * which keeps the bid enterable while still warning. `waived` is for a caller
 * that wants the rule treated as off without rewriting the config.
 */
export function hookReport(
  game: ActiveGame,
  roundNumber: number,
  config: ProgressionConfig & HookConfig,
  options: { waived?: boolean } = {},
): HookReport {
  const cards = cardsForRound(game, roundNumber, config)
  const dealer = dealerId(game)
  const round = findRound(game, roundNumber)
  const bids = round?.bids ?? {}

  const others = game.participants.filter((p) => p !== dealer)
  const otherBids = others.reduce((sum, p) => sum + (bids[p] ?? 0), 0)
  const dealerBid = dealer != null ? (bids[dealer] ?? null) : null
  const allBid = game.participants.length > 0 && game.participants.every((p) => bids[p] != null)
  const awaitingDealer = dealer != null && dealerBid == null && others.every((p) => bids[p] != null)

  const enabled = config.hook && options.waived !== true
  // The forbidden bid only exists once the cards are known, and only means anything
  // when it is a bid the hand could actually hold.
  const forbidden = cards == null ? null : bidInHand(cards - otherBids, cards)
  const relevant = awaitingDealer || allBid
  const violated =
    enabled && dealerBid != null && allBid && cards != null && otherBids + dealerBid === cards

  return {
    enabled,
    dealer_id: dealer,
    cards,
    other_bids: otherBids,
    forbidden_bid: enabled && relevant ? forbidden : null,
    awaiting_dealer: awaitingDealer,
    all_bid: allBid,
    violated,
  }
}

export function hookOption() {
  return toggleOption(
    'hook',
    'The Hook (screw the dealer)',
    true,
    'Forbids the dealer from bidding the number that would tie the table exactly.',
  )
}

export const hook: Element = { id: 'hook', options: [hookOption()] }
