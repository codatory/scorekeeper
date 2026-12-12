// The configurable game: one setup screen of toggles, and a composition derived
// from them. A template is data, so "Generic" is a template whose element list is
// computed from its own config -- and because the config is canonical, every peer
// recovers the same composition from state alone, including an older precached
// shell joining a newer room.
//
// Two functions own the shape. `genericConfig` sanitizes what the form produced
// into the config that gets stored: a key that does not apply is absent, not
// false, because the derived rules read presence (a stray `game_over_at` would
// end a game nobody asked to end, and a stray `teams` array would turn a solo
// grid into partnerships). `genericUses` reads that config back into elements.
//
// Invalid combinations are refused at setup with a plain-language reason, never
// silently coerced. The reducer still folds any config safely.

import type { EngineKind, Team } from '../domain/types'
import { allowNegativeOption, bankModeOption, blindOptions, denominationsOption, startingStackOption } from './bank'
import { boolOff, labelList, numberOf, pick } from './config'
import { categoriesOption, agesOption } from './categories'
import { deathDirectionOption, deathThresholdOption, eliminateAtOption, eliminateDirectionOption, thresholdsOption } from './elimination'
import type { ElementUse } from './index'
import { queenOfSpadesOption } from './moon'
import { selectOption, textOption, toggleOption, type TemplateOption } from './options'
import { deltaEntryOption, roundCountOption, roundLabelsOption } from './rounds'
import { bossNameOption, bossPoolOption, floorOption, quickDeltasOption, startingLifeOption } from './tracks'
import { teamsOf } from './teams'
import { chessClockOption, incrementSecondsOption, roundSecondsOption, turnSecondsOption } from './timer'
import { bonusAbove63Option } from './upperBonus'
import { gameOverAtOption, targetScoreOption, winConditionOption, WIN_CONDITIONS } from './win'

/** The template id a configurable game carries. */
export const GENERIC_ID = 'generic'

export const GENERIC_MODES = [
  { value: 'round_ledger', label: 'Round ledger — players × rounds' },
  { value: 'live_counter', label: 'Live counters — tap a value up and down' },
  { value: 'category_tally', label: 'Category tally — an end-of-game sheet' },
  { value: 'freeform', label: 'Freeform grid — name the columns yourself' },
  { value: 'bank', label: 'Betting / bank — chips, pots, transfers' },
] as const

export type ScoringMode = (typeof GENERIC_MODES)[number]['value']

const MODES: readonly ScoringMode[] = GENERIC_MODES.map((mode) => mode.value)

/** The engine a mode scores through. Bid & trick stays a code template: its
 * two-phase rounds are real engine logic, not a toggle. */
const MODE_ENGINE: Record<ScoringMode, EngineKind> = {
  round_ledger: 'round_ledger',
  live_counter: 'live_counter',
  category_tally: 'category_tally',
  freeform: 'freeform',
  bank: 'bank',
}

export function scoringModeOf(config: Record<string, unknown>): ScoringMode {
  return pick(config.scoring_mode, MODES, 'round_ledger')
}

export function genericEngine(config: Record<string, unknown>): EngineKind {
  return MODE_ENGINE[scoringModeOf(config)]
}

export function genericTitleOf(config: Record<string, unknown>): string {
  const raw = config.game_title
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : 'Custom game'
}

/** The toggles, grouped as the setup screen shows them. */
export const GENERIC_TOGGLES: readonly { group: string; options: TemplateOption[] }[] = [
  {
    group: 'Scoring',
    options: [
      selectOption('scoring_mode', 'Scoring mode', 'round_ledger', GENERIC_MODES),
      textOption('game_title', 'Game name', 'Custom game'),
    ],
  },
  {
    group: 'Winning',
    options: [
      toggleOption('end_threshold', 'End at a threshold', false, 'Play stops when somebody reaches it; finishing stays a tap.'),
      toggleOption('dealer_rotation', 'Rotate the dealer', false),
    ],
  },
  {
    group: 'Table',
    options: [
      toggleOption('teams_enabled', 'Play in teams', false, 'Partnerships score together; the ledger still credits the players.'),
      toggleOption('elimination', 'Eliminate players', false, 'A life counter badges who is out; a scoring game needs a threshold.'),
      toggleOption('timer_enabled', 'Clocks and timers', false, 'A chess clock for two seats, or a shared round timer.'),
    ],
  },
  {
    group: 'House rules',
    options: [
      toggleOption('shoot_the_moon', 'Shoot the moon (Hearts)', false),
      toggleOption('bonus_above_63', '+35 at 63 (Yahtzee)', false),
    ],
  },
]

/**
 * The config a generic game stores: only the keys that apply to the chosen mode
 * and toggles. Absent means "not set", which is what every derived rule reads.
 */
