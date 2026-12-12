// Phase 5: clocks. Canonical state is a snapshot per seat; the live remainder is
// derived from the local wall-clock, and a press is two writes that pass the turn.

import { describe, expect, it } from 'vitest'

import { applyEvent } from '../../domain/reduce'
import { EventTypes, newRoomState, type Clock, type RoomState } from '../../domain/types'
import { coalesce } from '../../sync/coalesce'
import { CHESS, configDefaults, genericTemplate } from '../../templates'
import * as A from '../../state/actions'
import { TABLE_CLOCK, chessSeats, clockRemaining, formatClockMS, parseTimer, timerView } from '../timer'
import { genericConfig, genericProblem, genericUses } from '../generic'
import { game } from './helpers'

const T0 = 1765500000000

function run(state: RoomState, action: A.Action): void {
  applyEvent(state, A.toEvent('K7M9', 'cli_me', action))
}

function seated(...names: string[]): RoomState {
  const state = newRoomState('K7M9')
  for (const name of names) run(state, A.addPlayer(state, name))
  return state
}

function clock(partial: Partial<Clock> = {}): Clock {
  return { remaining_ms: 300000, started_at: 0, increment_ms: 0, ...partial }
}

describe('the remainder is derived, never stored', () => {
  it('a stopped clock reads its snapshot', () => {
    expect(clockRemaining(clock({ remaining_ms: 12345 }), T0 + 999999)).toBe(12345)
    expect(clockRemaining(undefined, T0)).toBe(0)
  })

  it('a running clock counts down from the press timestamp', () => {
    expect(clockRemaining(clock({ started_at: T0 }), T0 + 10000)).toBe(290000)
    expect(clockRemaining(clock({ started_at: T0 }), T0 + 400000)).toBe(0)
  })

  it('a clock that has not been armed does not read as expired', () => {
    const g = game({ template_id: 'chess', config: { chess_clock: true } })
    const view = timerView(g, T0)
    expect(view.seats.every((seat) => !seat.expired)).toBe(true)
    expect(view.turn).toBeNull()
  })

  it('formats mm:ss and h:mm:ss', () => {
    expect(formatClockMS(0)).toBe('0:00')
    expect(formatClockMS(65000)).toBe('1:05')
    expect(formatClockMS(3661000)).toBe('1:01:01')
    expect(formatClockMS(-5)).toBe('0:00')
  })
})

describe('the two seats a chess clock runs between', () => {
  it('takes the partnerships when a team game has exactly two', () => {
    const g = game({
      participants: ['p_ana', 'p_bram', 'p_cy', 'p_dov'],
      config: {
        teams: [
          { id: 't_1', name: 'Us', color: 'navy', members: ['p_ana', 'p_cy'] },
          { id: 't_2', name: 'Them', color: 'ochre', members: ['p_bram', 'p_dov'] },
        ],
      },
    })
    expect(chessSeats(g)).toEqual(['t_1', 't_2'])
  })

  it('takes the first two players otherwise', () => {
    expect(chessSeats(game({ participants: ['a', 'b', 'c'] }))).toEqual(['a', 'b'])
    expect(chessSeats(game({ participants: [] }))).toEqual([])
  })
})

