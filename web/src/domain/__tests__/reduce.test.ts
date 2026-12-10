import { describe, expect, it } from 'vitest'

import { applyEvent } from '../reduce'
import { RoomState, ScoreEvent, newRoomState } from '../types'

/** Mirror of the Go table tests in internal/domain/reduce_test.go. */
function event(id: string, seq: number, type: string, payload: Record<string, unknown>): ScoreEvent {
  return { event_id: id, room_code: 'K7M9', seq, actor_id: 'cli_test', type, payload } as ScoreEvent
}

function startedGame(): RoomState {
  const state = newRoomState('K7M9')
  applyEvent(
    state,
    event('01J000000000000000000000A', 1, 'GAME_STARTED', {
      game_id: 'g_1',
      engine: 'bid_and_trick',
      participants: ['p_ana'],
    }),
  )
  return state
}

describe('bid and trick values', () => {
  it('accepts whole non-negative numbers', () => {
    for (const value of [0, 13, 1e2, 2_147_483_647]) {
      const state = startedGame()
      expect(() =>
        applyEvent(
          state,
          event('01J000000000000000000000B', 2, 'ROUND_FIELD_SET', {
            round: 1,
            player_id: 'p_ana',
            field: 'bid',
            value,
          }),
        ),
      ).not.toThrow()
    }
  })

  it('refuses what neither a Go int nor a JS number can hold exactly', () => {
    // A bid or trick count is a whole, small, non-negative number. Everything
    // else is a mis-typed correction and must be refused rather than narrowed.
    for (const value of [2.7, -1, 1e-1, 9007199254740993, '2', true, {}]) {
      const state = startedGame()
      expect(() =>
        applyEvent(
          state,
          event('01J000000000000000000000B', 2, 'ROUND_FIELD_SET', {
            round: 1,
            player_id: 'p_ana',
            field: 'bid',
            value,
          }),
        ),
      ).toThrow(/wants a number/)
    }
  })
})

describe('validate before claiming', () => {
  // The precedent every validator here follows: refuse first, claim second. A
  // rejected event that ate its slot would make every later write to that cell
  // look stale and get dropped.
  it('leaves the LWW slot free when a write is refused', () => {
    const state = startedGame()
    expect(() =>
      applyEvent(
        state,
        event('01J000000000000000000000B', 2, 'ROUND_FIELD_SET', {
          round: 1,
          player_id: 'p_ana',
          field: 'bid',
          value: 2.7,
        }),
      ),
    ).toThrow()
    expect(state.lww['rf:g_1:1:p_ana:bid']).toBeUndefined()

    applyEvent(
      state,
      event('01J000000000000000000000C', 3, 'ROUND_FIELD_SET', {
        round: 1,
        player_id: 'p_ana',
        field: 'bid',
        value: 3,
      }),
    )
    expect(state.active_game?.rounds[0].bids.p_ana).toBe(3)
  })

  it('does not create a roster entry for a payload it rejects', () => {
    const state = newRoomState('K7M9')
    expect(() =>
      applyEvent(state, event('01J000000000000000000000B', 2, 'PLAYER_UPSERT', { player: { id: 'p_new', name: 123 } })),
    ).toThrow()
    expect(state.roster.p_new).toBeUndefined()
    expect(state.player_order).toEqual([])
  })

  it('does not claim the start slot for an unknown engine', () => {
    const state = newRoomState('K7M9')
    expect(() =>
      applyEvent(
        state,
        event('01J000000000000000000000B', 2, 'GAME_STARTED', { game_id: 'g_typo', engine: 'live_cunter' }),
      ),
    ).toThrow(/unknown engine/)
    expect(state.lww['game:g_typo:start']).toBeUndefined()
  })

  it('reads an empty engine as the default, exactly like the Go reducer', () => {
    // Go maps an absent struct field to round_ledger, so null and '' must not be
    // the unknown-engine case here or one frame would fold server-side and throw here.
    for (const engine of ['', null, undefined]) {
      const state = newRoomState('K7M9')
      applyEvent(state, event('01J000000000000000000000B', 2, 'GAME_STARTED', { game_id: 'g_empty', engine }))
      expect(state.active_game?.engine).toBe('round_ledger')
    }
  })
})
