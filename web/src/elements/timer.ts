// The timer element: the countdowns a table shares.
//
// Canonical state is a snapshot per clock -- remaining_ms, started_at (0 when
// stopped), increment_ms -- written by CLOCK_SET. The live remainder is derived
// here from the local wall-clock, and this is the one place in the app where
// wall-clock matters:
//
//   SKEW. Two phones with different system clocks read slightly different
//   remainders for the same running clock. The press that lands last wins the
//   snapshot, so the table converges on one number rather than averaging two.
//   A press computes the remainder from the *pressing* phone's clock, which is
//   the only clock that knows when the tap happened; the drift is bounded by the
//   difference between the phones' system clocks, not by the network.
//
//   OFFLINE. Starting a clock offline is allowed: the event carries the local
//   timestamp and queues. On reconnect the event sequence wins and every peer
//   re-renders from the same snapshot.
//
// The first-player picker is an event too (ROUND_STATE_SET with a dealer_index),
// emitted by the picking peer -- nobody rolls locally and disagrees.

import type { ActiveGame, Clock } from '../domain/types'
import { intIn } from './config'
import type { Element } from './index'
import { numberOption, toggleOption, type TemplateOption } from './options'
import { entityIds, teamsOf } from './teams'
import { own } from '../lib/own'

/** The shared round timer's seat: owned by the table, like a boss pool. */
export const TABLE_CLOCK = 'table'

export interface TimerConfig {
  chess_clock: boolean
  turn_seconds: number
  increment_seconds: number
  round_seconds: number
}

export function parseTimer(config: Record<string, unknown>): TimerConfig {
  return {
    chess_clock: config.chess_clock === true,
    turn_seconds: intIn(config.turn_seconds, 1, 86400, 300),
    increment_seconds: intIn(config.increment_seconds, 0, 3600, 0),
    round_seconds: intIn(config.round_seconds, 0, 86400, 0),
  }
}

/** The live remainder of one clock, floored at zero. An absent clock reads 0. */
export function clockRemaining(clock: Clock | undefined, now: number): number {
  if (!clock) return 0
  if (clock.started_at <= 0) return Math.max(0, clock.remaining_ms)
  return Math.max(0, clock.remaining_ms - (now - clock.started_at))
}

export function clockRunning(clock: Clock | undefined): boolean {
  return !!clock && clock.started_at > 0
}

/**
 * The two seats a chess clock runs between: the partnerships when a team game
 * has exactly two, otherwise the first two players. A chess clock is a two-seat
 * instrument; the setup guardrail says so rather than silently picking a pair.
 */
export function chessSeats(game: ActiveGame): string[] {
  const seats = entityIds(game)
  return seats.length === 2 ? seats : seats.slice(0, 2)
}

export interface ClockSeat {
  player_id: string
  remaining_ms: number
  running: boolean
  expired: boolean
}

export interface TimerView {
  chess: boolean
  seats: ClockSeat[]
  table: ClockSeat | null
  /** Whose clock is running, or null when the table is paused. */
  turn: string | null
}

function seatView(game: ActiveGame, id: string, now: number): ClockSeat {
  const clock = own(game.clocks, id)
  const remaining = clockRemaining(clock, now)
  return {
    player_id: id,
    remaining_ms: remaining,
    running: clockRunning(clock),
    expired: remaining <= 0 && !!clock && (clock.started_at > 0 || clock.remaining_ms <= 0),
  }
}

export function timerView(game: ActiveGame, now: number): TimerView {
  const config = parseTimer(game.config)
  const seats = config.chess_clock ? chessSeats(game) : []
  const table = config.round_seconds > 0 || own(game.clocks, TABLE_CLOCK) ? seatView(game, TABLE_CLOCK, now) : null
  const views = seats.map((id) => seatView(game, id, now))
  const running = views.find((seat) => seat.running) ?? (table?.running ? table : undefined)
  return {
    chess: config.chess_clock,
    seats: views,
    table,
    turn: running?.player_id ?? null,
  }
}

/** mm:ss, or h:mm:ss once a clock runs past an hour. */
export function formatClockMS(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`
}

export function chessClockOption(): TemplateOption {
  return toggleOption('chess_clock', 'Chess clock', false, 'Two seats, one running at a time; a press passes the turn.')
}

export function turnSecondsOption(def = 300): TemplateOption {
  return numberOption('turn_seconds', 'Time per side (seconds)', def, 1, 86400)
}

export function incrementSecondsOption(def = 0): TemplateOption {
  return numberOption('increment_seconds', 'Increment per press (seconds)', def, 0, 3600)
}

export function roundSecondsOption(def = 0): TemplateOption {
  return numberOption('round_seconds', 'Shared round timer (seconds)', def, 0, 86400, '0 means no shared timer.')
}

export const timer: Element = {
  id: 'timer',
  minPlayers: 2,
  options: [chessClockOption(), turnSecondsOption(), incrementSecondsOption(), roundSecondsOption()],
  setupProblem(config, playerCount) {
    if (config.chess_clock !== true) return null
    const seats = teamsOf(config).length || playerCount
    return seats === 2 ? null : 'A chess clock runs between exactly two seats — two players, or two teams.'
  },
}
