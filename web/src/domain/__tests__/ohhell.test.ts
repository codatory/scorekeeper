import { describe, expect, it } from 'vitest'

import {
  cardProgression,
  cardsForRound,
  hookReport,
  ohHellRoundView,
  ohHellStandings,
  parseOhHellConfig,
  pickLeader,
  roundCount,
  roundPoints,
  type OhHellConfig,
  type ScoringPreset,
} from '../ohhell'
import {
  colorForIndex,
  defaultMaxCards,
  OHHELL,
  PLAYER_COLORS,
  TEMPLATES,
  configDefaults,
  type GameTemplate,
} from '../../templates'
import { foldFixture } from './helpers'
import { Phases, newRoundData, type ActiveGame } from '../types'

function cfg(overrides: Partial<OhHellConfig> = {}): OhHellConfig {
  return {
    round_progression: 'pyramid_up_down',
    max_cards: 5,
    card_counts: [],
    scoring_preset: 'classic_10_plus_bid',
    hook: true,
    zero_bid_bonus: 0,
    ...overrides,
  }
}

function game(partial: Partial<ActiveGame> = {}): ActiveGame {
  return {
    game_id: 'g_test',
    template_id: 'oh_hell',
    engine: 'bid_and_trick',
    title: 'Oh Hell!',
    config: {},
    participants: [],
    dealer_index: 0,
    current_round: 1,
    round_phase: Phases.Bidding,
    rounds: [],
    counters: {},
    categories: {},
    started_at: '',
    ...partial,
  }
}

describe('card pyramids', () => {
  it('runs 1 -> max -> 1', () => {
    expect(cardProgression(cfg({ max_cards: 5 }))).toEqual([1, 2, 3, 4, 5, 4, 3, 2, 1])
    expect(roundCount(cfg({ max_cards: 5 }))).toBe(9)
  })

  it('runs max -> 1 -> max', () => {
    expect(cardProgression(cfg({ round_progression: 'pyramid_down_up', max_cards: 5 }))).toEqual([
      5, 4, 3, 2, 1, 2, 3, 4, 5,
    ])
  })

  it('runs max -> 1', () => {
    expect(cardProgression(cfg({ round_progression: 'descending', max_cards: 4 }))).toEqual([4, 3, 2, 1])
  })

  it('takes a custom list verbatim and ignores max_cards', () => {
    expect(cardProgression(cfg({ round_progression: 'custom', card_counts: [1, 2, 3], max_cards: 9 }))).toEqual([1, 2, 3])
  })

  it('sizes the largest hand from the player count', () => {
    // A full deck dealt out as evenly as the table allows: 2-4 players get the
    // form's 13 ceiling, larger tables step down, and a table too large to deal
    // a hand still satisfies the option's minimum instead of returning 0.
    expect(defaultMaxCards(2)).toBe(13)
    expect(defaultMaxCards(4)).toBe(13)
    expect(defaultMaxCards(5)).toBe(10)
    expect(defaultMaxCards(6)).toBe(8)
    expect(defaultMaxCards(8)).toBe(6)
    expect(defaultMaxCards(53)).toBe(1)
    expect(defaultMaxCards(0)).toBe(10)
  })

  it('feeds the player count into the template defaults', () => {
    expect(configDefaults(OHHELL, 6).max_cards).toBe(8)
  })

  it('lets a recorded card count override the progression', () => {
    const g = game({ rounds: [{ ...newRoundData(1), cards: 3 }] })
    expect(cardsForRound(g, 1, cfg({ max_cards: 5 }))).toBe(3)
    expect(cardsForRound(g, 2, cfg({ max_cards: 5 }))).toBe(2)
    expect(cardsForRound(g, 99, cfg({ max_cards: 5 }))).toBeNull()
  })
})

