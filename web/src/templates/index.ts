// Declarative game templates: each one is a composition of elements.
//
// Four composable scoring engines plus a freeform builder cover every game in
// the spec's catalogue, so the UI never needs a per-game screen. A template
// declares which elements it uses and which of their options it exposes; the
// setup form, the boards and the television are all assembled from that list.
//
// Nothing here is duplicated in Go. The reducer stores `config` opaquely; every
// rule an element interprets is derived view state.

import type { ActiveGame, EngineKind } from '../domain/types'
import {
  composeDefaults,
  composeOptions,
  elementById,
  ENGINE_DEFAULTS,
  type ElementUse,
} from '../elements'
import {
  GENERIC_ID,
  genericConfig,
  genericEngine,
  genericTitleOf,
  genericUses,
} from '../elements/generic'
import { categoriesOption, agesOption } from '../elements/categories'
import { deathDirectionOption, deathThresholdOption } from '../elements/elimination'
import { scoringPresetOption, teamScoringPresetOption, zeroBidBonusOption } from '../elements/formula'
import { hookOption } from '../elements/hook'
import { queenOfSpadesOption, shootTheMoonOption } from '../elements/moon'
import type { TemplateOption } from '../elements/options'
import { fixedRoundsOption, maxCardsOption, roundProgressionOption } from '../elements/progression'
import { deltaEntryOption, roundCountOption, roundLabelsOption } from '../elements/rounds'
import {
  bossNameOption,
  bossPoolOption,
  floorOption,
  quickDeltasOption,
  startingLifeOption,
} from '../elements/tracks'
import { bonusAbove63Option } from '../elements/upperBonus'
import { gameOverAtOption, winConditionOption, WIN_DIRECTIONS } from '../elements/win'

export type { TemplateOption } from '../elements/options'
export type { ElementUse } from '../elements'

export interface GameTemplate {
  id: string
  title: string
  engine: EngineKind
  blurb: string
  /** Decorative suit accent for card-game headers. */
  accent?: string
  /** The composition: which elements this game is made of, in form order. */
  elements: readonly ElementUse[]
  /** The flattened setup form, projected from the composition once at load. */
  options: TemplateOption[]
}

function defineTemplate(spec: Omit<GameTemplate, 'options'>): GameTemplate {
  // A typo in a hand-written composition would otherwise fail silently: the
  // setup fields disappear, nextRound stops re-opening bidding, and the
  // elimination override never applies. Every template goes through here, so
  // this is the one place that can fail loudly at module load.
  for (const use of spec.elements) {
    if (!elementById(use.id)) {
      throw new Error(`template ${spec.id} declares unknown element "${use.id}"`)
    }
  }
  return { ...spec, options: composeOptions(spec.elements) }
}

/**
 * Oh Hell is the first-class wagering template: two-phase rounds, a rotating
 * dealer chip, the Hook rule and four scoring presets. Every part of it is an
 * element another wagering game could recompose differently.
 */
export const OHHELL: GameTemplate = defineTemplate({
  id: 'oh_hell',
  title: 'Oh Hell!',
  engine: 'bid_and_trick',
  blurb: 'Bid exactly the tricks you will take. Exact bids score; the dealer eats the screw.',
  accent: '♠',
  elements: [
    { id: 'wagering' },
    { id: 'progression', options: [roundProgressionOption(), maxCardsOption()] },
    { id: 'formula', options: [scoringPresetOption()] },
    { id: 'hook', options: [hookOption()] },
    { id: 'zero_bid', options: [zeroBidBonusOption()] },
    { id: 'dealer' },
    { id: 'win', options: [] },
  ],
})

export const GENERIC_ROUND_LEDGER: GameTemplate = defineTemplate({
  id: 'generic_round_ledger',
  title: 'Round Ledger',
  engine: 'round_ledger',
  blurb: 'Players × rounds grid with running totals. Rummy, Scrabble, Golf, anything.',
  elements: [
    { id: 'win' },
    { id: 'rounds', options: [roundCountOption(0, 0, 99, '0 means play it by ear.'), deltaEntryOption(true)] },
  ],
})

