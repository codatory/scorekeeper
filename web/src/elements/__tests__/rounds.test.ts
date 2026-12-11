import { describe, expect, it } from 'vitest'

import { newRoundData } from '../../domain/types'
import { roundLedgerView } from '../rounds'
import { foldFixture, game } from './helpers'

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
        bonus: 0,
      },
      {
        player_id: 'p_bram',
        cells: [
          { round: 1, value: 4 },
          { round: 2, value: 6 },
        ],
        total: 10,
        bonus: 0,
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
