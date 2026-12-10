import { describe, expect, it } from 'vitest'

import {
  categoryTallyView,
  eveningStandings,
  liveCounterView,
  nightRecap,
  roundLedgerView,
} from '../derive'
import { Phases, newRoomState, newRoundData, type ActiveGame, type CompletedGame } from '../types'
import { foldFixture } from './helpers'

function game(partial: Partial<ActiveGame> = {}): ActiveGame {
  return {
    game_id: 'g_test',
    template_id: 'generic_round_ledger',
    engine: 'round_ledger',
    title: 'Test',
    config: {},
    participants: ['p_ana', 'p_bram'],
    dealer_index: 0,
    current_round: 1,
    round_phase: Phases.Scoring,
    rounds: [],
    counters: {},
    categories: {},
    started_at: '',
    ...partial,
  }
}

function completedGame(game_id: string, finished_at: string): CompletedGame {
  return {
    game_id,
    template_id: 'generic_round_ledger',
    title: game_id,
    winners: [],
    final_scores: { p_ana: 10 },
    finished_at,
  }
}

describe('roundLedgerView', () => {
  it('sums rounds and crowns the highest total', () => {
    const view = roundLedgerView(foldFixture('delta_commutativity').active_game!)
    expect(view.rounds).toEqual([1, 2])
    expect(view.rows).toEqual([
      {
        player_id: 'p_ana',
        cells: [
          { round: 1, value: 10 },
          { round: 2, value: 2.5 },
        ],
        total: 12.5,
      },
      {
        player_id: 'p_bram',
        cells: [
          { round: 1, value: 4 },
          { round: 2, value: 6 },
        ],
        total: 10,
      },
    ])
    expect(view.leader).toEqual({ player_ids: ['p_ana'], tied: false, value: 12.5 })
  })

  it('crowns the lowest total for a penalty game', () => {
    const view = roundLedgerView(foldFixture('late_flush_loses_to_newer_tap').active_game!)
    expect(view.win_condition).toBe('lowest')
    expect(view.leader).toEqual({ player_ids: ['p_bram'], tied: false, value: 7 })
  })

  it('shows the live round even before anyone scores in it', () => {
    const view = roundLedgerView(
      game({
        current_round: 3,
        rounds: [{ ...newRoundData(1), scores: { p_ana: 5 } }],
      }),
    )
    expect(view.rounds).toEqual([1, 3])
    expect(view.rows[0].cells[1]).toEqual({ round: 3, value: null })
  })

  it('ranks by distance to target', () => {
    const view = roundLedgerView(
      game({
        config: { win_condition: 'target_score', target_score: 50 },
        rounds: [{ ...newRoundData(1), scores: { p_ana: 48, p_bram: 55 } }],
      }),
    )
    expect(view.target).toBe(50)
    // `value` is the leader's score, not the gap, so a podium can render it either way.
    expect(view.leader).toEqual({ player_ids: ['p_ana'], tied: false, value: 48 })
  })

  it('treats a missing target as no target rather than a target of zero', () => {
    const view = roundLedgerView(
      game({
        config: { win_condition: 'target_score', target_score: null },
        rounds: [{ ...newRoundData(1), scores: { p_ana: 48, p_bram: 55 } }],
      }),
    )
    expect(view.target).toBeNull()
    expect(view.leader).toEqual({ player_ids: ['p_bram'], tied: false, value: 55 })
  })

  it('keeps a genuine target of zero', () => {
    const view = roundLedgerView(game({ config: { win_condition: 'target_score', target_score: '0' } }))
    expect(view.target).toBe(0)
  })

  it('ignores a score key that resolves through the prototype', () => {
    const view = roundLedgerView(
      game({
        participants: ['constructor'],
        rounds: [{ ...newRoundData(1), scores: {} }],
      }),
    )
    expect(view.rows[0].cells[0].value).toBeNull()
    expect(view.rows[0].total).toBe(0)
  })
})