describe('scoring presets', () => {
  it('classic_10_plus_bid', () => {
    const c = cfg({ scoring_preset: 'classic_10_plus_bid' })
    expect(roundPoints(2, 2, c)).toBe(12)
    expect(roundPoints(2, 1, c)).toBe(0)
    expect(roundPoints(0, 0, c)).toBe(10)
  })

  it('classic_10_plus_2x_bid', () => {
    const c = cfg({ scoring_preset: 'classic_10_plus_2x_bid' })
    expect(roundPoints(2, 2, c)).toBe(14)
    expect(roundPoints(2, 3, c)).toBe(0)
  })

  it('squared_bid', () => {
    const c = cfg({ scoring_preset: 'squared_bid' })
    expect(roundPoints(3, 3, c)).toBe(19)
    expect(roundPoints(3, 2, c)).toBe(0)
  })

  it('penalty_for_miss', () => {
    const c = cfg({ scoring_preset: 'penalty_for_miss' })
    expect(roundPoints(2, 2, c)).toBe(12)
    expect(roundPoints(3, 1, c)).toBe(-2)
    expect(roundPoints(0, 2, c)).toBe(-2)
  })

  it('adds the zero-bid bonus only to a made 0 bid', () => {
    const bonus = cfg({ zero_bid_bonus: 5 })
    expect(roundPoints(0, 0, bonus)).toBe(15)
    expect(roundPoints(0, 1, bonus)).toBe(0)
    expect(roundPoints(1, 1, bonus)).toBe(11)
  })

  it('stays silent while a round is half entered', () => {
    const c = cfg()
    expect(roundPoints(2, null, c)).toBeNull()
    expect(roundPoints(null, 2, c)).toBeNull()
    expect(roundPoints(undefined, undefined, c)).toBeNull()
  })

  it('scores with the classic preset when the config names an unknown one', () => {
    // roundPoints is exported, so config can arrive from an API payload or stale storage.
    expect(roundPoints(2, 2, cfg({ scoring_preset: 'no_such_preset' as ScoringPreset }))).toBe(12)
    expect(roundPoints(2, 2, cfg({ scoring_preset: 'constructor' as ScoringPreset }))).toBe(12)
  })
})

describe('the Hook rule', () => {
  // The spec's worked example: 7 cards dealt, the table has bid 5, so the dealer
  // -- still to bid -- may not bid 2.
  function table(dealerBid: number | null) {
    const round = { ...newRoundData(1), cards: 7, bids: { p_ana: 2, p_bram: 3 } as Record<string, number> }
    if (dealerBid != null) round.bids.p_cy = dealerBid
    return game({
      participants: ['p_ana', 'p_bram', 'p_cy'],
      dealer_index: 2,
      rounds: [round],
    })
  }

  it('forbids the dealer the bid that ties the table exactly', () => {
    const report = hookReport(table(null), 1, cfg())
    expect(report.dealer_id).toBe('p_cy')
    expect(report.other_bids).toBe(5)
    expect(report.forbidden_bid).toBe(2)
    expect(report.awaiting_dealer).toBe(true)
    expect(report.violated).toBe(false)
  })

  it('flags a dealer who bid it anyway', () => {
    const report = hookReport(table(2), 1, cfg())
    expect(report.all_bid).toBe(true)
    expect(report.violated).toBe(true)
    expect(report.forbidden_bid).toBe(2)
  })

  it('says nothing when the totals cannot collide', () => {
    const report = hookReport(table(1), 1, cfg())
    expect(report.violated).toBe(false)
    expect(report.forbidden_bid).toBe(2)
  })

  it('stands down when the house waives it', () => {
    expect(hookReport(table(null), 1, cfg(), { waived: true }).forbidden_bid).toBeNull()
    expect(hookReport(table(2), 1, cfg(), { waived: true }).violated).toBe(false)
    expect(hookReport(table(null), 1, cfg({ hook: false })).forbidden_bid).toBeNull()
  })

  it('rotates the dealer around the seating order', () => {
    const g = game({ participants: ['p_ana', 'p_bram', 'p_cy'], dealer_index: 4 })
    expect(hookReport(g, 1, cfg()).dealer_id).toBe('p_bram')
  })
})

