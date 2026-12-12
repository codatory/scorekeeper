// The starter preset pack: games expressed purely as configuration.
//
// These are build data, not room state -- any table can start one without
// importing anything. "Save as template" copies one into the room's presets so
// the whole table sees it, and export/import moves it between nights.
//
// A game whose rules cannot be expressed as toggles stays a code template in
// templates/index.ts: Oh Hell's two-phase rounds and the Hook, Yahtzee's fixed
// thirteen categories with the upper-section bonus wired to its own sheet, and
// Spades' partnership bag fold. Hearts and Wingspan DO run as presets, and
// elements/__tests__/generic.test.ts pins that they score identically to the code
// templates.

import type { EngineKind } from '../domain/types'
import { genericConfig, genericEngine } from '../elements/generic'

export interface StarterPreset {
  name: string
  engine: EngineKind
  config: Record<string, unknown>
}

function starter(name: string, raw: Record<string, unknown>): StarterPreset {
  const config = genericConfig({ ...raw, game_title: name })
  return { name, engine: genericEngine(config), config }
}

export const STARTER_PRESETS: readonly StarterPreset[] = [
  starter('Hearts', {
    scoring_mode: 'round_ledger',
    win_condition: 'lowest',
    end_threshold: true,
    game_over_at: 100,
    shoot_the_moon: true,
    queen_of_spades: 13,
    delta_entry: false,
  }),
  starter('Golf', {
    scoring_mode: 'round_ledger',
    win_condition: 'lowest',
    round_count: 9,
    round_labels: '1,2,3,4,5,6,7,8,9',
    delta_entry: true,
  }),
  starter('Rummy', { scoring_mode: 'round_ledger', win_condition: 'highest', delta_entry: true }),
  starter('Scrabble', { scoring_mode: 'round_ledger', win_condition: 'highest', delta_entry: true }),
  starter('Farkle', {
    scoring_mode: 'round_ledger',
    win_condition: 'highest',
    end_threshold: true,
    game_over_at: 10000,
    delta_entry: true,
  }),
  starter('Phase 10', {
    scoring_mode: 'round_ledger',
    win_condition: 'lowest',
    round_count: 10,
    round_labels: 'Phase 1,Phase 2,Phase 3,Phase 4,Phase 5,Phase 6,Phase 7,Phase 8,Phase 9,Phase 10',
    delta_entry: true,
  }),
  starter('Skip-Bo', {
    scoring_mode: 'round_ledger',
    win_condition: 'highest',
    end_threshold: true,
    game_over_at: 500,
    delta_entry: true,
  }),
  starter('Uno', {
    scoring_mode: 'round_ledger',
    win_condition: 'highest',
    end_threshold: true,
    game_over_at: 500,
    delta_entry: true,
  }),
  starter('Mexican Train', {
    scoring_mode: 'round_ledger',
    win_condition: 'lowest',
    delta_entry: true,
  }),
  starter('Qwirkle', { scoring_mode: 'round_ledger', win_condition: 'highest', delta_entry: true }),
  starter('Wingspan', {
    scoring_mode: 'category_tally',
    categories: 'food,eggs,birds,end_round',
    round_count: 4,
  }),
  starter('7 Wonders', {
    scoring_mode: 'category_tally',
    categories: 'military,science,guilds,wonders,gold,city',
    ages: 3,
  }),
]

export function starterByName(name: string): StarterPreset | undefined {
  return STARTER_PRESETS.find((preset) => preset.name === name)
}