describe('liveCounterView', () => {
  it('reads tapped tracks', () => {
    const view = liveCounterView(foldFixture('live_counter_mtg').active_game!)
    expect(view.tracks).toEqual(['life', 'commander', 'poison'])
    const ana = view.rows.find((row) => row.player_id === 'p_ana')!
    expect(ana.tracks.find((t) => t.name === 'life')).toEqual({ name: 'life', value: -10, from_template: false })
    expect(ana.tracks.find((t) => t.name === 'poison')).toEqual({ name: 'poison', value: 0, from_template: true })
  })

  it('shows the template starting life for an untouched player', () => {
    const view = liveCounterView(
      game({
        engine: 'live_counter',
        config: { tracks: ['life'], starting_life: 40 },
      }),
    )
    expect(view.rows[0].tracks).toEqual([{ name: 'life', value: 40, from_template: true }])
  })

  it('refuses a track name that resolves through the prototype', () => {
    const view = liveCounterView(
      game({
        engine: 'live_counter',
        config: { tracks: ['toString'], starting_life: 40 },
        counters: { p_ana: {} },
      }),
    )
    expect(view.rows[0].tracks.find((t) => t.name === 'toString')).toEqual({
      name: 'toString',
      value: 0,
      from_template: true,
    })
  })
})

describe('categoryTallyView', () => {
  it('sums every category per player', () => {
    const view = categoryTallyView(foldFixture('category_tally_wingspan').active_game!)
    expect(view.categories).toEqual(['food', 'eggs', 'birds', 'end_round'])
    expect(view.rows.find((row) => row.player_id === 'p_ana')).toEqual({
      player_id: 'p_ana',
      values: { food: 6, eggs: 8, birds: 0, end_round: 0 },
      total: 14,
    })
    expect(view.leader).toEqual({ player_ids: ['p_ana'], tied: false, value: 14 })
  })

  it('accepts a comma-separated category list', () => {
    const view = categoryTallyView(
      game({ engine: 'category_tally', config: { categories: 'habitat, food ,nest' } }),
    )
    expect(view.categories).toEqual(['habitat', 'food', 'nest'])
  })

  it('refuses a category that resolves through the prototype', () => {
    const view = categoryTallyView(
      game({ engine: 'category_tally', config: { categories: 'valueOf' }, categories: { p_ana: {} } }),
    )
    expect(view.rows[0]).toEqual({ player_id: 'p_ana', values: { valueOf: 0 }, total: 0 })
  })
})

describe('the evening ledger', () => {
  const state = foldFixture('snapshot_plus_trailing')

  it('lists standings in seating order with win rates', () => {
    expect(eveningStandings(state)).toEqual([
      {
        player_id: 'p_ana',
        name: 'Ana',
        wins: 1,
        losses: 1,
        draws: 0,
        games_played: 2,
        win_rate: 0.5,
      },
      {
        player_id: 'p_bram',
        name: 'Bram',
        wins: 1,
        losses: 1,
        draws: 0,
        games_played: 2,
        win_rate: 0.5,
      },
    ])
  })

  it('builds the recap card with winner names and top scores', () => {
    const recap = nightRecap(state)
    expect(recap.room_code).toBe('K7M9')
    expect(recap.name).toBe('Cabin 4210')
    expect(recap.finished_at).toBe('2026-12-08T20:25:00Z')
    expect(recap.games).toEqual([
      {
        game_id: 'g_ohhell_00',
        title: 'Oh Hell!',
        template_id: 'oh_hell',
        winners: ['Ana'],
        top_score: 31,
        finished_at: '2026-12-08T19:20:00Z',
      },
      {
        game_id: 'g_yahtzee_01',
        title: 'Yahtzee',
        template_id: 'yahtzee',
        winners: ['Bram'],
        top_score: 102,
        finished_at: '2026-12-08T20:25:00Z',
      },
    ])
  })

  it('reports no finish time before the first game ends', () => {
    expect(nightRecap(foldFixture('delta_commutativity')).finished_at).toBeNull()
  })

  it('falls back to the id when the roster key is not an own property', () => {
    const state = newRoomState('K7M9')
    state.player_order = ['constructor']
    expect(eveningStandings(state)[0].name).toBe('constructor')
  })

  it('survives a completed game that arrived without a finish time', () => {
    const state = newRoomState('K7M9')
    state.completed_games = [completedGame('g_a', null as unknown as string)]
    expect(nightRecap(state).finished_at).toBeNull()
  })

  it('orders mixed timestamp offsets by instant, not by text', () => {
    const state = newRoomState('K7M9')
    state.completed_games = [
      completedGame('g_a', '2026-12-08T23:00:00+05:00'),
      completedGame('g_b', '2026-12-08T19:00:00Z'),
    ]
    expect(nightRecap(state).finished_at).toBe('2026-12-08T19:00:00Z')
  })
})
