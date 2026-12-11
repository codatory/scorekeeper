// The formula elements: what a made bid scores, and the zero-bid house bonus.
//
// Split in two because they are independent house rules -- a table can change
// the scoring preset and keep the bonus, or the reverse -- and because the setup
// form offers them on either side of the Hook toggle.
//
// None of this is canonical state and none of it exists in Go. The reducer only
// stores raw bids and tricks; every number a player sees as a "score" for a
// wagering game is computed here.

import { intIn, pick } from './config'
import type { Element } from './index'
import { selectOption, type TemplateOption } from './options'

export const OHHELL_PRESETS = [
  { value: 'classic_10_plus_bid', label: 'Classic: 10 + bid, else 0' },
  { value: 'classic_10_plus_2x_bid', label: 'Double: 10 + 2 × bid, else 0' },
  { value: 'squared_bid', label: 'Squared: 10 + bid², else 0' },
  { value: 'penalty_for_miss', label: 'Penalty: 10 + bid, else −|bid − tricks|' },
] as const

/** Derived from the labelled choices, so a legal preset always has a UI choice. */
export type ScoringPreset = (typeof OHHELL_PRESETS)[number]['value']

const PRESETS: readonly ScoringPreset[] = OHHELL_PRESETS.map((preset) => preset.value)

/**
 * Each preset is a make/miss pair, which keeps the zero-bid bonus in one place
 * instead of four near-duplicate formulas.
 */
const PRESET_TABLE: Record<ScoringPreset, { make: (bid: number) => number; miss: (bid: number, tricks: number) => number }> = {
  classic_10_plus_bid: { make: (bid) => 10 + bid, miss: () => 0 },
  classic_10_plus_2x_bid: { make: (bid) => 10 + 2 * bid, miss: () => 0 },
  squared_bid: { make: (bid) => 10 + bid * bid, miss: () => 0 },
  penalty_for_miss: { make: (bid) => 10 + bid, miss: (bid, tricks) => -Math.abs(bid - tricks) },
}

export interface FormulaConfig {
  scoring_preset: ScoringPreset
  zero_bid_bonus: number
}

export function parseFormula(config: Record<string, unknown> | undefined): FormulaConfig {
  const raw = config ?? {}
  return {
    scoring_preset: pick(raw.scoring_preset, PRESETS, 'classic_10_plus_bid'),
    // Deliberately wider than the form's 0/5/10: a house rule synced from another
    // build is honoured rather than silently rewritten. 25 is a sanity ceiling,
    // not a rule -- a bonus larger than the round itself is not a bonus.
    zero_bid_bonus: intIn(raw.zero_bid_bonus, 0, 25, 0),
  }
}

/**
 * Points for one player in one round, or null while the round is still being
 * filled in. A made 0 bid picks up the optional bonus.
 */
export function roundPoints(
  bid: number | null | undefined,
  tricks: number | null | undefined,
  config: FormulaConfig,
): number | null {
  if (bid == null || tricks == null) return null
  // config may come from an API payload or stale storage rather than
  // parseFormula, and the table is a plain object, so guard the lookup.
  const preset = Object.hasOwn(PRESET_TABLE, config.scoring_preset)
    ? PRESET_TABLE[config.scoring_preset]
    : PRESET_TABLE.classic_10_plus_bid
  if (bid === tricks) {
    // config may come from an API payload or stale storage rather than
    // parseFormula: a missing or non-numeric bonus must not push NaN into
    // the totals, where pickLeader's finite check would then silently drop the
    // player from the standings.
    const bonus = Number.isFinite(config.zero_bid_bonus) ? config.zero_bid_bonus : 0
    return preset.make(bid) + (bid === 0 ? bonus : 0)
  }
  return preset.miss(bid, tricks)
}

export function scoringPresetOption(): TemplateOption {
  return selectOption('scoring_preset', 'Scoring formula', 'classic_10_plus_bid', OHHELL_PRESETS)
}

export function zeroBidBonusOption(): TemplateOption {
  return selectOption('zero_bid_bonus', 'Zero-bid bonus', '0', [
    { value: '0', label: 'None' },
    { value: '5', label: '+5 for a made 0 bid' },
    { value: '10', label: '+10 for a made 0 bid' },
  ])
}

export const formula: Element = { id: 'formula', options: [scoringPresetOption()] }

export const zeroBid: Element = { id: 'zero_bid', options: [zeroBidBonusOption()] }