export function genericConfig(raw: Record<string, unknown>): Record<string, unknown> {
  const mode = scoringModeOf(raw)
  const out: Record<string, unknown> = {
    scoring_mode: mode,
    game_title: genericTitleOf(raw),
    win_condition: pick(raw.win_condition, WIN_CONDITIONS.map((c) => c.value), 'highest'),
  }
  if (out.win_condition === 'target_score') {
    const target = numberOf(raw.target_score)
    if (target !== null) out.target_score = target
  }
  if (raw.end_threshold === true) {
    out.end_threshold = true
    const threshold = numberOf(raw.game_over_at)
    if (threshold !== null) out.game_over_at = threshold
  }
  if (raw.dealer_rotation === true) out.dealer_rotation = true
  if (raw.timer_enabled === true) {
    out.timer_enabled = true
    out.chess_clock = raw.chess_clock === true
    out.turn_seconds = numberOf(raw.turn_seconds) ?? 300
    out.increment_seconds = numberOf(raw.increment_seconds) ?? 0
    out.round_seconds = numberOf(raw.round_seconds) ?? 0
  }

  const teamsOn = raw.teams_enabled === true && mode !== 'live_counter' && mode !== 'bank'
  if (teamsOn) {
    out.teams_enabled = true
    out.teams = teamsOf({ teams: raw.teams })
  }

  if (mode === 'bank') {
    out.bank_mode = pick(raw.bank_mode, ['poker', 'bank'], 'poker')
    out.small_blind = numberOf(raw.small_blind) ?? 5
    out.big_blind = numberOf(raw.big_blind) ?? 10
    out.ante = numberOf(raw.ante) ?? 0
    out.denominations = typeof raw.denominations === 'string' ? raw.denominations : '1,5,25,100'
    // A board-game bank runs players negative by default; a poker stack does not.
    out.allow_negative = raw.allow_negative === true || out.bank_mode === 'bank'
    out.starting_stack = numberOf(raw.starting_stack) ?? 100
    return out
  }

  if (mode === 'live_counter') {
    out.starting_life = numberOf(raw.starting_life) ?? 20
    out.quick_deltas = typeof raw.quick_deltas === 'string' ? raw.quick_deltas : labelList(raw.quick_deltas).join(',')
    const floor = numberOf(raw.floor)
    if (floor !== null) out.floor = floor
    if (raw.boss_pool === true) {
      out.boss_pool = true
      out.boss_name = typeof raw.boss_name === 'string' ? raw.boss_name : 'Boss'
    }
    const death = numberOf(raw.death_threshold)
    if (death !== null) out.death_threshold = death
    out.death_direction = pick(raw.death_direction, ['at_or_below', 'at_or_above'], 'at_or_below')
    if (typeof raw.thresholds === 'string' && raw.thresholds.trim() !== '') out.thresholds = raw.thresholds
    out.all_eliminated = pick(raw.all_eliminated, ['most_life', 'no_winners'], 'most_life')
    return out
  }

  if (mode === 'category_tally') {
    out.categories = labelList(raw.categories).join(',')
    const ages = numberOf(raw.ages)
    if (ages !== null) out.ages = ages
    out.round_count = numberOf(raw.round_count) ?? 0
    return out
  }

  // round_ledger and freeform share the grid; freeform is the same engine shape
  // with the labels and absolute entry the blank sheet asks for.
  out.round_count = numberOf(raw.round_count) ?? 0
  const labels = labelList(raw.round_labels)
  if (labels.length > 0) out.round_labels = labels.join(',')
  out.delta_entry = mode === 'freeform' ? false : !boolOff(raw.delta_entry)
  if (raw.shoot_the_moon === true) {
    out.shoot_the_moon = true
    out.queen_of_spades = numberOf(raw.queen_of_spades) ?? 13
  }
  if (raw.bonus_above_63 === true) out.bonus_above_63 = true
  if (raw.elimination === true) {
    out.elimination = true
    const at = numberOf(raw.eliminate_at)
    if (at !== null) out.eliminate_at = at
    out.eliminate_direction = pick(raw.eliminate_direction, ['at_or_above', 'at_or_below'], 'at_or_above')
  }
  return out
}

/**
 * The composition a stored config resolves to. Pure, and the only way a generic
 * game's rules are recovered -- `elementsFor` calls it for any peer.
 */
