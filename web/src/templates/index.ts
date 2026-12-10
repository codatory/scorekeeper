// Declarative game templates. Four composable scoring engines plus a freeform
// builder cover every game in the spec's catalogue, so the UI never needs a
// per-game screen: a template is data, and the setup form is rendered from
// `options`.
//
// Nothing here is duplicated in Go. The reducer stores `config` opaquely; every
// rule interpreted below is derived view state.

import type { EngineKind } from '../domain/types'

export type TemplateOption =
  | { kind: 'toggle'; key: string; label: string; default: boolean; hint?: string }
  | {
      kind: 'select'
      key: string
      label: string
      default: string
      choices: readonly { value: string; label: string }[]
      hint?: string
    }
  | {
      kind: 'number'
      key: string
      label: string
      default: number
      min?: number
      max?: number
      step?: number
      hint?: string
    }
  | { kind: 'text'; key: string; label: string; default: string; hint?: string }

export interface GameTemplate {
  id: string
  title: string
  engine: EngineKind
  blurb: string
  /** Decorative suit accent for card-game headers. */
  accent?: string
  options: TemplateOption[]
  /** Player-count-aware defaults, e.g. Oh Hell's hand size. */
  defaultsFor?(playerCount: number): Record<string, unknown>
}

/** The config object a new GAME_STARTED carries for this template. */
export function configDefaults(template: GameTemplate, playerCount: number): Record<string, unknown> {
  const base: Record<string, unknown> = {}
  for (const option of template.options) base[option.key] = option.default
  // A player-count default only counts when the template actually declares the
  // option; otherwise a typo would inject a key no engine was written to read.
  // The declared kind and bounds are enforced here too: defaultsFor returns
  // Record<string, unknown>, and nothing else checks it, so a malformed
  // override ({ max_cards: '8' } or { max_cards: 99 }) must not corrupt setup.
  const perCount = template.defaultsFor?.(playerCount) ?? {}
  const optionsByKey = new Map(template.options.map((o) => [o.key, o]))
  for (const [key, value] of Object.entries(perCount)) {
    const option = optionsByKey.get(key)
    if (!option || !Object.hasOwn(base, key)) continue
    if (option.kind === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      const min = option.min ?? Number.MIN_SAFE_INTEGER
      const max = option.max ?? Number.MAX_SAFE_INTEGER
      base[key] = Math.min(max, Math.max(min, Math.trunc(value)))
    } else if (option.kind === 'select') {
      if (option.choices.some((choice) => choice.value === value)) base[key] = value
    } else if (typeof value === 'string') {
      base[key] = value
    }
  }
  return base
}

export const ROUND_PROGRESSIONS = [
  { value: 'pyramid_up_down', label: 'Pyramid up then down (1 → max → 1)' },
  { value: 'pyramid_down_up', label: 'Pyramid down then up (max → 1 → max)' },
  { value: 'descending', label: 'Descending only (max → 1)' },
  { value: 'custom', label: 'Custom card counts per round' },
] as const

export const OHHELL_PRESETS = [
  { value: 'classic_10_plus_bid', label: 'Classic: 10 + bid, else 0' },
  { value: 'classic_10_plus_2x_bid', label: 'Double: 10 + 2 × bid, else 0' },
  { value: 'squared_bid', label: 'Squared: 10 + bid², else 0' },
  { value: 'penalty_for_miss', label: 'Penalty: 10 + bid, else −|bid − tricks|' },
] as const

/**
 * Oh Hell is the first-class wagering template: two-phase rounds, a rotating
 * dealer chip, the Hook rule and four scoring presets.
 */
export const OHHELL: GameTemplate = {
  id: 'oh_hell',
  title: 'Oh Hell!',
  engine: 'bid_and_trick',
  blurb: 'Bid exactly the tricks you will take. Exact bids score; the dealer eats the screw.',
  accent: '♠',
  options: [
    {
      kind: 'select',
      key: 'round_progression',
      label: 'Round progression',
      default: 'pyramid_up_down',
      choices: ROUND_PROGRESSIONS,
    },
    {
      kind: 'number',
      key: 'max_cards',
      label: 'Largest hand',
      // Fallback only: defaultsFor always overwrites this with the player-count default.
      default: 10,
      min: 1,
      // 13 is only dealable up to four hands (13 × 4 = 52); defaultMaxCards keeps the
      // default inside the deck, but the form's ceiling is static and cannot see the count.
      max: 13,
      hint: 'Default keeps every player holding a full deck’s worth of cards.',
    },
    {
      kind: 'select',
      key: 'scoring_preset',
      label: 'Scoring formula',
      default: 'classic_10_plus_bid',
      choices: OHHELL_PRESETS,
    },
    {
      kind: 'toggle',
      key: 'hook',
      label: 'The Hook (screw the dealer)',
      default: true,
      hint: 'Forbids the dealer from bidding the number that would tie the table exactly.',
    },
    {
      kind: 'select',
      key: 'zero_bid_bonus',
      label: 'Zero-bid bonus',
      default: '0',
      choices: [
        { value: '0', label: 'None' },
        { value: '5', label: '+5 for a made 0 bid' },
        { value: '10', label: '+10 for a made 0 bid' },
      ],
    },
  ],
  defaultsFor(playerCount) {
    return { max_cards: defaultMaxCards(playerCount) }
  },
}

/**
 * Three templates ask for a round count; keeping the key and label in one place
 * stops them drifting apart. Bounds stay per-game, and 0 means play it by ear.
 */
function roundCountOption(defaultRounds: number, min: number, max: number, hint?: string): TemplateOption {
  const option: Extract<TemplateOption, { kind: 'number' }> = {
    kind: 'number',
    key: 'round_count',
    label: 'Rounds',
    default: defaultRounds,
    min,
    max,
  }
  if (hint !== undefined) option.hint = hint
  return option
}

