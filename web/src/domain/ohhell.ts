// *Oh Hell!* derived selectors: card pyramids, the four scoring presets, the
// Hook rule, bid/trick checksums and running totals.
//
// None of this is canonical state and none of it exists in Go. The reducer only
// stores raw bids, tricks and round pointers; every number a player sees as a
// "score" for a wagering game is computed here.

import type { ActiveGame, RoundData } from './types'

export type RoundProgression = 'pyramid_up_down' | 'pyramid_down_up' | 'descending' | 'custom'

export type ScoringPreset = 'classic_10_plus_bid' | 'classic_10_plus_2x_bid' | 'squared_bid' | 'penalty_for_miss'

export interface OhHellConfig {
  round_progression: RoundProgression
  max_cards: number
  card_counts: number[]
  scoring_preset: ScoringPreset
  hook: boolean
  zero_bid_bonus: number
}

const PROGRESSIONS: readonly RoundProgression[] = ['pyramid_up_down', 'pyramid_down_up', 'descending', 'custom']
const PRESETS: readonly ScoringPreset[] = [
  'classic_10_plus_bid',
  'classic_10_plus_2x_bid',
  'squared_bid',
  'penalty_for_miss',
]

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

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

function intIn(value: unknown, min: number, max: number, fallback: number): number {
  // Config arrives from JSON and from setup forms, so numeric strings are legal -- but
  // Number(null), Number(''), Number(' ') and Number([]) are all 0, so an absent or
  // blank value must not be read as a deliberate zero.
  if (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  ) {
    return fallback
  }
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  const truncated = Math.trunc(n)
  return Math.min(max, Math.max(min, truncated))
}

/** Hook defaults on, so only an explicit false -- in any shape JSON or a form emits -- turns it off. */
function boolOff(value: unknown): boolean {
  return value === false || value === 'false' || value === '0' || value === 0
}

