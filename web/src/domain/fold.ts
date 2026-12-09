// Canonical fold order and state cloning. Mirror of SortEvents/Fold in
// internal/domain/event.go.

import { applyEvent } from './reduce'
import { RoomState, ScoreEvent } from './types'

/**
 * Orders an event batch the way every fold must see it: canonical server
 * sequence first, then ULID event_id, which is itself time-ordered. That makes
 * the order of a batch of unsynced (seq === 0) events deterministic without a
 * clock.
 */
export function sortEvents(events: ScoreEvent[]): void {
  events.sort((a, b) => {
    if (a.seq !== b.seq) return a.seq - b.seq
    if (a.event_id === b.event_id) return 0
    return a.event_id < b.event_id ? -1 : 1
  })
}

export function fold(state: RoomState, events: ScoreEvent[]): RoomState {
  const sorted = [...events]
  sortEvents(sorted)
  for (const event of sorted) applyEvent(state, event)
  return state
}

export function cloneState(state: RoomState): RoomState {
  return structuredClone(state)
}

/**
 * Fills in maps and arrays that an older or hand-authored snapshot may leave
 * null, so the reducer never writes into a missing container and the serialised
 * form stays free of nulls. Mirror of domain.Normalize.
 */
export function normalizeState(state: RoomState): RoomState {
  state.roster ??= {}
  state.player_order ??= []
  state.evening_ledger ??= {}
  state.completed_games ??= []
  state.lww ??= {}
  for (const game of state.completed_games) {
    game.winners ??= []
    game.final_scores ??= {}
  }
  const active = state.active_game
  if (active) {
    active.config ??= {}
    active.participants ??= []
    active.rounds ??= []
    active.counters ??= {}
    active.categories ??= {}
    for (const rd of active.rounds) {
      rd.cards ??= null
      rd.scores ??= {}
      rd.bids ??= {}
      rd.tricks ??= {}
      rd.notes ??= {}
    }
  }
  return state
}
