// The cribbage element: a pegging board over the live counter.
//
// Canonical state is counter events on the primary track ('points'), exactly as
// Commander's life is. Everything here is derived: the 121-point track, the skunk
// and double-skunk lines, the crib marker that rotates with the dealer, and the
// two entry modes. Reaching 121 raises the win element's banner -- finishing stays
// an explicit tap, so two offline phones cannot race to credit the ledger twice.
//
// Skunk is a match-play margin, not a rule the reducer enforces: the winner
// reached the target while the loser was still short of the skunk line. It is
// reported, never used to change the score.

import type { ActiveGame } from '../domain/types'
import { intIn, pick } from './config'
import { dealerId } from './dealer'
import type { Element } from './index'
import { numberOption, selectOption, type TemplateOption } from './options'
import { liveCounterView, trackValue } from './tracks'

/** The track cribbage counts up. Pinned by the template, not a form field. */
export const CRIBBAGE_TRACK = 'points'

export const CRIBBAGE_MODES = [
  { value: 'pegging', label: 'Pegging — tap each score as it happens' },
  { value: 'hand', label: 'Hand count — enter each hand total' },
] as const

export type CribbageMode = (typeof CRIBBAGE_MODES)[number]['value']

const MODES: readonly CribbageMode[] = CRIBBAGE_MODES.map((mode) => mode.value)

export interface CribbageConfig {
  target: number
  skunk: number
  double_skunk: number
  entry_mode: CribbageMode
}

export function parseCribbage(config: Record<string, unknown>): CribbageConfig {
  // One field for the winning post: the win element's `game_over_at` is what
  // raises the banner, so the board reads the same number rather than keeping a
  // second "play to" that a host could move out of step with the win rule.
  const target = intIn(config.game_over_at, 2, 1000, 121)
  // The lines are fractions of the target by tradition (91 and 61 of 121), but
  // a house game may move them. They are clamped below the target, and the
  // double-skunk line is held below the skunk line: the classifier reports the
  // worse margin first, so an inverted pair would name a double skunk for a
  // loser who only missed the skunk.
  const skunk = Math.min(target - 1, intIn(config.skunk, 1, 999, 91))
  return {
    target,
    skunk,
    double_skunk: Math.min(skunk - 1, intIn(config.double_skunk, 1, 999, 61)),
    entry_mode: pick(config.entry_mode, MODES, 'pegging'),
  }
}

/** The pegging jumps: a go, a pair, a run, a flush, his heels. */
export const PEGGING_JUMPS = [1, 2, 3, 4, 5, 6]

export interface CribbageRow {
  player_id: string
  points: number
  /** How far along the track, 0..1, for the peg's position. */
  fraction: number
  past_skunk: boolean
  past_double_skunk: boolean
  has_crib: boolean
}

export type CribbageMargin = 'none' | 'game' | 'skunk' | 'double_skunk'

export interface CribbageView {
  config: CribbageConfig
  rows: CribbageRow[]
  crib: string | null
  /** Set once somebody reaches the target; the margin names how far behind the loser was. */
  winner: string | null
  margin: CribbageMargin
}

export function cribbageView(game: ActiveGame): CribbageView {
  const config = parseCribbage(game.config)
  const counters = liveCounterView(game)
  const crib = dealerId(game)

  const rows = counters.rows.map<CribbageRow>((row) => {
    const points = trackValue(row, counters.primary) ?? 0
    return {
      player_id: row.player_id,
      points,
      fraction: Math.max(0, Math.min(1, points / config.target)),
      past_skunk: points >= config.skunk,
      past_double_skunk: points >= config.double_skunk,
      has_crib: row.player_id === crib,
    }
  })

  const reached = rows.filter((row) => row.points >= config.target)
  // A shared top score is a tie: the derivation does not pick a winner by seat
  // order, and the table finishes it explicitly (the finish sheet names one).
  const top = reached.length > 0 ? Math.max(...reached.map((row) => row.points)) : null
  const leaders = top === null ? [] : reached.filter((row) => row.points === top)
  const winner = leaders.length === 1 ? leaders[0]!.player_id : null
  let margin: CribbageMargin = 'none'
  if (winner !== null) {
    const others = rows.filter((row) => row.player_id !== winner)
    const behind = others.length > 0 ? Math.min(...others.map((row) => row.points)) : config.target
    margin = behind < config.double_skunk ? 'double_skunk' : behind < config.skunk ? 'skunk' : 'game'
  }

  return { config, rows, crib, winner, margin }
}

export function cribbageSkunkOption(): TemplateOption {
  return numberOption('skunk', 'Skunk line', 91, 1, 999)
}

export function cribbageDoubleSkunkOption(): TemplateOption {
  return numberOption('double_skunk', 'Double-skunk line', 61, 1, 999)
}

export function cribbageModeOption(): TemplateOption {
  return selectOption('entry_mode', 'Entry', 'pegging', CRIBBAGE_MODES)
}

export const cribbage: Element = {
  id: 'cribbage',
  options: [cribbageSkunkOption(), cribbageDoubleSkunkOption(), cribbageModeOption()],
}
