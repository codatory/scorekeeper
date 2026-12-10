import { describe, expect, it } from 'vitest'
import { applyEvent } from '../../domain/reduce'
import { RoomState, newRoomState } from '../../domain/types'
import { GENERIC_ROUND_LEDGER, MTG_COMMANDER, OHHELL, WINGSPAN } from '../../templates'
import * as A from '../actions'

const ROOM = 'K7M9'
const ACTOR = 'cli_me'

function run(state: RoomState, action: A.Action): void {
  applyEvent(state, A.toEvent(ROOM, ACTOR, action))
}

function table(...names: string[]): RoomState {
  const state = newRoomState(ROOM)
  for (const name of names) run(state, A.addPlayer(state, name))
  return state
}

/**
 * Everything except the last-write-wins bookkeeping, which legitimately advances
 * on every write -- including the ones that put a value back. A round row whose
 * every field is still empty is indistinguishable from no row at all, and the
 * reducer has no way to delete the row it created, so those are dropped too.
 */
function body(state: RoomState): string {
  const { lww, ...rest } = state
  const game = rest.active_game
  if (game) {
    game.rounds = game.rounds.filter(
      (round) =>
        round.cards != null ||
        Object.keys(round.scores).length > 0 ||
        Object.keys(round.bids).length > 0 ||
        Object.keys(round.tricks).length > 0 ||
        Object.keys(round.notes).length > 0,
    )
  }
  return JSON.stringify(rest)
}

const OHHELL_CONFIG = {
  round_progression: 'descending',
  max_cards: 2,
  scoring_preset: 'classic_10_plus_bid',
  hook: false,
  zero_bid_bonus: 0,
}

describe('roster', () => {
  it('seats players with curated colour tokens and cannot be undone', () => {
    const state = table('Ana', 'Bram')
    const [ana, bram] = state.player_order
    expect(state.roster[ana].name).toBe('Ana')
    expect(state.roster[ana].color).toBe('burgundy')
    expect(state.roster[bram].color).toBe('navy')
    expect(state.evening_ledger[ana]).toBeDefined()
    expect(A.addPlayer(state, 'Cai').undo).toBeNull()
  })

  it('renames with the previous name as the inverse', () => {
    const state = table('Ana')
    const [ana] = state.player_order
    const action = A.renamePlayer(state, ana, 'Anastasia')
    run(state, action)
    expect(state.roster[ana].name).toBe('Anastasia')
    run(state, action.undo!)
    expect(state.roster[ana].name).toBe('Ana')
  })

  it('has nothing to undo about a player who was never seated', () => {
    // Defaulting the previous value to '' would make the inverse a real write of
    // a blank name, which append-only undo cannot take back.
    const state = table('Ana')
    expect(A.renamePlayer(state, 'p_ghost', 'Nobody').undo).toBeNull()
    expect(A.setPlayerColor(state, 'p_ghost', 'navy').undo).toBeNull()
  })

  it('removing a player only deactivates them', () => {
    const state = table('Ana')
    const [ana] = state.player_order
    const action = A.setPlayerActive(state, ana, false)
    run(state, action)
    expect(state.roster[ana].active).toBe(false)
    expect(state.player_order).toContain(ana)
    expect(state.evening_ledger[ana]).toBeDefined()
    run(state, action.undo!)
    expect(state.roster[ana].active).toBe(true)
  })
})