describe('the *Oh Hell* fixture, derived', () => {
  // The fixture archives final_scores {9, 32, 8}. Recomputing them from raw bids
  // and tricks proves the derived layer agrees with the hand-authored fixture.
  const active = foldFixture('oh_hell_three_rounds', 1).active_game!
  const config = parseOhHellConfig(active.config)
  const standings = ohHellStandings(active, config)

  it('reproduces the archived final scores', () => {
    const totals = Object.fromEntries(standings.map((s) => [s.player_id, s.total]))
    const archived = foldFixture('oh_hell_three_rounds').completed_games[0]
    expect(totals).toEqual({ p_ana: 9, p_bram: 32, p_cy: 8 })
    expect(archived.final_scores).toEqual(totals)
  })

  it('names the leader and counts made bids', () => {
    const leader = pickLeader(standings.map((s) => ({ player_id: s.player_id, value: s.total })))
    expect(leader).toEqual({ player_ids: ['p_bram'], tied: false, value: 32 })
    expect(standings.find((s) => s.player_id === 'p_ana')).toMatchObject({ made: 1, missed: 2 })
  })

  it('reports the round view the bid/trick screen renders', () => {
    const view = ohHellRoundView(active, 2, config)
    expect(view.cards).toBe(2)
    expect(view.bids).toMatchObject({ entered: 3, sum: 2, matches: true })
    expect(view.tricks).toMatchObject({ entered: 3, sum: 2, matches: true })
    expect(view.entries.find((e) => e.player_id === 'p_bram')).toMatchObject({ bid: 1, tricks: 1, points: 11, made: true })
    expect(view.entries.find((e) => e.player_id === 'p_ana')).toMatchObject({ made: false, points: -1 })
  })

  it('badges the dealer of the round that is actually live', () => {
    // dealer_index is a pointer into the seating order for the current round, and
    // the fixture's last round-state event rotated it twice from Ana.
    expect(ohHellRoundView(active, active.current_round, config).dealer_id).toBe('p_cy')
    expect(active.current_round).toBe(3)
  })

  it('treats a tie as a tie', () => {
    expect(pickLeader([{ player_id: 'a', value: 5 }, { player_id: 'b', value: 5 }])).toEqual({
      player_ids: ['a', 'b'],
      tied: true,
      value: 5,
    })
    expect(pickLeader([])).toBeNull()
  })

  it('ignores a non-finite total instead of crowning nobody', () => {
    expect(pickLeader([{ player_id: 'a', value: NaN }, { player_id: 'b', value: 5 }])).toEqual({
      player_ids: ['b'],
      tied: false,
      value: 5,
    })
    expect(pickLeader([{ player_id: 'a', value: NaN }])).toBeNull()
  })
})

describe('parseOhHellConfig', () => {
  it('falls back defensively on junk config', () => {
    expect(parseOhHellConfig(undefined)).toEqual(cfg({ max_cards: 10 }))
    expect(parseOhHellConfig({ round_progression: 'nonsense', scoring_preset: 42, max_cards: 'x' })).toEqual(
      cfg({ max_cards: 10 }),
    )
  })

  it('accepts numeric strings from setup forms', () => {
    expect(parseOhHellConfig({ zero_bid_bonus: '10', max_cards: '7' })).toMatchObject({
      zero_bid_bonus: 10,
      max_cards: 7,
    })
  })

  it('drops non-positive custom card counts', () => {
    expect(parseOhHellConfig({ card_counts: [1, 0, -3, 2.7, 'x'] }).card_counts).toEqual([1, 2])
  })

  it('falls back instead of reading an absent number as a deliberate zero', () => {
    expect(parseOhHellConfig({ max_cards: null }).max_cards).toBe(10)
    expect(parseOhHellConfig({ max_cards: '' }).max_cards).toBe(10)
    expect(parseOhHellConfig({ max_cards: [] }).max_cards).toBe(10)
  })

  it('only turns the hook off on an explicit false', () => {
    expect(parseOhHellConfig({ hook: false }).hook).toBe(false)
    expect(parseOhHellConfig({ hook: 'false' }).hook).toBe(false)
    expect(parseOhHellConfig({ hook: 0 }).hook).toBe(false)
    expect(parseOhHellConfig({}).hook).toBe(true)
  })

  it('refuses a custom progression with no cards left in it', () => {
    const parsed = parseOhHellConfig({ round_progression: 'custom', card_counts: [] })
    expect(parsed.round_progression).toBe('pyramid_up_down')
    expect(roundCount(parsed)).toBeGreaterThan(0)
  })
})

describe('template defaults', () => {
  it('keeps a player-count default only for a declared option', () => {
    const template: GameTemplate = { ...OHHELL, defaultsFor: () => ({ max_cards: 7, typo_key: 3 }) }
    const config = configDefaults(template, 4)
    expect(config.max_cards).toBe(7)
    expect(Object.hasOwn(config, 'typo_key')).toBe(false)
  })

  it('shares one round_count label across the templates that ask for one', () => {
    const labels = TEMPLATES.flatMap((t) => t.options.filter((o) => o.key === 'round_count').map((o) => o.label))
    expect(labels).toHaveLength(3)
    expect(new Set(labels).size).toBe(1)
  })

  it('hands out a colour for any index', () => {
    expect(colorForIndex(0)).toBe('burgundy')
    expect(colorForIndex(-1)).toBe(PLAYER_COLORS[PLAYER_COLORS.length - 1])
    expect(colorForIndex(2.5)).toBe(colorForIndex(2))
    expect(colorForIndex(NaN)).toBe('burgundy')
  })

  it('sizes the largest hand for a nonsense player count', () => {
    expect(defaultMaxCards(NaN)).toBe(10)
  })
})
