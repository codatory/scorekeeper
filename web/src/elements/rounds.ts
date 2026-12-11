// The rounds element: the players x rounds grid and its entry conventions.
//
// Owns the round-structure keys. A tally template can compose it too, purely to
// parameterize per-round columns (Wingspan's end-round bonuses), which is why
// round_count lives here rather than inside one engine.
//
// The grid backs both the round_ledger and freeform engines: the engine
// describes the shape of the data, not the game.

import type { ActiveGame, RoundData } from '../domain/types'
import { intIn, labelList } from './config'
import { own, ownNumber } from '../lib/own'
import type { Element } from './index'
import { numberOption, textOption, toggleOption, type TemplateOption } from './options'
import { entityIds } from './teams'
import { upperBonusReport } from './upperBonus'
import { leaderFor, targetOf, winConditionOf, type Leader, type WinCondition } from './win'

/** The raw entry for a round, or undefined while nobody has written to it. */
export function findRound(game: ActiveGame, roundNumber: number): RoundData | undefined {
  return game.rounds.find((r) => r.round === roundNumber)
}

/** How many rounds the game declared. 0 means play it by ear. */
export function roundCountOf(config: Record<string, unknown>): number {
  return intIn(config.round_count, 0, 99, 0)
}

/** Column labels are display only; the canonical column key stays the round number. */
export function roundLabelsOf(config: Record<string, unknown>): string[] {
  return labelList(config.round_labels)
}

export interface LedgerCell {
  round: number
  value: number | null
}

export interface LedgerRow {
  player_id: string
  cells: LedgerCell[]
  total: number
  /** Points added on top of the round sum, e.g. Yahtzee's upper-section bonus. */
  bonus: number
}

export interface LedgerView {
  rounds: number[]
  rows: LedgerRow[]
  leader: Leader | null
  win_condition: WinCondition
  target: number | null
  bonus: Record<string, number>
  /** Whether the bonus rule is actually running, so a view never advertises an off rule. */
  bonus_active: boolean
  /** Why a declared bonus is not running, in plain language. */
  bonus_note: string | null
}

/** Players × rounds grid with running totals. Also backs the freeform engine. */
export function roundLedgerView(game: ActiveGame): LedgerView {
  const condition = winConditionOf(game.config)
  const target = targetOf(game.config)
  const configured = roundCountOf(game.config)

  const rounds = new Set<number>(game.rounds.map((r) => r.round))
  rounds.add(game.current_round)
  // A declared round count shows the whole sheet from the start. Rounds outside
  // it are still listed: a score already entered is never hidden by a config.
  for (let n = 1; n <= configured; n++) rounds.add(n)
  const ordered = [...rounds].sort((a, b) => a - b)
  // One index instead of a find per cell: the grid is participants x rounds,
  // and a lookup each way was quadratic in the table size.
  const entryByRound = new Map(game.rounds.map((r) => [r.round, r]))
  // A team game scores into team-id cells, so the grid rows are the partnerships.
  const seats = entityIds(game)
  const bonusReport = upperBonusReport(game.config, game.rounds, seats, configured)

  const rows = seats.map((playerID) => {
    const cells = ordered.map((round) => {
      const entry = entryByRound.get(round)
      const value = entry ? ownNumber(entry.scores, playerID) : null
      return { round, value }
    })
    const bonus = own(bonusReport.byPlayer, playerID) ?? 0
    const total = cells.reduce((sum, cell) => sum + (cell.value ?? 0), 0) + bonus
    return { player_id: playerID, cells, total, bonus }
  })

  // One selector for the board and the ledger, so a crowned leader can never
  // disagree with the winners the finish event records.
  const leader = leaderFor(
    rows.map((row) => ({ player_id: row.player_id, value: row.total })),
    game.config,
  )

  return {
    rounds: ordered,
    rows,
    leader,
    win_condition: condition,
    target,
    bonus: bonusReport.byPlayer,
    bonus_active: bonusReport.active,
    bonus_note: bonusReport.note,
  }
}

/**
 * Three templates ask for a round count; keeping the key and label in one place
 * stops them drifting apart. Bounds stay per-game, and 0 means play it by ear.
 */
export function roundCountOption(defaultRounds: number, min: number, max: number, hint?: string): TemplateOption {
  return numberOption('round_count', 'Rounds', defaultRounds, min, max, hint)
}

export function deltaEntryOption(def: boolean): TemplateOption {
  return toggleOption('delta_entry', 'Enter round deltas', def)
}

export function roundLabelsOption(def = ''): TemplateOption {
  return textOption('round_labels', 'Round labels', def, 'Comma separated; leave blank for numbered rounds.')
}

export const rounds: Element = {
  id: 'rounds',
  scores(game) {
    return Object.fromEntries(roundLedgerView(game).rows.map((row) => [row.player_id, row.total]))
  },
}