describe('games', () => {
  it('seats the whole active roster when nobody is picked', () => {
    const state = table('Ana', 'Bram')
    run(state, A.startGame(state, OHHELL, []))
    const game = state.active_game!
    expect(game.participants).toEqual(state.player_order)
    expect(game.engine).toBe('bid_and_trick')
    expect(game.round_phase).toBe('bidding')
    expect(game.current_round).toBe(1)
  })

  it('credits the evening ledger once and archives the summary', () => {
    const state = table('Ana', 'Bram')
    const [ana, bram] = state.player_order
    run(state, A.startGame(state, OHHELL, state.player_order, OHHELL_CONFIG))
    const game = () => state.active_game!
    run(state, A.setBid(state, game(), ana, 1))
    run(state, A.setTricks(state, game(), ana, 1))
    run(state, A.setBid(state, game(), bram, 2))
    run(state, A.setTricks(state, game(), bram, 0))

    const result = A.gameResult(game())
    expect(result.final_scores[ana]).toBe(11)
    expect(result.final_scores[bram]).toBe(0)
    expect(result.winners).toEqual([ana])

    run(state, A.finishGame(game()))
    expect(state.active_game).toBeNull()
    expect(state.completed_games).toHaveLength(1)
    expect(state.evening_ledger[ana]).toMatchObject({ wins: 1, losses: 0, games_played: 1 })
    expect(state.evening_ledger[bram]).toMatchObject({ wins: 0, losses: 1, games_played: 1 })
  })

  it('crowns the survivors of a life game', () => {
    const state = table('Ana', 'Bram', 'Cai')
    const [ana, bram, cai] = state.player_order
    run(state, A.startGame(state, MTG_COMMANDER, state.player_order))
    const game = () => state.active_game!
    run(state, A.setTrack(state, game(), ana, 'life', 0))
    run(state, A.setTrack(state, game(), bram, 'life', 0))
    expect(A.gameResult(game()).winners).toEqual([cai])
  })

  it('lets the table choose what an all-eliminated life game credits', () => {
    // Default rule: a simultaneous elimination credits whoever lasted with the
    // most life -- the pre-rule behaviour, kept as the default.
    const state = table('Ana', 'Bram')
    const [ana, bram] = state.player_order
    run(state, A.startGame(state, MTG_COMMANDER, state.player_order))
    const game = () => state.active_game!
    run(state, A.setTrack(state, game(), ana, 'life', 0))
    run(state, A.setTrack(state, game(), bram, 'life', -5))
    expect(A.gameResult(game()).winners).toEqual([ana])

    // House rule: no winners when everybody is out.
    const state2 = table('Ana', 'Bram')
    const [ana2, bram2] = state2.player_order
    run(state2, A.startGame(state2, MTG_COMMANDER, state2.player_order, { all_eliminated: 'no_winners' }))
    const game2 = () => state2.active_game!
    run(state2, A.setTrack(state2, game2(), ana2, 'life', 0))
    run(state2, A.setTrack(state2, game2(), bram2, 'life', -5))
    expect(A.gameResult(game2()).winners).toEqual([])
  })

  it('honours a lowest-total win condition', () => {
    const state = table('Ana', 'Bram')
    const [ana, bram] = state.player_order
    run(state, A.startGame(state, GENERIC_ROUND_LEDGER, state.player_order, { win_condition: 'lowest' }))
    const game = () => state.active_game!
    run(state, A.setCell(state, game(), ana, 1, 5))
    run(state, A.setCell(state, game(), bram, 1, 12))
    expect(A.gameResult(game()).winners).toEqual([ana])
  })

  it('reports a tie instead of inventing a winner', () => {
    const state = table('Ana', 'Bram')
    const [ana, bram] = state.player_order
    run(state, A.startGame(state, WINGSPAN, state.player_order, { categories: 'food,eggs' }))
    const game = () => state.active_game!
    run(state, A.setTrack(state, game(), ana, 'food', 4))
    run(state, A.setTrack(state, game(), bram, 'eggs', 4))
    expect(A.gameResult(game()).winners).toEqual([ana, bram])
  })

  it('sums a category sheet into the final scores', () => {
    const state = table('Ana')
    const [ana] = state.player_order
    run(state, A.startGame(state, WINGSPAN, state.player_order, { categories: 'food,eggs,birds' }))
    run(state, A.setTrack(state, state.active_game!, ana, 'food', 4))
    run(state, A.setTrack(state, state.active_game!, ana, 'eggs', 9))
    expect(A.gameResult(state.active_game!).final_scores[ana]).toBe(13)
  })
})

