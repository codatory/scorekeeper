// The elimination element: what "out" means, and what an all-out table credits.
//
// These constants used to sit in domain/types.ts beside the canonical mirror,
// but no part of them is canonical state or exists in Go: they are the Commander
// lethality rule, derived here so a view and the evening ledger agree.
//
// Scope: life at zero and poison at ten are enforced. Commander damage is
// tracked as a counter but is deliberately NOT a lethality check here -- the
// 21-damage rule is per-source (each opponent's commander separately), which the
// single `commander` track cannot express. Enforcing it needs a per-source track
// first; until then a player at 21 commander damage is not badged out.

import type { ActiveGame } from '../domain/types'
import type { Element } from './index'
import { selectOption, type TemplateOption } from './options'
import { LIFE_TRACK, POISON_TRACK, liveCounterView, trackValue, type CounterRow } from './tracks'

export const POISON_LETHAL = 10

/** The board's badge: a track that exists and has crossed its threshold. */
export function isOut(row: CounterRow): boolean {
  const life = trackValue(row, LIFE_TRACK)
  const poison = trackValue(row, POISON_TRACK)
  return (life != null && life <= 0) || (poison != null && poison >= POISON_LETHAL)
}

/**
 * The finish rule's survival test. A missing track reads as zero here, which is
 * how a life game has always credited an all-out table: a row with no life at
 * all is not a survivor. Distinct from isOut, which only badges a track the
 * game actually tracks.
 */
function isAlive(row: CounterRow): boolean {
  return (trackValue(row, LIFE_TRACK) ?? 0) > 0 && (trackValue(row, POISON_TRACK) ?? 0) < POISON_LETHAL
}

/**
 * In a life game the survivors win. When everybody is out, the table's house
 * rule decides: 'no_winners' credits nobody (a simultaneous elimination is not a
 * win for whoever died last), and the default keeps the original rule -- whoever
 * lasted with the most life did the least dying.
 *
 * `byScore` is the leader the win element already picked from the final scores.
 */
export function eliminationWinners(game: ActiveGame, byScore: string[]): string[] {
  const rows = liveCounterView(game).rows
  const alive = rows.filter(isAlive)
  if (alive.length > 0 && alive.length < rows.length) return alive.map((row) => row.player_id)
  if (alive.length === 0 && game.config.all_eliminated === 'no_winners') return []
  return byScore
}

/**
 * The house rule for a simultaneous elimination. 'no_winners' credits nobody (a
 * table that all died at once did not win); the default keeps whoever lasted
 * with the most life.
 */
export function allEliminatedOption(): TemplateOption {
  return selectOption('all_eliminated', 'If everyone is eliminated', 'most_life', [
    { value: 'most_life', label: 'Most life wins' },
    { value: 'no_winners', label: 'No winners' },
  ])
}

export const elimination: Element = { id: 'elimination', options: [allEliminatedOption()] }
