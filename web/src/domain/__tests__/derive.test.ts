import { describe, expect, it } from 'vitest'

import {
  categoryTallyView,
  eveningStandings,
  liveCounterView,
  nightRecap,
  roundLedgerView,
} from '../derive'
import { Phases, newRoundData, type ActiveGame } from '../types'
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
    expect(view.leader).toEqual({ player_ids: ['p_ana'], tied: false, value: 2 })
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
})