export function genericUses(config: Record<string, unknown>): ElementUse[] {
  const mode = scoringModeOf(config)
  const uses: ElementUse[] = []

  if (mode === 'bank') {
    uses.push({
      id: 'bank',
      options: [bankModeOption(), ...blindOptions(), denominationsOption(), allowNegativeOption(), startingStackOption()],
    })
    if (config.dealer_rotation === true) uses.push({ id: 'dealer' })
    // The same win fields as every other mode: the toggles above always offer
    // win_condition and the threshold, so omitting the fields here would leave a
    // host with a permanent validation message and no control to satisfy it.
    uses.push({ id: 'win', options: winOptions(config) })
    return uses
  }

  if (mode === 'live_counter') {
    uses.push({
      id: 'tracks',
      options: [
        startingLifeOption(20, 0, 9999),
        quickDeltasOption(),
        floorOption(),
        bossPoolOption(),
        bossNameOption(),
        deathThresholdOption(),
        deathDirectionOption(),
        thresholdsOption(),
      ],
    })
    // A life game always has an "out" rule; the thresholds are its parameters.
    uses.push({ id: 'elimination' })
  } else if (mode === 'category_tally') {
    uses.push({ id: 'categories', options: [categoriesOption('food,eggs,birds,end_round'), agesOption()] })
    uses.push({ id: 'rounds', options: [roundCountOption(0, 0, 99, 'Expands a round-bonus category into one column per round.')] })
  } else {
    if (config.shoot_the_moon === true) uses.push({ id: 'moon', options: [queenOfSpadesOption()] })
    uses.push({
      id: 'rounds',
      options: [roundCountOption(0, 0, 99, '0 means play it by ear.'), roundLabelsOption(), deltaEntryOption(mode !== 'freeform')],
    })
    if (config.bonus_above_63 === true) uses.push({ id: 'upper_bonus', options: [bonusAbove63Option()] })
    if (config.elimination === true) {
      uses.push({ id: 'elimination', options: [eliminateAtOption(), eliminateDirectionOption()] })
    }
  }

  if (config.teams_enabled === true && mode !== 'live_counter') uses.push({ id: 'teams' })
  if (config.dealer_rotation === true) uses.push({ id: 'dealer' })
  if (config.timer_enabled === true) {
    uses.push({
      id: 'timer',
      options: [chessClockOption(), turnSecondsOption(), incrementSecondsOption(), roundSecondsOption()],
    })
  }
  uses.push({ id: 'win', options: winOptions(config) })
  return uses
}

/** The win fields, with the threshold only when the toggle asked for one. */
function winOptions(config: Record<string, unknown>): TemplateOption[] {
  return config.end_threshold === true
    ? [winConditionOption(), targetScoreOption(), gameOverAtOption(100, -100000, 100000)]
    : [winConditionOption(), targetScoreOption()]
}

/**
 * Why this combination cannot start, in plain language, or null when it can.
 * Takes the *raw* form state, not the sanitized config: sanitizing drops a rule
 * that does not apply to the chosen mode, and the host needs to be told why
 * rather than watching the toggle silently do nothing.
 *
 * The setup screen shows the reason and disables Start; nothing is coerced.
 */
export function genericProblem(
  raw: Record<string, unknown>,
  playerCount: number,
  teams: readonly Team[] = [],
): string | null {
  const mode = scoringModeOf(raw)
  const teamsOn = raw.teams_enabled === true && mode !== 'live_counter' && mode !== 'bank'
  if (playerCount < 1) return 'Add at least one player.'
  if (raw.win_condition === 'target_score' && numberOf(raw.target_score) === null) {
    return 'Closest to target needs a target score.'
  }
  if (raw.end_threshold === true && numberOf(raw.game_over_at) === null) {
    return 'Ending at a threshold needs the threshold value.'
  }
  if (raw.elimination === true && mode !== 'live_counter' && numberOf(raw.eliminate_at) === null) {
    return 'Elimination needs a threshold: the total that knocks a player out.'
  }
  if (raw.teams_enabled === true && mode === 'live_counter') {
    return 'Team life totals are not supported yet — a shared life pool needs its own track. Turn teams off or pick a scoring mode.'
  }
  if (raw.teams_enabled === true && mode === 'bank') {
    return 'A bank game scores individuals, not partnerships. Turn teams off.'
  }
  if (mode === 'category_tally' && labelList(raw.categories).length === 0) {
    return 'A category tally needs at least one category.'
  }
  if (raw.bonus_above_63 === true && mode !== 'round_ledger' && mode !== 'freeform') {
    return 'The +35 upper-section bonus only applies to a round ledger.'
  }
  if (raw.shoot_the_moon === true && mode !== 'round_ledger' && mode !== 'freeform') {
    return 'Shoot the moon only applies to a round ledger.'
  }
  if (raw.timer_enabled === true && raw.chess_clock === true) {
    // The resolved partnerships, not raw.teams: the form keeps them in its own
    // state and only merges them into the config it stores.
    const seats = teamsOn ? teams.length : playerCount
    if (seats !== 2) return 'A chess clock runs between exactly two seats — two players, or two teams.'
  }
  // A race counts up to a target. Left at zero every seat crosses it on frame
  // one, so the whole table would be badged out and credited as the winner.
  if (raw.death_direction === 'at_or_above' && (numberOf(raw.death_threshold) ?? 0) <= 0) {
    return 'A race needs a target above zero — otherwise everybody has already reached it.'
  }
  return null
}

/**
 * The toggle keys alone, so the setup screen can keep them out of the parameter
 * form: a composed element may declare the same key (upper_bonus does), and
 * rendering it twice would put two controls for one setting on one screen.
 */
export const GENERIC_TOGGLE_KEYS: readonly string[] = GENERIC_TOGGLES.flatMap((group) =>
  group.options.filter((option) => option.kind === 'toggle').map((option) => option.key),
)
