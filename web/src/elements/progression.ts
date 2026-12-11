// The progression element: how many cards each round deals.
//
// Shared by every wagering game -- Oh Hell's pyramids today, Wizard or Spades
// with a different shape later. The card counts are derived from config; the
// reducer only stores a manually recorded count on a round.

import type { ActiveGame } from '../domain/types'
import { intIn, pick } from './config'
import type { Element } from './index'
import { numberOption, selectOption, type TemplateOption } from './options'
import { findRound } from './rounds'

export type RoundProgression = 'pyramid_up_down' | 'pyramid_down_up' | 'descending' | 'custom' | 'fixed'

const PROGRESSIONS: readonly RoundProgression[] = ['pyramid_up_down', 'pyramid_down_up', 'descending', 'custom', 'fixed']

export interface ProgressionConfig {
  round_progression: RoundProgression
  max_cards: number
  card_counts: number[]
  /** How many rounds a fixed deal declares. Play may run past it. */
  fixed_rounds: number
}

/**
 * A custom deal is still one deck per hand, and a night is not a thousand
 * rounds. Config arrives from a synced payload or an older build's storage, so
 * both the list length and each entry are bounded before they reach a spread.
 */
const MAX_CUSTOM_ROUNDS = 99
const MAX_CUSTOM_CARDS = 52

/** Reads the progression slice defensively: unknown or missing values fall back. */
export function parseProgression(config: Record<string, unknown> | undefined): ProgressionConfig {
  const raw = config ?? {}
  const counts = Array.isArray(raw.card_counts) ? raw.card_counts : []
  const cardCounts = counts
    .slice(0, MAX_CUSTOM_ROUNDS)
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n))
    // Truncate before the positivity check: 0.5 is finite and positive, but
    // truncates to a round that deals nothing and can never be completed.
    .map((n) => Math.trunc(n))
    .filter((n) => n > 0)
    .map((n) => Math.min(MAX_CUSTOM_CARDS, n))
  const progression = pick(raw.round_progression, PROGRESSIONS, 'pyramid_up_down')
  return {
    // A custom list with nothing left in it would deal zero cards forever, so fall back
    // to the default pyramid rather than a game nothing can score.
    round_progression: progression === 'custom' && cardCounts.length === 0 ? 'pyramid_up_down' : progression,
    max_cards: intIn(raw.max_cards, 1, 13, 10),
    card_counts: cardCounts,
    fixed_rounds: intIn(raw.fixed_rounds, 1, MAX_CUSTOM_ROUNDS, 13),
  }
}

function down(from: number, to: number): number[] {
  const out: number[] = []
  for (let n = from; n >= to; n--) out.push(n)
  return out
}

function up(from: number, to: number): number[] {
  const out: number[] = []
  for (let n = from; n <= to; n++) out.push(n)
  return out
}

/** Cards dealt in each round, in order. */
export function cardProgression(config: ProgressionConfig): number[] {
  const max = config.max_cards
  switch (config.round_progression) {
    case 'custom':
      // A copy: callers must not be able to mutate the shared config by
      // pushing onto the returned array.
      return [...config.card_counts]
    case 'fixed':
      return Array.from({ length: config.fixed_rounds }, () => max)
    case 'descending':
      return down(max, 1)
    case 'pyramid_down_up':
      return [...down(max, 1), ...up(2, max)]
    case 'pyramid_up_down':
    default:
      return [...up(1, max), ...down(max - 1, 1)]
  }
}

export function roundCount(config: ProgressionConfig): number {
  return cachedProgression(config).length
}

/**
 * Cards dealt in a round. A manually recorded count on the round wins, which is
 * how the `custom` progression and mid-game corrections work.
 */
export function cardsForRound(game: ActiveGame, roundNumber: number, config: ProgressionConfig): number | null {
  const round = findRound(game, roundNumber)
  if (round?.cards != null) return round.cards
  // A fixed deal does not stop at the declared length: Spades runs to a target
  // score, so round 14 still deals a full hand.
  if (config.round_progression === 'fixed') return config.max_cards
  return cachedProgression(config)[roundNumber - 1] ?? null
}

/**
 * cardProgression is rebuilt on every cardsForRound/hookReport/roundCount
 * call, and one render touches several of them; the progression is a pure
 * function of the config, so memoising it by config identity computes it once
 * per parse. The WeakMap keeps the cache from outliving the config it keys on.
 */
const progressionCache = new WeakMap<ProgressionConfig, number[]>()

function cachedProgression(config: ProgressionConfig): number[] {
  let cached = progressionCache.get(config)
  if (!cached) {
    cached = cardProgression(config)
    progressionCache.set(config, cached)
  }
  return cached
}

export const ROUND_PROGRESSIONS = [
  { value: 'pyramid_up_down', label: 'Pyramid up then down (1 → max → 1)' },
  { value: 'pyramid_down_up', label: 'Pyramid down then up (max → 1 → max)' },
  { value: 'descending', label: 'Descending only (max → 1)' },
  { value: 'custom', label: 'Custom card counts per round' },
  { value: 'fixed', label: 'Same hand every round' },
] as const

export function roundProgressionOption(): TemplateOption {
  return selectOption('round_progression', 'Round progression', 'pyramid_up_down', ROUND_PROGRESSIONS)
}

/** How many rounds a fixed deal declares; the table can play past it. */
export function fixedRoundsOption(def = 13): TemplateOption {
  return numberOption('fixed_rounds', 'Rounds', def, 1, 99)
}

export function maxCardsOption(): TemplateOption {
  return numberOption(
    'max_cards',
    'Largest hand',
    // Fallback only: defaultsFor always overwrites this with the player-count default.
    10,
    1,
    // 13 is only dealable up to four hands (13 × 4 = 52); defaultMaxCards keeps the
    // default inside the deck, but the form's ceiling is static and cannot see the count.
    13,
    'Default keeps every player holding a full deck’s worth of cards.',
  )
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

export const progression: Element = {
  id: 'progression',
  options: [roundProgressionOption(), maxCardsOption()],
  defaultsFor(playerCount) {
    return { max_cards: defaultMaxCards(playerCount) }
  },
  preview(config) {
    const parsed = parseProgression(config)
    // The cached array: the preview runs on every keystroke in the setup form.
    const cards = cachedProgression(parsed)
    const rounds = cards.length
    return `${rounds} round${rounds === 1 ? '' : 's'} · ${cards[0] ?? 0} to ${Math.max(...cards, 0)} cards`
  },
}
