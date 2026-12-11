// The win element: who is ahead, and how a game decides it is over.
//
// Direction, target score and the end threshold are room-level concepts every
// scoring engine can consume, not properties of one game. The reducer stores
// none of this -- it is all derived from the config the template declared.

import { numberOf } from './config'
import type { Element } from './index'
import { numberOption, selectOption, type TemplateOption } from './options'

export type WinCondition = 'highest' | 'lowest' | 'target_score'

/**
 * Highest (or lowest, for a losing-penalty game) total wins. Ties are reported
 * rather than broken silently -- a podium that picks a winner out of a tie lies
 * about the evening.
 */
export interface Leader {
  player_ids: string[]
  tied: boolean
  value: number
}

export function pickLeader(
  entries: { player_id: string; value: number }[],
  direction: 'highest' | 'lowest' = 'highest',
): Leader | null {
  // A non-finite total would make every comparison false and silently crown nobody.
  const scored = entries.filter((e) => Number.isFinite(e.value))
  if (scored.length === 0) return null
  const best = scored.reduce(
    (acc, e) => (direction === 'lowest' ? Math.min(acc, e.value) : Math.max(acc, e.value)),
    scored[0].value,
  )
  const winners = scored.filter((e) => e.value === best).map((e) => e.player_id)
  return { player_ids: winners, tied: winners.length > 1, value: best }
}

export function closestToTarget(rows: { player_id: string; total: number }[], target: number): Leader | null {
  // Same finite guard as pickLeader: a non-finite total would make `best` NaN,
  // the filter below empty, and the winner lookup throw during render.
  const scored = rows.filter((row) => Number.isFinite(row.total))
  if (scored.length === 0) return null
  const best = Math.min(...scored.map((row) => Math.abs(row.total - target)))
  const winners = scored.filter((row) => Math.abs(row.total - target) === best)
  // `value` stays the leader's score, as in pickLeader; the gap is derivable from it and target.
  return { player_ids: winners.map((row) => row.player_id), tied: winners.length > 1, value: winners[0].total }
}

export function winConditionOf(config: Record<string, unknown>): WinCondition {
  const raw = config.win_condition
  return raw === 'lowest' || raw === 'target_score' ? raw : 'highest'
}

/** Absent, empty and unparseable are all "no target set"; only a real 0 is a target of 0. */
export function targetOf(config: Record<string, unknown>): number | null {
  return numberOf(config.target_score)
}

/**
 * The leader for a set of totals under the declared win condition. Every engine
 * that ranks by a total goes through here, so "closest to target" and "lowest
 * wins" mean the same thing on every board and in the evening ledger.
 */
export function leaderFor(
  entries: { player_id: string; value: number }[],
  config: Record<string, unknown>,
): Leader | null {
  const condition = winConditionOf(config)
  const target = targetOf(config)
  if (condition === 'target_score' && target != null) {
    return closestToTarget(
      entries.map((entry) => ({ player_id: entry.player_id, total: entry.value })),
      target,
    )
  }
  return pickLeader(entries, condition === 'lowest' ? 'lowest' : 'highest')
}

/**
 * The threshold that ends the game, or null when the game declared none.
 * Absent, empty and unparseable are all "no threshold", as for targetOf.
 */
export function gameOverAtOf(config: Record<string, unknown>): number | null {
  return numberOf(config.game_over_at)
}

export interface GameOverReport {
  threshold: number
  /** Seats that reached it, in seating order. */
  reached: string[]
  over: boolean
}

/**
 * Reaching the threshold ends the game; it does not decide the winner. In a
 * lowest-wins game the player who crossed it is the one who lost, which is why
 * this is separate from the leader. Detection only -- the finish is an explicit
 * action, so two offline phones can never race to credit the ledger twice.
 */
export function gameOverReport(
  config: Record<string, unknown>,
  entries: { player_id: string; value: number }[],
): GameOverReport | null {
  const threshold = gameOverAtOf(config)
  if (threshold === null) return null
  const reached = entries.filter((entry) => Number.isFinite(entry.value) && entry.value >= threshold).map((e) => e.player_id)
  return { threshold, reached, over: reached.length > 0 }
}

export const WIN_CONDITIONS = [
  { value: 'highest', label: 'Highest total' },
  { value: 'lowest', label: 'Lowest total' },
  { value: 'target_score', label: 'Closest to target' },
] as const

/** Direction only, for a game that has no target to be close to. */
export const WIN_DIRECTIONS = WIN_CONDITIONS.filter((choice) => choice.value !== 'target_score')

/**
 * A game may only offer the choices it can actually honour: offering
 * 'target_score' without a target_score field would silently ignore the pick.
 */
export function winConditionOption(
  choices: readonly { value: string; label: string }[] = WIN_CONDITIONS,
): TemplateOption {
  return selectOption('win_condition', 'Win condition', 'highest', choices)
}

export function targetScoreOption(): TemplateOption {
  return numberOption('target_score', 'Target score', 500, 1, 100000)
}

/**
 * A threshold that ends the game when anybody reaches it. Distinct from
 * target_score, which ranks by closeness: this one only says "stop playing".
 */
export function gameOverAtOption(def: number, min: number, max: number): TemplateOption {
  return numberOption('game_over_at', 'Game over at', def, min, max)
}

export const win: Element = { id: 'win', options: [winConditionOption(), targetScoreOption()] }
