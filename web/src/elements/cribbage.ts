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
  const target = intIn(config.target, 2, 1000, 121)
  return {
    target,
    // The lines are fractions of the target by tradition (91 and 61 of 121), but
    // a house game may move them; they are clamped below the target so a line can
    // never sit past the winning post.
    skunk: Math.min(target - 1, intIn(config.skunk, 1, 999, 91)),
    double_skunk: Math.min(target - 1, intIn(config.double_skunk, 1, 999, 61)),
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
  // Highest points wins the race to the post; a tie is a tie, and the table
  // finishes it explicitly rather than the derivation picking one.
  const winner = reached.length > 0 ? reached.reduce((a, b) => (b.points > a.points ? b : a)).player_id : null
  let margin: CribbageMargin = 'none'
  if (winner !== null) {
    const others = rows.filter((row) => row.player_id !== winner)
    const behind = others.length > 0 ? Math.min(...others.map((row) => row.points)) : config.target
    margin = behind < config.double_skunk ? 'double_skunk' : behind < config.skunk ? 'skunk' : 'game'
  }

  return { config, rows, crib, winner, margin }
}

export function cribbageTargetOption(): TemplateOption {
  return numberOption('target', 'Play to', 121, 2, 1000)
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
  options: [cribbageTargetOption(), cribbageSkunkOption(), cribbageDoubleSkunkOption(), cribbageModeOption()],
}
