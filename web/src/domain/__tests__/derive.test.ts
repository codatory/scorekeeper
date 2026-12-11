import { describe, expect, it } from 'vitest'

import { eveningStandings, nightRecap } from '../derive'
import { newRoomState, type CompletedGame } from '../types'
import { foldFixture } from './helpers'

function completedGame(game_id: string, finished_at: string): CompletedGame {
  return {
    game_id,
    template_id: 'generic_round_ledger',
    engine: 'round_ledger',
    title: game_id,
    winners: [],
    final_scores: { p_ana: 10 },
    finished_at,
    teams: [],
  }
}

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
