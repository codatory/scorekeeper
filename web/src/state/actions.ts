// Action builders: the only place the UI turns an intent into a ScoreEvent.
//
// Every action carries its own inverse, which is what makes the Undo bar a
// compensating event rather than a rewind -- the log is append-only, so undoing
// a mis-tap means writing the opposite change with a fresh, later event_id. That
// fresh id is assigned at dispatch time (see `toEvent`), which is also why the
// inverse wins last-write-wins against the mistake it is correcting.
//
// An action with `undo: null` is structural: a new game, a finished game, a new
// player. Those clear the undo stack, because stepping back past them would
// describe a table that no longer exists.

import {
  ActiveGame,
  Engines,
  EventType,
  EventTypes,
  Phases,
  RoundPhase,
  RoomState,
  ScoreEvent,
} from '../domain/types'
import { categoryTallyView, liveCounterView, roundLedgerView } from '../domain/derive'
import { ohHellStandings, parseOhHellConfig, pickLeader } from '../domain/ohhell'
import { GameTemplate, colorForIndex, configDefaults } from '../templates'
import { formatDelta } from '../lib/format'
import { ulid } from '../sync/ulid'

export interface Action {
  type: EventType
  payload: Record<string, unknown>
  /** Shown on the Undo bar, e.g. "Ana +1". */
  label: string
  undo: Action | null
}

/** Stamps an action as a local event; seq 0 marks it as unconfirmed. */
export function toEvent(roomCode: string, actorId: string, action: Action): ScoreEvent {
  return {
    event_id: ulid(),
    room_code: roomCode,
    seq: 0,
    actor_id: actorId,
    type: action.type,
    payload: action.payload,
  }
}

function action(type: EventType, payload: Record<string, unknown>, label: string, undo: Action | null): Action {
  return { type, payload, label, undo }
}

function upsert(id: string, fields: Record<string, unknown>, label: string, undo: Action | null): Action {
  return action(EventTypes.PlayerUpsert, { player: { id, ...fields } }, label, undo)
}

function nameOf(state: RoomState, id: string): string {
  return state.roster[id]?.name || id
}

function newPlayerId(): string {
  return `p_${ulid().slice(-10).toLowerCase()}`
}

// --- roster ---------------------------------------------------------------

export function addPlayer(state: RoomState, name: string, color?: string): Action {
  const id = newPlayerId()
  const token = color ?? colorForIndex(state.player_order.length)
  return upsert(id, { name, color: token, active: true }, `Added ${name}`, null)
}

export function renamePlayer(state: RoomState, id: string, name: string): Action {
  const previous = state.roster[id]?.name ?? ''
  return upsert(id, { name }, `Renamed to ${name}`, upsert(id, { name: previous }, '', null))
}

export function setPlayerColor(state: RoomState, id: string, color: string): Action {
  const previous = state.roster[id]?.color ?? ''
  return upsert(id, { color }, 'Changed colour', upsert(id, { color: previous }, '', null))
}

/** A removed player keeps their evening ledger, so removal only deactivates. */
export function setPlayerActive(state: RoomState, id: string, active: boolean): Action {
  const previous = state.roster[id]?.active ?? true
  const label = `${active ? 'Returned' : 'Removed'} ${nameOf(state, id)}`
  return upsert(id, { active }, label, upsert(id, { active: previous }, '', null))
}

// --- games ----------------------------------------------------------------

export function startGame(
  state: RoomState,
  template: GameTemplate,
  participants: string[],
  config?: Record<string, unknown>,
): Action {
  // An empty selection means "everyone at the table", which is what a host who
  // taps Start without ticking boxes expects.
  const players =
    participants.length > 0
      ? [...participants]
      : state.player_order.filter((id) => state.roster[id]?.active !== false)
  return action(
    EventTypes.GameStarted,
    {
      game_id: `g_${ulid().toLowerCase()}`,
      template_id: template.id,
      engine: template.engine,
      title: template.title,
      config: config ?? configDefaults(template, players.length),
      participants: players,
      dealer_index: 0,
      current_round: 1,
      round_phase: template.engine === Engines.BidAndTrick ? Phases.Bidding : Phases.Scoring,
      started_at: new Date().toISOString(),
    },
    `Started ${template.title}`,
    null,
  )
}

/**
 * Who won, by engine. The derived selectors already know each engine's win rule,
 * so the finish event only records the answer -- crediting the evening ledger is
 * the reducer's job, in both languages.
 */