/** Reads a template config defensively: unknown or missing values fall back. */
export function parseOhHellConfig(config: Record<string, unknown> | undefined): OhHellConfig {
  const raw = config ?? {}
  const counts = Array.isArray(raw.card_counts) ? raw.card_counts : []
  const cardCounts = counts
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => Math.trunc(n))
  const progression = pick(raw.round_progression, PROGRESSIONS, 'pyramid_up_down')
  return {
    // A custom list with nothing left in it would deal zero cards forever, so fall back
    // to the default pyramid rather than a game nothing can score.
    round_progression: progression === 'custom' && cardCounts.length === 0 ? 'pyramid_up_down' : progression,
    max_cards: intIn(raw.max_cards, 1, 13, 10),
    card_counts: cardCounts,
    scoring_preset: pick(raw.scoring_preset, PRESETS, 'classic_10_plus_bid'),
    hook: !boolOff(raw.hook),
    zero_bid_bonus: intIn(raw.zero_bid_bonus, 0, 25, 0),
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
export function cardProgression(config: OhHellConfig): number[] {
  const max = config.max_cards
  switch (config.round_progression) {
    case 'custom':
      // A copy: callers must not be able to mutate the shared config by
      // pushing onto the returned array.
      return [...config.card_counts]
    case 'descending':
      return down(max, 1)
    case 'pyramid_down_up':
      return [...down(max, 1), ...up(2, max)]
    case 'pyramid_up_down':
    default:
      return [...up(1, max), ...down(max - 1, 1)]
  }
}

export function roundCount(config: OhHellConfig): number {
  return cachedProgression(config).length
}

/**
 * Cards dealt in a round. A manually recorded count on the round wins, which is
 * how the `custom` progression and mid-game corrections work.
 */
export function cardsForRound(game: ActiveGame, roundNumber: number, config: OhHellConfig): number | null {
  const round = findRound(game, roundNumber)
  if (round?.cards != null) return round.cards
  return cachedProgression(config)[roundNumber - 1] ?? null
}

/**
 * cardProgression is rebuilt on every cardsForRound/hookReport/roundCount
 * call, and one render touches several of them; the progression is a pure
 * function of the config, so memoising it by config identity computes it once
 * per parse. The WeakMap keeps the cache from outliving the config it keys on.
 */
const progressionCache = new WeakMap<OhHellConfig, number[]>()

function cachedProgression(config: OhHellConfig): number[] {
  let cached = progressionCache.get(config)
  if (!cached) {
    cached = cardProgression(config)
    progressionCache.set(config, cached)
  }
  return cached
}

export function findRound(game: ActiveGame, roundNumber: number): RoundData | undefined {
  return game.rounds.find((r) => r.round === roundNumber)
}

export function dealerId(game: ActiveGame): string | null {
  if (game.participants.length === 0) return null
  const index = ((game.dealer_index % game.participants.length) + game.participants.length) % game.participants.length
  return game.participants[index] ?? null
}

/**
 * Points for one player in one round, or null while the round is still being
 * filled in. A made 0 bid picks up the optional bonus.
 */
export function roundPoints(
  bid: number | null | undefined,
  tricks: number | null | undefined,
  config: OhHellConfig,
): number | null {
  if (bid == null || tricks == null) return null
  // config may come from an API payload or stale storage rather than
  // parseOhHellConfig, and the table is a plain object, so guard the lookup.
  const preset = Object.hasOwn(PRESET_TABLE, config.scoring_preset)
    ? PRESET_TABLE[config.scoring_preset]
    : PRESET_TABLE.classic_10_plus_bid
  if (bid === tricks) {
    // config may come from an API payload or stale storage rather than
    // parseOhHellConfig: a missing or non-numeric bonus must not push NaN into
    // the totals, where pickLeader's finite check would then silently drop the
    // player from the standings.
    const bonus = Number.isFinite(config.zero_bid_bonus) ? config.zero_bid_bonus : 0
    return preset.make(bid) + (bid === 0 ? bonus : 0)
  }
  return preset.miss(bid, tricks)
}

export interface Checksum {
  entered: number
  expected: number
  complete: boolean
  sum: number
  cards: number | null
  matches: boolean
}

/** What has been entered so far, against what the round needs. */
function checksum(values: number[], cards: number | null, expected: number): Checksum {
  const sum = values.reduce((a, b) => a + b, 0)
  return {
    entered: values.length,
    expected,
    complete: expected > 0 && values.length === expected,
    sum,
    cards,
    matches: cards != null && sum === cards,
  }
}

function fieldChecksum(
  game: ActiveGame,
  roundNumber: number,
  cards: number | null,
  field: 'bids' | 'tricks',
): Checksum {
  const round = findRound(game, roundNumber)
  const values = game.participants
    .map((p) => round?.[field]?.[p])
    .filter((v): v is number => v != null)
  return checksum(values, cards, game.participants.length)
}

/** Live "Bids: 5 / 7" badge. */
export function bidChecksum(game: ActiveGame, roundNumber: number, cards: number | null): Checksum {
  return fieldChecksum(game, roundNumber, cards, 'bids')
}

/** The taken-tricks counterpart of the bids badge. */
export function trickChecksum(game: ActiveGame, roundNumber: number, cards: number | null): Checksum {
  return fieldChecksum(game, roundNumber, cards, 'tricks')
}

export interface HookReport {
  enabled: boolean
  dealer_id: string | null
  cards: number | null
  /** Sum of every bid except the dealer's. */
  other_bids: number
  /** The bid number that would tie the table exactly, or null when not applicable. */
  forbidden_bid: number | null
  /** The dealer is the only player left to bid. */
  awaiting_dealer: boolean
  all_bid: boolean
  /** The dealer has already bid the forbidden number. */
  violated: boolean
}

/** A bid the hand could actually hold, or null when the number is out of range. */
function bidInHand(bid: number, cards: number): number | null {
  return bid >= 0 && bid <= cards ? bid : null
}

/**
 * The Hook ("screw the dealer"): with hook enabled the dealer may not bid the
 * number that makes the table's bids sum exactly to the cards dealt, because
 * that guarantees the dealer is the one who breaks. `waived` models the house-rules
 * override the UI offers, so a forbidden bid stays enterable.
 */
export function hookReport(
  game: ActiveGame,
  roundNumber: number,
  config: OhHellConfig,
  options: { waived?: boolean } = {},
): HookReport {
  const cards = cardsForRound(game, roundNumber, config)
  const dealer = dealerId(game)
  const round = findRound(game, roundNumber)
  const bids = round?.bids ?? {}

  const others = game.participants.filter((p) => p !== dealer)
  const otherBids = others.reduce((sum, p) => sum + (bids[p] ?? 0), 0)
  const dealerBid = dealer != null ? (bids[dealer] ?? null) : null
  const allBid = game.participants.length > 0 && game.participants.every((p) => bids[p] != null)
  const awaitingDealer = dealer != null && dealerBid == null && others.every((p) => bids[p] != null)

  const enabled = config.hook && options.waived !== true
  // The forbidden bid only exists once the cards are known, and only means anything
  // when it is a bid the hand could actually hold.
  const forbidden = cards == null ? null : bidInHand(cards - otherBids, cards)
  const relevant = awaitingDealer || allBid
  const violated =
    enabled && dealerBid != null && allBid && cards != null && otherBids + dealerBid === cards

  return {
    enabled,
    dealer_id: dealer,
    cards,
    other_bids: otherBids,
    forbidden_bid: enabled && relevant ? forbidden : null,
    awaiting_dealer: awaitingDealer,
    all_bid: allBid,
    violated,
  }
}

export interface RoundEntry {
  player_id: string
  bid: number | null
  tricks: number | null
  points: number | null
  made: boolean
}

export interface OhHellRoundView {
  round: number
  cards: number | null
  dealer_id: string | null
  phase: ActiveGame['round_phase']
  entries: RoundEntry[]
  bids: Checksum
  tricks: Checksum
  hook: HookReport
}

/** Everything the bid/trick screen and the TV table need for one round. */
export function ohHellRoundView(
  game: ActiveGame,
  roundNumber: number,
  config: OhHellConfig,
  options: { waived?: boolean } = {},
): OhHellRoundView {
  const cards = cardsForRound(game, roundNumber, config)
  const round = findRound(game, roundNumber)
  const entries: RoundEntry[] = game.participants.map((playerID) => {
    // The double optional chains guard a stale serialized payload: this module
    // is deliberately defensive about state that did not come through the
    // reducers, where a round can be missing its field maps entirely.
    const bid = round?.bids?.[playerID] ?? null
    const tricks = round?.tricks?.[playerID] ?? null
    const points = roundPoints(bid, tricks, config)
    return {
      player_id: playerID,
      bid,
      tricks,
      points,
      made: bid != null && tricks != null && bid === tricks,
    }
  })
  return {
    round: roundNumber,
    cards,
    dealer_id: dealerId(game),
    phase: game.round_phase,
    entries,
    bids: bidChecksum(game, roundNumber, cards),
    tricks: trickChecksum(game, roundNumber, cards),
    hook: hookReport(game, roundNumber, config, options),
  }
}

export interface OhHellStanding {
  player_id: string
  total: number
  made: number
  missed: number
  scored_rounds: number
}

/** Running game totals, in seating order. */
export function ohHellStandings(game: ActiveGame, config: OhHellConfig): OhHellStanding[] {
  return game.participants.map((playerID) => {
    const standing: OhHellStanding = { player_id: playerID, total: 0, made: 0, missed: 0, scored_rounds: 0 }
    for (const round of game.rounds) {
      // Same stale-payload guard as ohHellRoundView: a round from an untrusted
      // snapshot can be missing its field maps.
      const bid = round.bids?.[playerID] ?? null
      const tricks = round.tricks?.[playerID] ?? null
      const points = roundPoints(bid, tricks, config)
      if (points == null) continue
      standing.total += points
      standing.scored_rounds += 1
      if (bid === tricks) standing.made += 1
      else standing.missed += 1
    }
    return standing
  })
}

export interface Leader {
  player_ids: string[]
  tied: boolean
  value: number
}

/**
 * Highest (or lowest, for a losing-penalty game) total wins. Ties are reported
 * rather than broken silently -- a podium that picks a winner out of a tie lies
 * about the evening.
 */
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