/**
 * Spades reuses the wagering round machinery with a different deal and a
 * different formula: the partnership makes its combined bid, a nil is a side
 * bet, and bags accumulate across rounds. Bids and tricks stay per player.
 */
export const SPADES: GameTemplate = defineTemplate({
  id: 'spades',
  title: 'Spades',
  engine: 'bid_and_trick',
  blurb: 'Partnerships bid together. Nil is a side bet; ten bags cost you 100.',
  accent: '♠',
  elements: [
    { id: 'wagering' },
    {
      id: 'progression',
      options: [roundProgressionOption(), maxCardsOption(), fixedRoundsOption()],
      defaults: { round_progression: 'fixed', max_cards: 13, fixed_rounds: 13 },
    },
    { id: 'formula', options: [teamScoringPresetOption()], defaults: { scoring_preset: 'spades_nil' } },
    { id: 'teams' },
    { id: 'dealer' },
    {
      id: 'win',
      options: [winConditionOption(WIN_DIRECTIONS), gameOverAtOption(500, 100, 2000)],
      defaults: { win_condition: 'highest', game_over_at: 500 },
    },
  ],
})

/** Any partnership game scored by hand: Bridge-style, or the house rules you use. */
export const TEAM_ROUND_LEDGER: GameTemplate = defineTemplate({
  id: 'team_round_ledger',
  title: 'Team Ledger',
  engine: 'round_ledger',
  blurb: 'Partnerships × rounds with running totals. Score the team, credit the players.',
  elements: [
    { id: 'teams' },
    { id: 'win' },
    { id: 'rounds', options: [roundCountOption(0, 0, 99, '0 means play it by ear.'), deltaEntryOption(true)] },
  ],
})

export const EUCHRE: GameTemplate = defineTemplate({
  id: 'euchre',
  title: 'Euchre',
  engine: 'round_ledger',
  blurb: 'Partnerships take tricks. A march is 2, a loner 4, and being euchred gives them 2.',
  accent: '♣',
  elements: [
    { id: 'teams' },
    { id: 'euchre' },
    {
      id: 'win',
      options: [winConditionOption(WIN_DIRECTIONS), gameOverAtOption(10, 5, 100)],
      defaults: { win_condition: 'highest', game_over_at: 10 },
    },
    { id: 'rounds', options: [roundCountOption(0, 0, 99, '0 means play it by ear.'), deltaEntryOption(false)] },
    { id: 'dealer' },
  ],
})

export const HEARTS: GameTemplate = defineTemplate({
  id: 'hearts',
  title: 'Hearts',
  engine: 'round_ledger',
  blurb: 'Lowest total wins. Shoot the moon in one tap; the shooter takes the negative.',
  accent: '♥',
  elements: [
    { id: 'moon', options: [queenOfSpadesOption(), shootTheMoonOption()] },
    {
      id: 'win',
      // Direction only: Hearts has no target to be close to, and offering
      // 'target_score' without a target field would silently ignore the pick.
      options: [winConditionOption(WIN_DIRECTIONS), gameOverAtOption(100, 25, 1000)],
      defaults: { win_condition: 'lowest' },
    },
    { id: 'rounds', options: [] },
  ],
})

/** The fixed Yahtzee sheet: six upper categories, then the seven lower ones. */
const YAHTZEE_CATEGORIES =
  'Aces,Twos,Threes,Fours,Fives,Sixes,Three of a kind,Four of a kind,Full house,Small straight,Large straight,Yahtzee,Chance'

export const YAHTZEE: GameTemplate = defineTemplate({
  id: 'yahtzee',
  title: 'Yahtzee',
  engine: 'round_ledger',
  blurb: 'Thirteen named categories, one total per player, +35 for 63 or more up top.',
  elements: [
    { id: 'rounds', options: [roundCountOption(13, 1, 13), roundLabelsOption(YAHTZEE_CATEGORIES)] },
    { id: 'upper_bonus', options: [bonusAbove63Option()] },
    { id: 'win', options: [] },
  ],
})

export const MTG_COMMANDER: GameTemplate = defineTemplate({
  id: 'mtg_commander',
  title: 'Commander',
  engine: 'live_counter',
  blurb: 'Oversized life taps plus commander and poison counters.',
  elements: [{ id: 'tracks' }, { id: 'elimination' }, { id: 'win', options: [] }],
})

