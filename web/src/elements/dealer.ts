// The dealer element: who holds the chip, and who gets it next.
//
// dealer_index is canonical state (the reducer stores the pointer); everything
// here is the interpretation of that pointer, which every rotating game shares.
// Seat order is the participants array; skipping eliminated seats is a policy
// the caller supplies, so this module stays pure pointer arithmetic.

import type { ActiveGame } from '../domain/types'
import type { Element } from './index'

export const dealer: Element = { id: 'dealer' }

/** The seat holding the chip, or null at an empty table. */
export function dealerId(game: ActiveGame): string | null {
  if (game.participants.length === 0) return null
  const index = ((game.dealer_index % game.participants.length) + game.participants.length) % game.participants.length
  return game.participants[index] ?? null
}

/**
 * The next pointer, wrapped at the seat count. Explicit rather than derived from
 * the round number: house rules skip players, so the rotation is an event.
 * Normalised the same way dealerId reads it, so a stray negative pointer cannot
 * produce a value the reducer would refuse and silently stop the rotation.
 *
 * `skipped` seats are passed over -- an eliminated player does not deal. When
 * every seat is skipped the plain next pointer stands: a table with nobody left
 * to deal still has to advance, and the loop must not spin.
 */
export function nextDealerIndex(game: ActiveGame, skipped?: ReadonlySet<string>): number {
  const len = game.participants.length
  if (len === 0) return 0
  const plain = (((game.dealer_index + 1) % len) + len) % len
  if (!skipped || skipped.size === 0) return plain
  for (let step = 1; step <= len; step++) {
    const index = (((game.dealer_index + step) % len) + len) % len
    const seat = game.participants[index]
    if (seat !== undefined && !skipped.has(seat)) return index
  }
  return plain
}
