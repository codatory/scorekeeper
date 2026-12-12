// Phase 6: cribbage. Canonical state is counter events on the primary track; the
// board, the lines, the crib marker and the skunk margin are all derived.

import { describe, expect, it } from 'vitest'

import { applyEvent } from '../../domain/reduce'
import { newRoomState, type RoomState } from '../../domain/types'
import { CRIBBAGE, MTG_COMMANDER, configDefaults } from '../../templates'
import * as A from '../../state/actions'
import { CRIBBAGE_TRACK, PEGGING_JUMPS, cribbageView, parseCribbage } from '../cribbage'
import { composeDefaults } from '../index'
import { liveCounterView, primaryTrackOf } from '../tracks'
import { game } from './helpers'

function run(state: RoomState, action: A.Action): void {
  applyEvent(state, A.toEvent('K7M9', 'cli_me', action))
}

function seated(...names: string[]): RoomState {
  const state = newRoomState('K7M9')
  for (const name of names) run(state, A.addPlayer(state, name))
  return state
}

function cribbage(count = 2) {
  const state = seated(...Array.from({ length: count }, (_, n) => `P${n}`))
  const ids = state.player_order
  run(state, A.startGame(state, CRIBBAGE, ids, configDefaults(CRIBBAGE, count)))
  return { state, ids, game: state.active_game! }
}

describe('the primary track is config', () => {
  it('defaults to life and keeps Commander exactly as it was', () => {
    expect(primaryTrackOf({})).toBe('life')
    const g = game({ template_id: 'mtg_commander', engine: 'live_counter', config: configDefaults(MTG_COMMANDER, 2) })
    const view = liveCounterView(g)
    expect(view.primary).toBe('life')
    expect(view.rows[0].tracks[0]).toEqual({ name: 'life', value: 40, from_template: true })
  })

  it('cribbage counts points from zero', () => {
    const { game: g } = cribbage()
    const view = liveCounterView(g)
    expect(view.primary).toBe(CRIBBAGE_TRACK)
    expect(view.rows[0].tracks[0]).toEqual({ name: 'points', value: 0, from_template: true })
  })

  it('a pin is structural config, not a form field', () => {
    const config = composeDefaults(
      [{ id: 'tracks', options: [], pins: { primary_track: 'points', starting_life: 0 } }],
      [],
      2,
    )
    expect(config).toEqual({ primary_track: 'points', starting_life: 0 })
    // A mistyped option key is still refused; a pin is deliberate plumbing.
    expect(composeDefaults([{ id: 'tracks', defaults: { primary_track: 'points' } }], [], 2)).toEqual({})
  })

  it('refuses a track name that would break an LWW path', () => {
    expect(primaryTrackOf({ primary_track: 'a:b' })).toBe('life')
    expect(primaryTrackOf({ primary_track: '  ' })).toBe('life')
    expect(primaryTrackOf({ primary_track: 'points' })).toBe('points')
  })
})