/**
 * The parameterized counter Commander is a preset of: start value, tap amounts,
 * a floor and a death threshold are config, so an HP game needs no screen.
 */
export const LIFE_COUNTER: GameTemplate = defineTemplate({
  id: 'life_counter',
  title: 'Life Counter',
  engine: 'live_counter',
  blurb: 'Any HP game. Pick a start value and tap damage — 20, 30, 50, your own.',
  elements: [
    { id: 'tracks', options: [startingLifeOption(20, 1, 999), quickDeltasOption(), floorOption()] },
    { id: 'elimination', options: [] },
    { id: 'win', options: [] },
  ],
})

export const BOSS_POOL: GameTemplate = defineTemplate({
  id: 'boss_pool',
  title: 'Boss Pool',
  engine: 'live_counter',
  blurb: 'One shared counter the whole table hits. Everybody wins when it dies.',
  elements: [
    {
      id: 'tracks',
      options: [
        bossPoolOption(),
        bossNameOption(),
        startingLifeOption(100, 1, 9999),
        quickDeltasOption(),
        floorOption(),
      ],
      defaults: { boss_pool: true },
    },
    { id: 'elimination', options: [] },
    { id: 'win', options: [] },
  ],
})

export const RACE_TO_TARGET: GameTemplate = defineTemplate({
  id: 'race_to_target',
  title: 'Race to Target',
  engine: 'live_counter',
  blurb: 'Count up; the first seat to reach the target wins. The death threshold, inverted.',
  elements: [
    {
      id: 'tracks',
      options: [
        startingLifeOption(0, 0, 999),
        deathThresholdOption(100, 1, 100000),
        deathDirectionOption(),
        quickDeltasOption('1,5,10'),
      ],
      defaults: { death_direction: 'at_or_above' },
    },
    { id: 'elimination', options: [] },
    { id: 'win', options: [] },
  ],
})

/**
 * The bank engine: chips in, chips out. Poker and a board-game bank are presets
 * of the same element -- the difference is whether there is a pot and whether a
 * stack may go negative. Side pots, the odd chip and settlement are derived.
 */
export const POKER: GameTemplate = defineTemplate({
  id: 'poker',
  title: 'Poker',
  engine: 'bank',
  blurb: 'Buy-ins, blinds and pots. Side pots and the odd chip are derived; settlement ends the night.',
  accent: '♦',
  elements: [{ id: 'bank' }, { id: 'dealer' }, { id: 'win', options: [] }],
})

export const BANK: GameTemplate = defineTemplate({
  id: 'bank',
  title: 'Board-game Bank',
  engine: 'bank',
  blurb: 'Monopoly-style transfers between players. Negative stacks allowed, no pot.',
  accent: '♦',
  elements: [
    { id: 'bank', defaults: { bank_mode: 'bank', allow_negative: true } },
    { id: 'win', options: [] },
  ],
})

/**
 * A chess clock is a turn tool, not a scoring engine: it composes onto a ledger
 * so the game can still record its result, and the clock runs between two seats.
 */
export const CHESS: GameTemplate = defineTemplate({
  id: 'chess',
  title: 'Chess Clock',
  engine: 'round_ledger',
  blurb: 'Two seats, one running clock. A press passes the turn and adds the increment.',
  elements: [
    { id: 'timer', defaults: { chess_clock: true, turn_seconds: 300, increment_seconds: 0 } },
    { id: 'win', options: [] },
    { id: 'rounds', options: [roundCountOption(0, 0, 99, '0 means play it by ear.'), deltaEntryOption(false)] },
  ],
})

/**
 * Cribbage is the live counter counting up: the primary track is pinned to
 * 'points' (structural config, not a form field) and the pegging board, the skunk
 * lines and the crib marker are all derived over those counter events.
 */