export const GENERIC_ROUND_LEDGER: GameTemplate = {
  id: 'generic_round_ledger',
  title: 'Round Ledger',
  engine: 'round_ledger',
  blurb: 'Players × rounds grid with running totals. Rummy, Scrabble, Golf, anything.',
  options: [
    {
      kind: 'select',
      key: 'win_condition',
      label: 'Win condition',
      default: 'highest',
      choices: [
        { value: 'highest', label: 'Highest total' },
        { value: 'lowest', label: 'Lowest total' },
        { value: 'target_score', label: 'Closest to target' },
      ],
    },
    { kind: 'number', key: 'target_score', label: 'Target score', default: 500, min: 1, max: 100000 },
    roundCountOption(0, 0, 99, '0 means play it by ear.'),
    { kind: 'toggle', key: 'delta_entry', label: 'Enter round deltas', default: true },
  ],
}

export const HEARTS: GameTemplate = {
  id: 'hearts',
  title: 'Hearts',
  engine: 'round_ledger',
  blurb: 'Lowest total wins. Shoot the moon by entering a negative round total.',
  accent: '♥',
  options: [
    { kind: 'number', key: 'queen_of_spades', label: 'Queen of spades penalty', default: 13, min: 0, max: 26 },
    { kind: 'toggle', key: 'shoot_the_moon', label: 'Allow shooting the moon', default: true },
    { kind: 'number', key: 'game_over_at', label: 'Game over at', default: 100, min: 25, max: 1000 },
  ],
}

export const YAHTZEE: GameTemplate = {
  id: 'yahtzee',
  title: 'Yahtzee',
  engine: 'round_ledger',
  blurb: 'Thirteen upper and lower sections, one total per player.',
  options: [
    roundCountOption(13, 1, 13),
    { kind: 'toggle', key: 'bonus_above_63', label: 'Upper-section bonus above 63', default: true },
  ],
}

export const MTG_COMMANDER: GameTemplate = {
  id: 'mtg_commander',
  title: 'Commander',
  engine: 'live_counter',
  blurb: 'Oversized life taps plus commander and poison counters.',
  options: [
    { kind: 'number', key: 'starting_life', label: 'Starting life', default: 40, min: 1, max: 100 },
    { kind: 'toggle', key: 'commander_damage', label: 'Track commander damage', default: true },
    { kind: 'toggle', key: 'poison', label: 'Track poison counters', default: true },
    {
      kind: 'select',
      key: 'all_eliminated',
      label: 'If everyone is eliminated',
      default: 'most_life',
      choices: [
        { value: 'most_life', label: 'Most life wins' },
        { value: 'no_winners', label: 'No winners' },
      ],
    },
  ],
}

export const WINGSPAN: GameTemplate = {
  id: 'wingspan',
  title: 'Wingspan',
  engine: 'category_tally',
  blurb: 'End-of-game sheet: food, eggs, birds and round bonuses.',
  options: [
    { kind: 'text', key: 'categories', label: 'Categories', default: 'food,eggs,birds,end_round' },
    roundCountOption(4, 1, 10),
  ],
}

export const SEVEN_WONDERS: GameTemplate = {
  id: 'seven_wonders',
  title: '7 Wonders',
  engine: 'category_tally',
  blurb: 'Science, guilds, military, wonders and gold, summed once at the end.',
  accent: '♦',
  options: [
    { kind: 'text', key: 'categories', label: 'Categories', default: 'military,science,guilds,wonders,gold,city' },
    { kind: 'number', key: 'ages', label: 'Ages', default: 3, min: 1, max: 4 },
  ],
}

export const FREEFORM: GameTemplate = {
  id: 'freeform',
  title: 'Freeform',
  engine: 'freeform',
  blurb: 'A blank grid. Name the rounds, tap in the numbers.',
  options: [
    { kind: 'text', key: 'round_labels', label: 'Round labels', default: '', hint: 'Comma separated; leave blank for numbered rounds.' },
    { kind: 'toggle', key: 'delta_entry', label: 'Enter round deltas', default: false },
  ],
}

export const TEMPLATES: readonly GameTemplate[] = [
  OHHELL,
  GENERIC_ROUND_LEDGER,
  HEARTS,
  YAHTZEE,
  MTG_COMMANDER,
  WINGSPAN,
  SEVEN_WONDERS,
  FREEFORM,
]

export function templateById(id: string): GameTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id)
}

/**
 * Largest hand for a wagering game: a full deck dealt out as evenly as the
 * table allows -- 52 / playerCount inside the form's static 13 ceiling -- with
 * a floor of 1 so a table too large to deal a hand still satisfies the
 * option's minimum instead of returning 0.
 */
export function defaultMaxCards(playerCount: number): number {
  if (!Number.isFinite(playerCount) || playerCount < 2) return 10
  return Math.max(1, Math.min(13, Math.floor(52 / playerCount)))
}

/**
 * Curated tabletop player tokens. Rich, print-friendly colours that hold
 * contrast on both Scorepad Light and Card Table Felt -- never neon.
 */
export const PLAYER_COLORS = [
  'burgundy',
  'navy',
  'forest',
  'ochre',
  'terracotta',
  'slate',
  'plum',
  'teal',
] as const

export function colorForIndex(index: number): string {
  // JS % keeps the sign of the dividend, so a negative or fractional index would
  // read out of range and hand back undefined.
  const len = PLAYER_COLORS.length
  const normalized = Number.isFinite(index) ? ((Math.trunc(index) % len) + len) % len : 0
  return PLAYER_COLORS[normalized]
}