describe('the pegging board', () => {
  it('reads the lines and keeps them ordered below the winning post', () => {
    expect(parseCribbage({})).toEqual({ target: 121, skunk: 91, double_skunk: 61, entry_mode: 'pegging' })
    const short = parseCribbage({ game_over_at: 61, skunk: 91, double_skunk: 61 })
    expect(short.skunk).toBe(60)
    expect(short.double_skunk).toBe(59)
    // An inverted pair is held in order: the classifier reports the worse margin
    // first, so a double-skunk line above the skunk line would mislabel a loser.
    const inverted = parseCribbage({ skunk: 61, double_skunk: 91 })
    expect(inverted.skunk).toBe(61)
    expect(inverted.double_skunk).toBe(60)
  })

  it('positions a peg by its fraction of the track', () => {
    const { state, ids, game: g } = cribbage()
    run(state, A.bumpTrack(state, ids[0], CRIBBAGE_TRACK, 61))
    const view = cribbageView(state.active_game!)
    expect(view.rows[0].fraction).toBeCloseTo(61 / 121)
    expect(view.rows[0].past_double_skunk).toBe(true)
    expect(view.rows[0].past_skunk).toBe(false)
    expect(view.winner).toBeNull()
    expect(g.engine).toBe('live_counter')
  })

  it('the crib marker follows the dealer', () => {
    const { state, ids, game: g } = cribbage()
    expect(cribbageView(g).crib).toBe(ids[0])
    run(state, A.rotateDealer(g))
    const view = cribbageView(state.active_game!)
    expect(view.crib).toBe(ids[1])
    expect(view.rows.find((row) => row.player_id === ids[1])?.has_crib).toBe(true)
    expect(state.active_game!.dealer_index).toBe(1)
  })

  it('offers the pegging jumps and a hand entry mode', () => {
    expect(PEGGING_JUMPS).toEqual([1, 2, 3, 4, 5, 6])
    expect(parseCribbage({ entry_mode: 'hand' }).entry_mode).toBe('hand')
    expect(parseCribbage({ entry_mode: 'nonsense' }).entry_mode).toBe('pegging')
  })
})

describe('a full game to 121 with a skunk', () => {
  it('records the points, names the margin and credits the winner', () => {
    const { state, ids } = cribbage()
    for (const delta of [26, 25, 25, 25, 20]) run(state, A.bumpTrack(state, ids[0], CRIBBAGE_TRACK, delta))
    for (const delta of [25, 25, 20]) run(state, A.bumpTrack(state, ids[1], CRIBBAGE_TRACK, delta))

    const view = cribbageView(state.active_game!)
    expect(view.rows.map((row) => row.points)).toEqual([121, 70])
    expect(view.winner).toBe(ids[0])
    expect(view.margin).toBe('skunk')

    // Reaching the post raises the banner; finishing is still an explicit tap.
    expect(state.active_game).not.toBeNull()
    run(state, A.finishGame(state.active_game!))
    expect(state.completed_games[0].winners).toEqual([ids[0]])
    expect(state.completed_games[0].final_scores).toEqual({ [ids[0]]: 121, [ids[1]]: 70 })
    expect(state.evening_ledger[ids[0]].wins).toBe(1)
  })

  it('a double skunk is a loser short of 61', () => {
    const { state, ids } = cribbage()
    run(state, A.bumpTrack(state, ids[0], CRIBBAGE_TRACK, 121))
    run(state, A.bumpTrack(state, ids[1], CRIBBAGE_TRACK, 60))
    expect(cribbageView(state.active_game!).margin).toBe('double_skunk')
  })

  it('a close game is just a game', () => {
    const { state, ids } = cribbage()
    run(state, A.bumpTrack(state, ids[0], CRIBBAGE_TRACK, 121))
    run(state, A.bumpTrack(state, ids[1], CRIBBAGE_TRACK, 95))
    expect(cribbageView(state.active_game!).margin).toBe('game')
  })

  it('a shared top score is a tie, not a winner picked by seat order', () => {
    const { state, ids } = cribbage()
    run(state, A.bumpTrack(state, ids[0], CRIBBAGE_TRACK, 121))
    run(state, A.bumpTrack(state, ids[1], CRIBBAGE_TRACK, 121))
    const view = cribbageView(state.active_game!)
    expect(view.winner).toBeNull()
    expect(view.margin).toBe('none')
  })

  it('a pegging tap is a compensating delta, so undo puts the peg back', () => {
    const { state, ids, game: g } = cribbage()
    const action = A.bumpTrack(state, ids[0], CRIBBAGE_TRACK, 6)
    run(state, action)
    expect(cribbageView(state.active_game!).rows[0].points).toBe(6)
    run(state, action.undo!)
    expect(cribbageView(state.active_game!).rows[0].points).toBe(0)
    expect(g.current_round).toBe(1)
  })
})