export function gameResult(game: ActiveGame): { winners: string[]; final_scores: Record<string, number> } {
  const finalScores: Record<string, number> = {}
  let winners: string[] = []

  switch (game.engine) {
    case Engines.BidAndTrick: {
      const standings = ohHellStandings(game, parseOhHellConfig(game.config))
      for (const row of standings) finalScores[row.player_id] = row.total
      winners = leaders(standings.map((row) => ({ player_id: row.player_id, value: row.total })))
      break
    }
    case Engines.LiveCounter: {
      const view = liveCounterView(game)
      const track = (row: (typeof view.rows)[number], name: string) =>
        row.tracks.find((t) => t.name === name)?.value ?? 0
      for (const row of view.rows) finalScores[row.player_id] = track(row, 'life')
      // In a life game the survivors win; if everyone is out, whoever lasted
      // with the most life did the least dying.
      const alive = view.rows.filter((row) => track(row, 'life') > 0 && track(row, 'poison') < 10)
      winners =
        alive.length > 0 && alive.length < view.rows.length
          ? alive.map((row) => row.player_id)
          : leaders(view.rows.map((row) => ({ player_id: row.player_id, value: finalScores[row.player_id] ?? 0 })))
      break
    }
    case Engines.CategoryTally: {
      const view = categoryTallyView(game)
      for (const row of view.rows) finalScores[row.player_id] = row.total
      winners = leaders(view.rows.map((row) => ({ player_id: row.player_id, value: row.total })))
      break
    }
    default: {
      const view = roundLedgerView(game)
      for (const row of view.rows) finalScores[row.player_id] = row.total
      winners = view.leader ? [...view.leader.player_ids] : []
      break
    }
  }
  return { winners, final_scores: finalScores }
}

function leaders(entries: { player_id: string; value: number }[]): string[] {
  const leader = pickLeader(entries)
  return leader ? [...leader.player_ids] : []
}

export function finishGame(game: ActiveGame, override?: Partial<ReturnType<typeof gameResult>>): Action {
  const result = { ...gameResult(game), ...override }
  return action(
    EventTypes.GameFinished,
    {
      game_id: game.game_id,
      winners: result.winners,
      final_scores: result.final_scores,
      finished_at: new Date().toISOString(),
    },
    `Finished ${game.title || game.template_id}`,
    null,
  )
}

// --- round pointer --------------------------------------------------------

/**
 * Round pointers move together in one event: a wagering round that advanced
 * without re-opening bidding, or without passing the chip, is a different game.
 */
function roundState(game: ActiveGame, fields: Record<string, unknown>, label: string): Action {
  const inverse: Record<string, unknown> = {}
  if (fields.current_round !== undefined) inverse.current_round = game.current_round
  if (fields.round_phase !== undefined) inverse.round_phase = game.round_phase
  if (fields.dealer_index !== undefined) inverse.dealer_index = game.dealer_index
  if (fields.cards !== undefined) {
    const previous = game.rounds.find((r) => r.round === game.current_round)?.cards ?? null
    // There is no unset for a round's card count in the canonical model, so a
    // round that had none cannot be stepped back to having none.
    if (previous != null) inverse.cards = previous
  }
  const undo = Object.keys(inverse).length > 0 ? action(EventTypes.RoundStateSet, inverse, '', null) : null
  return action(EventTypes.RoundStateSet, { ...fields }, label, undo)
}

export function setPhase(game: ActiveGame, phase: RoundPhase): Action {
  return roundState(game, { round_phase: phase }, phase === Phases.Bidding ? 'Back to bidding' : 'Tricks')
}

export function nextRound(game: ActiveGame): Action {
  const fields: Record<string, unknown> = { current_round: game.current_round + 1 }
  if (game.engine === Engines.BidAndTrick) {
    fields.round_phase = Phases.Bidding
    fields.dealer_index = (game.dealer_index + 1) % Math.max(1, game.participants.length)
  }
  return roundState(game, fields, `Round ${game.current_round + 1}`)
}

export function previousRound(game: ActiveGame): Action {
  return roundState(game, { current_round: Math.max(1, game.current_round - 1) }, 'Previous round')
}

/** Jumping the round pointer is how a table fixes an earlier round. */
export function goToRound(game: ActiveGame, round: number): Action {
  return roundState(game, { current_round: round }, `Round ${round}`)
}

