// The dealer element: who holds the chip, and who gets it next.
//
// dealer_index is canonical state (the reducer stores the pointer); everything
// here is the interpretation of that pointer, which every rotating game shares.
// Phase 0 of the roadmap grows this element with seat order and with skipping
// eliminated players -- the consumers below do not change when it does.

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
 */
export function nextDealerIndex(game: ActiveGame): number {
  const len = Math.max(1, game.participants.length)
  return (((game.dealer_index + 1) % len) + len) % len
}