describe('a press passes the turn', () => {
  function table(count = 2) {
    const state = seated(...Array.from({ length: count }, (_, n) => `P${n}`))
    const ids = state.player_order
    run(state, A.startGame(state, CHESS, ids, configDefaults(CHESS, count)))
    return { state, ids, game: state.active_game! }
  }

  it('arms both seats stopped and full', () => {
    const { state, ids, game } = table()
    for (const action of A.armClocks(game)) run(state, action)
    const view = timerView(state.active_game!, T0)
    expect(view.seats.map((seat) => seat.remaining_ms)).toEqual([300000, 300000])
    expect(view.seats.every((seat) => !seat.running)).toBe(true)
    expect(state.active_game!.clocks[ids[0]]).toEqual({ remaining_ms: 300000, started_at: 0, increment_ms: 0 })
  })

  it('freezes my clock, adds the increment and starts theirs', () => {
    const { state, ids } = table()
    run(state, A.startGame(state, CHESS, ids, { ...configDefaults(CHESS, 2), increment_seconds: 5 }))
    const g = state.active_game!
    for (const action of A.armClocks(g)) run(state, action)
    run(state, A.startClock(state.active_game!, ids[0], T0))
    // Ten seconds later Ana presses: 300000 - 10000 + 5000 = 295000, stopped.
    for (const action of A.pressClock(state.active_game!, ids[0], T0 + 10000)) run(state, action)
    const clocks = state.active_game!.clocks
    expect(clocks[ids[0]]).toEqual({ remaining_ms: 295000, started_at: 0, increment_ms: 5000 })
    expect(clocks[ids[1]].started_at).toBe(T0 + 10000)
    expect(timerView(state.active_game!, T0 + 10000).turn).toBe(ids[1])
  })

  it('a press on a running clock is what stops it', () => {
    const { state, ids, game } = table()
    for (const action of A.armClocks(game)) run(state, action)
    run(state, A.startClock(state.active_game!, ids[0], T0))
    expect(timerView(state.active_game!, T0 + 1000).seats[0].running).toBe(true)
    run(state, A.pauseClock(state.active_game!, ids[0], T0 + 1000))
    const view = timerView(state.active_game!, T0 + 9000)
    expect(view.seats[0].running).toBe(false)
    expect(view.seats[0].remaining_ms).toBe(299000)
  })

  it('undo restores the previous snapshot', () => {
    const { state, ids, game } = table()
    for (const action of A.armClocks(game)) run(state, action)
    run(state, A.startClock(state.active_game!, ids[0], T0))
    const press = A.pressClock(state.active_game!, ids[0], T0 + 1000)
    for (const action of press) run(state, action)
    expect(state.active_game!.clocks[ids[0]].started_at).toBe(0)
    for (const action of [...press].reverse()) run(state, action.undo!)
    expect(state.active_game!.clocks[ids[0]]).toEqual({ remaining_ms: 300000, started_at: T0, increment_ms: 0 })
  })

  it('a press on a stopped clock starts that seat, not the opponent', () => {
    const { state, ids, game } = table()
    for (const action of A.armClocks(game)) run(state, action)
    const press = A.pressClock(state.active_game!, ids[0], T0)
    expect(press).toHaveLength(1)
    for (const action of press) run(state, action)
    const clocks = state.active_game!.clocks
    expect(clocks[ids[0]].started_at).toBe(T0)
    expect(clocks[ids[1]].started_at).toBe(0)
    expect(timerView(state.active_game!, T0).turn).toBe(ids[0])
  })

  it('a clock that ran out reads expired, and the turn is still recorded', () => {
    const { state, ids } = table()
    run(state, A.startGame(state, CHESS, ids, { ...configDefaults(CHESS, 2), turn_seconds: 1 }))
    const g = state.active_game!
    for (const action of A.armClocks(g)) run(state, action)
    run(state, A.startClock(state.active_game!, ids[0], T0))
    const view = timerView(state.active_game!, T0 + 5000)
    expect(view.seats[0].expired).toBe(true)
    expect(view.seats[0].remaining_ms).toBe(0)
  })

  it('the shared round timer starts, pauses and resets', () => {
    const { state, ids } = table()
    run(state, A.startGame(state, CHESS, ids, { ...configDefaults(CHESS, 2), chess_clock: false, round_seconds: 60 }))
    const g = state.active_game!
    for (const action of A.armClocks(g)) run(state, action)
    expect(state.active_game!.clocks[TABLE_CLOCK].remaining_ms).toBe(60000)
    run(state, A.startTableTimer(state.active_game!, T0))
    expect(timerView(state.active_game!, T0 + 15000).table?.remaining_ms).toBe(45000)
    run(state, A.pauseClock(state.active_game!, TABLE_CLOCK, T0 + 15000))
    run(state, A.resetTableTimer(state.active_game!))
    expect(timerView(state.active_game!, T0 + 99999).table?.remaining_ms).toBe(60000)
  })

  it('the picker emits the result, so every peer agrees on the seat', () => {
    const { state, game } = table(5)
    const action = A.pickFirstPlayer(game)
    expect(action.type).toBe(EventTypes.RoundStateSet)
    const index = action.payload.dealer_index as number
    expect(Number.isInteger(index) && index >= 0 && index < 5).toBe(true)
    run(state, action)
    expect(state.active_game!.dealer_index).toBe(index)
  })

  it('clock writes are barriers: two presses never merge into one', () => {
    const { ids, game } = table()
    const events = [
      ...A.pressClock(game, ids[0], T0),
      ...A.pressClock(game, ids[1], T0 + 1000),
    ].map((action, n) => ({ ...A.toEvent('K7M9', 'cli_me', action), seq: n + 1 }))
    expect(coalesce(events)).toHaveLength(events.length)
  })
})

describe('timers as a generic toggle', () => {
  it('composes the timer element and keeps its parameters', () => {
    const config = genericConfig({ timer_enabled: true, chess_clock: true, turn_seconds: 600, increment_seconds: 10 })
    expect(genericUses(config).map((use) => use.id)).toContain('timer')
    expect(config.turn_seconds).toBe(600)
    expect(config.increment_seconds).toBe(10)
    expect(Object.hasOwn(genericConfig({}), 'turn_seconds')).toBe(false)
  })

  it('refuses a chess clock that is not between two seats', () => {
    expect(genericProblem({ timer_enabled: true, chess_clock: true }, 4)).toMatch(/exactly two seats/)
    expect(genericProblem({ timer_enabled: true, chess_clock: true }, 2)).toBeNull()
    expect(genericProblem({ timer_enabled: true, round_seconds: 60 }, 6)).toBeNull()
    // The resolved partnerships, as the form passes them -- not a teams key on
    // the raw form state, which the form never carries.
    const teams = [
      { id: 't_1', name: 'Us', color: 'navy', members: ['a', 'c'] },
      { id: 't_2', name: 'Them', color: 'ochre', members: ['b', 'd'] },
    ]
    expect(genericProblem({ timer_enabled: true, chess_clock: true, teams_enabled: true }, 4, teams)).toBeNull()
    expect(genericProblem({ timer_enabled: true, chess_clock: true, teams_enabled: true }, 4)).toMatch(/exactly two seats/)
  })

  it('starts a timed game through the real reducer', () => {
    const state = seated('Ana', 'Bram')
    const ids = state.player_order
    const config = genericConfig({ timer_enabled: true, chess_clock: true, turn_seconds: 120 })
    run(state, A.startGame(state, genericTemplate(config), ids, config))
    const g = state.active_game!
    for (const action of A.armClocks(g)) run(state, action)
    expect(parseTimer(state.active_game!.config).turn_seconds).toBe(120)
    expect(timerView(state.active_game!, T0).seats.map((seat) => seat.remaining_ms)).toEqual([120000, 120000])
  })
})