export function rotateDealer(game: ActiveGame): Action {
  const count = Math.max(1, game.participants.length)
  return roundState(game, { dealer_index: (game.dealer_index + 1) % count }, 'Dealer passed')
}

export function setCards(game: ActiveGame, cards: number): Action {
  return roundState(game, { cards, round: game.current_round }, `${cards} cards`)
}

// --- bids, tricks, notes --------------------------------------------------

function roundField(
  game: ActiveGame,
  playerID: string,
  field: 'bid' | 'tricks' | 'note',
  value: number | string | null,
  previous: number | string | null,
  label: string,
): Action {
  const undo = action(
    EventTypes.RoundFieldSet,
    { round: game.current_round, player_id: playerID, field, value: previous },
    '',
    null,
  )
  return action(
    EventTypes.RoundFieldSet,
    { round: game.current_round, player_id: playerID, field, value },
    label,
    undo,
  )
}

export function setBid(state: RoomState, game: ActiveGame, playerID: string, bid: number | null): Action {
  const previous = game.rounds.find((r) => r.round === game.current_round)?.bids[playerID] ?? null
  const label = bid == null ? 'Cleared bid' : `${nameOf(state, playerID)} bid ${bid}`
  return roundField(game, playerID, 'bid', bid, previous, label)
}

export function setTricks(state: RoomState, game: ActiveGame, playerID: string, tricks: number | null): Action {
  const previous = game.rounds.find((r) => r.round === game.current_round)?.tricks[playerID] ?? null
  const label = tricks == null ? 'Cleared tricks' : `${nameOf(state, playerID)} took ${tricks}`
  return roundField(game, playerID, 'tricks', tricks, previous, label)
}

export function setNote(state: RoomState, game: ActiveGame, playerID: string, note: string): Action {
  // null rather than '' for "nothing here yet", so undoing a first note clears
  // the field instead of leaving an empty string behind.
  const previous = game.rounds.find((r) => r.round === game.current_round)?.notes[playerID] ?? null
  return roundField(game, playerID, 'note', note, previous, `Note for ${nameOf(state, playerID)}`)
}

// --- scores, counters, categories -----------------------------------------

/**
 * Adds to a round's score, which is how a delta-entry ledger is filled in. The
 * inverse is the opposite delta, so a burst of mis-taps unwinds one tap at a
 * time exactly as it was entered.
 */
export function bumpCell(state: RoomState, playerID: string, round: number, delta: number): Action {
  const payload = { round, player_id: playerID, delta }
  return action(
    EventTypes.ScoreDelta,
    payload,
    `${nameOf(state, playerID)} ${formatDelta(delta)}`,
    action(EventTypes.ScoreDelta, { ...payload, delta: -delta }, '', null),
  )
}

/**
 * Direct entry. There is no "unset" for a score cell in the canonical model, so
 * undo restores the previous number -- which is 0 for a cell nobody had typed
 * into yet, and prints as 0 rather than blank.
 */
export function setCell(state: RoomState, game: ActiveGame, playerID: string, round: number, value: number): Action {
  const previous = game.rounds.find((r) => r.round === round)?.scores[playerID] ?? 0
  const payload = { round, player_id: playerID, value }
  return action(
    EventTypes.ScoreSet,
    payload,
    `${nameOf(state, playerID)} round ${round}`,
    action(EventTypes.ScoreSet, { ...payload, value: previous }, '', null),
  )
}

/**
 * One entry point for both track-shaped engines: the reducer routes by engine,
 * so a Commander life total and a Wingspan egg count are the same wire event.
 */
export function bumpTrack(state: RoomState, playerID: string, track: string, delta: number): Action {
  const payload = { player_id: playerID, track, delta }
  return action(
    EventTypes.ScoreDelta,
    payload,
    `${nameOf(state, playerID)} ${track} ${formatDelta(delta)}`,
    action(EventTypes.ScoreDelta, { ...payload, delta: -delta }, '', null),
  )
}

export function setTrack(state: RoomState, game: ActiveGame, playerID: string, track: string, value: number): Action {
  const table = game.engine === Engines.CategoryTally ? game.categories : game.counters
  const previous = table[playerID]?.[track] ?? 0
  const payload = { player_id: playerID, track, value }
  return action(
    EventTypes.ScoreSet,
    payload,
    `${nameOf(state, playerID)} ${track}`,
    action(EventTypes.ScoreSet, { ...payload, value: previous }, '', null),
  )
}
