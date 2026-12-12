// Canonical fold order and state cloning. Mirror of SortEvents/Fold in
// internal/domain/event.go.

import { applyEvent } from './reduce'
import { RoomState, ScoreEvent, newEveningStats, newRoundData } from './types'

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

/**
 * Folds a batch of events into `state`, in place, and returns the same object
 * -- a mirror of Go's Fold, which also mutates. Callers that need the original
 * preserved must fold into a clone (sync.ts does, with `fold(cloneState(...))`),
 * and a throw part-way through the batch leaves the state partially applied,
 * so never hand `state` to two folds at once.
 */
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
 * form stays free of nulls. Mirror of domain.Normalize -- including its repairs
 * one level down: Go's Normalize replaces nil entries inside the containers, so
 * this must replace them the same way (down to the fabricated round number) or
 * the two reducers diverge on the same snapshot.
 */
export function normalizeState(state: RoomState): RoomState {
  state.roster ??= {}
  state.player_order ??= []
  state.evening_ledger ??= {}
  state.completed_games ??= []
  state.presets ??= {}
  for (const [name, preset] of Object.entries(state.presets)) {
    if (preset == null) {
      // Go drops a nil entry rather than materialising a phantom preset.
      delete state.presets[name]
      continue
    }
    preset.config ??= {}
    preset.name ??= ''
    preset.engine ??= ''
  }
  state.lww ??= {}
  if (state.bracket != null) {
    state.bracket.players ??= []
    state.bracket.results ??= {}
  }
  for (const [id, pl] of Object.entries(state.roster)) {
    if (pl == null) {
      // applyPlayerUpsert reads fields straight off the map value. Go files the
      // repaired player under the zero Player shape (active false).
      state.roster[id] = { id, name: '', color: '', active: false }
    }
  }
  for (const [id, stats] of Object.entries(state.evening_ledger)) {
    if (stats == null) state.evening_ledger[id] = newEveningStats()
  }
  for (let i = 0; i < state.completed_games.length; i++) {
    let game = state.completed_games[i]
    if (game == null) {
      game = { game_id: '', template_id: '', engine: '', title: '', winners: [], final_scores: {}, finished_at: '', teams: [] }
      state.completed_games[i] = game
    }
    game.winners ??= []
    game.final_scores ??= {}
    game.teams ??= []
    // Go decodes an absent string field to "" and always emits the key, so a
    // snapshot written before a field existed must be backfilled here or the two
    // canonical forms drift (missing key vs ""). Consumers read engine to decide
    // whether a finished game settles chips.
    game.game_id ??= ''
    game.template_id ??= ''
    game.engine ??= ''
    game.title ??= ''
    game.finished_at ??= ''
    for (let t = 0; t < game.teams.length; t++) {
      // Go decodes a null entry into the zero Team value; mirror the repair so
      // the two canonical forms stay identical.
      const team = game.teams[t] ?? { id: '', name: '', color: '', members: [] }
      team.members ??= []
      team.id ??= ''
      team.name ??= ''
      team.color ??= ''
      game.teams[t] = team
    }
  }
  const active = state.active_game
  if (active) {
    active.config ??= {}
    active.participants ??= []
    active.rounds ??= []
    active.counters ??= {}
    active.categories ??= {}
    for (const [player, tracks] of Object.entries(active.counters)) {
      if (tracks == null) active.counters[player] = {}
    }
    for (const [player, cats] of Object.entries(active.categories)) {
      if (cats == null) active.categories[player] = {}
    }
    active.clocks ??= {}
    for (const [seat, clock] of Object.entries(active.clocks)) {
      if (clock == null) active.clocks[seat] = { remaining_ms: 0, started_at: 0, increment_ms: 0 }
    }
    for (let i = 0; i < active.rounds.length; i++) {
      let rd = active.rounds[i]
      if (rd == null) {
        // ensureRound compares rd.round on every element, so a null in this
        // slice panics the first fold that touches the game. Go fabricates the
        // index+1 round here; mirror it exactly or the canonical states diverge.
        rd = newRoundData(i + 1)
        active.rounds[i] = rd
      }
      // Not a no-op: a snapshot written before `cards` was typed number|null
      // can carry undefined, and JSON round-trips preserve the difference. Go
      // needs no equivalent (*int has no undefined), so this stays here alone.
      rd.cards ??= null
      rd.scores ??= {}
      rd.bids ??= {}
      rd.tricks ??= {}
      rd.notes ??= {}
    }
  }
  return state
}