export const CRIBBAGE: GameTemplate = defineTemplate({
  id: 'cribbage',
  title: 'Cribbage',
  engine: 'live_counter',
  blurb: 'The pegging board to 121, skunk and double-skunk lines, and the crib rotating with the deal.',
  accent: '♣',
  elements: [
    {
      id: 'tracks',
      options: [quickDeltasOption('1,2,3,4,5,6')],
      pins: { primary_track: 'points', starting_life: 0 },
    },
    { id: 'cribbage' },
    { id: 'dealer' },
    {
      id: 'win',
      options: [winConditionOption(WIN_DIRECTIONS), gameOverAtOption(121, 2, 1000)],
      defaults: { win_condition: 'highest', game_over_at: 121 },
    },
  ],
})

export const WINGSPAN: GameTemplate = defineTemplate({
  id: 'wingspan',
  title: 'Wingspan',
  engine: 'category_tally',
  blurb: 'End-of-game sheet: food, eggs, birds and round bonuses.',
  elements: [
    { id: 'categories', options: [categoriesOption('food,eggs,birds,end_round')] },
    { id: 'rounds', options: [roundCountOption(4, 1, 10)] },
    { id: 'win', options: [] },
  ],
})

export const SEVEN_WONDERS: GameTemplate = defineTemplate({
  id: 'seven_wonders',
  title: '7 Wonders',
  engine: 'category_tally',
  blurb: 'Science, guilds, military, wonders and gold, summed once at the end.',
  accent: '♦',
  elements: [
    { id: 'categories', options: [categoriesOption('military,science,guilds,wonders,gold,city'), agesOption()] },
    { id: 'win', options: [] },
  ],
})

export const FREEFORM: GameTemplate = defineTemplate({
  id: 'freeform',
  title: 'Freeform',
  engine: 'freeform',
  blurb: 'A blank grid. Name the rounds, tap in the numbers.',
  elements: [
    { id: 'rounds', options: [roundLabelsOption(), deltaEntryOption(false)] },
    { id: 'win', options: [] },
  ],
})

/**
 * The configurable game. Its composition is not fixed: the toggles in its config
 * select the elements, so `genericTemplate` builds the runtime template and
 * `elementsFor` recovers the same composition from canonical state on any peer.
 * The declaration here is the default composition, which is what the setup screen
 * starts from.
 */
export const GENERIC: GameTemplate = defineTemplate({
  id: GENERIC_ID,
  title: 'Custom game',
  engine: 'round_ledger',
  blurb: 'Build it from toggles: scoring mode, teams, dealer, elimination, house rules.',
  elements: genericUses(genericConfig({})),
})

export const TEMPLATES: readonly GameTemplate[] = [
  GENERIC,
  OHHELL,
  SPADES,
  GENERIC_ROUND_LEDGER,
  TEAM_ROUND_LEDGER,
  HEARTS,
  EUCHRE,
  YAHTZEE,
  MTG_COMMANDER,
  LIFE_COUNTER,
  BOSS_POOL,
  RACE_TO_TARGET,
  POKER,
  BANK,
  CHESS,
  CRIBBAGE,
  WINGSPAN,
  SEVEN_WONDERS,
  FREEFORM,
]

export function templateById(id: string): GameTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id)
}

/** The runtime template a generic config resolves to: engine, title and form. */
export function genericTemplate(config: Record<string, unknown>): GameTemplate {
  const elements = genericUses(config)
  return {
    id: GENERIC_ID,
    title: genericTitleOf(config),
    engine: genericEngine(config),
    blurb: GENERIC.blurb,
    elements,
    options: composeOptions(elements),
  }
}

/** The config object a new GAME_STARTED carries for this template. */
export function configDefaults(template: GameTemplate, playerCount: number): Record<string, unknown> {
  return composeDefaults(template.elements, template.options, playerCount)
}

/**
 * The composition a running game resolves to. A game whose template_id is not
 * in this build's catalog still has to be interpretable -- an older precached
 * shell joining a newer room, or a snapshot written by a newer build -- so the
 * engine's own element set is the fallback. Canonical state alone is enough.
 */
export function elementsFor(game: ActiveGame): readonly ElementUse[] {
  // A configurable game's composition lives in its config, so canonical state
  // alone is enough to interpret it -- including on an older precached shell.
  if (game.template_id === GENERIC_ID) return genericUses(game.config)
  const template = templateById(game.template_id)
  if (template) return template.elements
  return ENGINE_DEFAULTS[game.engine] ?? []
}