describe('undo', () => {
  it('round-trips every reversible action through the real reducer', () => {
    const state = table('Ana', 'Bram')
    const [ana] = state.player_order
    run(state, A.startGame(state, OHHELL, state.player_order, OHHELL_CONFIG))
    const game = () => state.active_game!

    // Built lazily: each action reads the previous value out of the state the
    // action before it left behind, exactly as a tap on the board would.
    const cases: (() => A.Action)[] = [
      () => A.setBid(state, game(), ana, 4),
      () => A.setTricks(state, game(), ana, 2),
      () => A.setNote(state, game(), ana, 'took the queen'),
      () => A.setPhase(game(), 'scoring'),
      () => A.nextRound(game()),
      () => A.rotateDealer(game()),
      () => A.goToRound(game(), 3),
    ]
    for (const build of cases) {
      const action = build()
      expect(action.undo, `${action.type} must be undoable`).not.toBeNull()
      const before = body(state)
      run(state, action)
      expect(body(state)).not.toBe(before)
      run(state, action.undo!)
      expect(body(state)).toBe(before)
    }
  })

  it('undoes a delta with the opposite delta', () => {
    const state = table('Ana')
    const [ana] = state.player_order
    run(state, A.startGame(state, GENERIC_ROUND_LEDGER, state.player_order))
    const game = () => state.active_game!
    const action = A.bumpCell(state, ana, 1, 3)
    expect(action.undo!.payload).toEqual({ round: 1, player_id: ana, delta: -3 })
    run(state, action)
    expect(game().rounds[0].scores[ana]).toBe(3)
    run(state, action.undo!)
    // Back to the baseline rather than to "never entered": a score cell has no
    // unset, and 0 is what every view already treats an empty cell as.
    expect(game().rounds[0].scores[ana]).toBe(0)
  })

  it('leaves a zero when undoing the first entry in a score cell', () => {
    // The canonical model has no "unset" for a score, so undo restores the
    // previous number, which for an untouched cell is 0.
    const state = table('Ana')
    const [ana] = state.player_order
    run(state, A.startGame(state, GENERIC_ROUND_LEDGER, state.player_order))
    const game = () => state.active_game!
    const action = A.setCell(state, game(), ana, 1, 7)
    run(state, action)
    expect(game().rounds[0].scores[ana]).toBe(7)
    run(state, action.undo!)
    expect(game().rounds[0].scores[ana]).toBe(0)
  })

  it('cannot undo setting a card count on a round that had none', () => {
    const state = table('Ana')
    run(state, A.startGame(state, OHHELL, state.player_order, OHHELL_CONFIG))
    expect(A.setCards(state.active_game!, 5).undo).toBeNull()
  })

  it('names the round in the inverse of a card count', () => {
    // Without the round the compensating write lands on whatever round is
    // current by the time it is applied, which may be a later one.
    const state = table('Ana')
    run(state, A.startGame(state, OHHELL, state.player_order, OHHELL_CONFIG))
    const game = () => state.active_game!
    run(state, A.setCards(game(), 5))
    expect(game().rounds[0].cards).toBe(5)
    const again = A.setCards(game(), 3)
    expect(again.undo!.payload).toEqual({ round: 1, cards: 5 })
    run(state, again)
    expect(game().rounds[0].cards).toBe(3)
    run(state, again.undo!)
    expect(game().rounds[0].cards).toBe(5)
  })

  it('keeps the round pointer and the card count inside the representable range', () => {
    const state = table('Ana')
    run(state, A.startGame(state, OHHELL, state.player_order, OHHELL_CONFIG))
    const game = () => state.active_game!
    expect(A.goToRound(game(), -4).payload).toEqual({ current_round: 1 })
    expect(A.goToRound(game(), 2.7).payload).toEqual({ current_round: 2 })
    expect(A.setCards(game(), -3).payload.cards).toBe(0)
    run(state, A.goToRound(game(), -1))
    expect(game().current_round).toBe(1)
  })

  it('leaves structural actions unundoable', () => {
    const state = table('Ana', 'Bram')
    expect(A.startGame(state, OHHELL, state.player_order).undo).toBeNull()
    run(state, A.startGame(state, OHHELL, state.player_order, OHHELL_CONFIG))
    expect(A.finishGame(state.active_game!).undo).toBeNull()
  })
})

describe('wire shape', () => {
  it('stamps the room, the actor and a zero sequence', () => {
    const state = table('Ana')
    const event = A.toEvent(ROOM, ACTOR, A.addPlayer(state, 'Cai'))
    expect(event.room_code).toBe(ROOM)
    expect(event.actor_id).toBe(ACTOR)
    expect(event.seq).toBe(0)
    expect(event.event_id).toHaveLength(26)
  })

  it('assigns increasing ids so a compensating event wins last-write-wins', () => {
    const state = table('Ana')
    const first = A.toEvent(ROOM, ACTOR, A.addPlayer(state, 'Cai'))
    const second = A.toEvent(ROOM, ACTOR, A.addPlayer(state, 'Dot'))
    expect(second.event_id > first.event_id).toBe(true)
  })

  it('writes track deltas without a round', () => {
    const state = table('Ana')
    run(state, A.startGame(state, MTG_COMMANDER, state.player_order))
    const [ana] = state.player_order
    expect(A.bumpTrack(state, ana, 'life', -3).payload).toEqual({ player_id: ana, track: 'life', delta: -3 })
  })

  it('builds every score inverse from the forward payload', () => {
    // The reducer routes by engine, not by payload key: a cell write names the
    // round, a track write names the track and no round. Both share one helper,
    // so this is what stops the two shapes drifting apart.
    const state = table('Ana')
    const [ana] = state.player_order
    run(state, A.startGame(state, MTG_COMMANDER, state.player_order))
    const game = () => state.active_game!
    expect(A.bumpCell(state, ana, 2, 4).undo!.payload).toEqual({ round: 2, player_id: ana, delta: -4 })
    expect(A.bumpTrack(state, ana, 'life', -3).undo!.payload).toEqual({ player_id: ana, track: 'life', delta: 3 })
    expect(A.setCell(state, game(), ana, 2, 9).undo!.payload).toEqual({ round: 2, player_id: ana, value: 0 })
    run(state, A.setTrack(state, game(), ana, 'life', 7))
    expect(A.setTrack(state, game(), ana, 'life', 3).undo!.payload).toEqual({
      player_id: ana,
      track: 'life',
      value: 7,
    })
  })
})
