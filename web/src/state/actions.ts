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
  type Clock,
} from '../domain/types'
import { ENGINE_SCORING, elementById, hasElement, initialPhaseFor } from '../elements'
import { nextDealerIndex } from '../elements/dealer'
import { eliminatedByScore, eliminationWinners, outSeats } from '../elements/elimination'
import { expandWinners, perPlayerScores, teamById, teamsOf } from '../elements/teams'
import { bossSeatOf } from '../elements/tracks'
import { BUY_IN, CASH_OUT, XFER_IN, XFER_OUT, betTrack, foldTrack, parseBank, wonTrack } from '../elements/bank'
import { TABLE_CLOCK, chessSeats, clockRemaining, clockRunning, parseTimer } from '../elements/timer'
import type { BracketFormat } from '../elements/bracket'
import { own, ownNumber } from '../lib/own'
import { leaderFor } from '../elements/win'
import { GameTemplate, configDefaults, elementsFor } from '../templates'
import { colorForIndex } from '../lib/colors'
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

/**
 * The label an action carries. A team game scores into team-id cells and a boss
 * pool into a table-owned seat, so neither may print a raw id on the Undo bar.
 */
function nameOf(state: RoomState, id: string): string {
  const config = state.active_game?.config
  if (config) {
    const team = teamById(config, id)
    if (team) return team.name
    const boss = bossSeatOf(config)
    if (boss && boss.id === id) return boss.name
  }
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

/**
 * The inverse of a roster write is the previous value, and only when there was
 * one: defaulting an unknown id to `''` would undo into a blanked name rather
 * than into nothing.
 */
export function renamePlayer(state: RoomState, id: string, name: string): Action {
  const previous = state.roster[id]?.name
  const undo = previous === undefined ? null : upsert(id, { name: previous }, '', null)
  return upsert(id, { name }, `Renamed to ${name}`, undo)
}

export function setPlayerColor(state: RoomState, id: string, color: string): Action {
  const previous = state.roster[id]?.color
  const undo = previous === undefined ? null : upsert(id, { color: previous }, '', null)
  return upsert(id, { color }, 'Changed colour', undo)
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
      round_phase: initialPhaseFor(template.elements),
      started_at: new Date().toISOString(),
    },
    `Started ${template.title}`,
    null,
  )
}

/**
 * Who won, by composition. The scoring element supplies the final scores, the
 * win element ranks them under the game's declared direction and target, and the
 * elimination element overrides the podium when the game tracks life. The finish
 * event only records the answer -- crediting the evening ledger is the reducer's
 * job, in both languages.
 *
 * The scoring element stays keyed by the canonical engine, as the reducer's
 * write routing is: a team game's scores come back keyed by team because the
 * element itself aggregates, not because the template redirected the podium.
 *
 * A team game's winners are expanded to the members who won and every member
 * carries their team's total: the ledger, the finish sheet and the recap all
 * read player ids.
 */
export function gameResult(game: ActiveGame): { winners: string[]; final_scores: Record<string, number> } {
  const uses = elementsFor(game)
  const scoring = elementById(ENGINE_SCORING[game.engine])
  const final_scores = scoring?.scores?.(game) ?? {}
  const entries = Object.entries(final_scores).map(([player_id, value]) => ({ player_id, value }))
  const leader = leaderFor(entries, game.config)
  const winners = leader ? [...leader.player_ids] : []
  return {
    winners: expandWinners(game, hasElement(uses, 'elimination') ? eliminationWinners(game, winners) : winners),
    final_scores: perPlayerScores(game.config, final_scores),
  }
}

export function finishGame(game: ActiveGame, override?: Partial<ReturnType<typeof gameResult>>): Action {
  const result = { ...gameResult(game), ...override }
  return action(
    EventTypes.GameFinished,
    {
      game_id: game.game_id,
      winners: result.winners,
      final_scores: result.final_scores,
      // The composition is archived with the game, so a rotating partnership can
      // be read back after the config is gone. Empty for a solo game.
      teams: teamsOf(game.config),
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
    if (previous !== null) {
      // The inverse must name the same round the forward write did, or undoing a
      // card count lands on whatever round is current by the time it is applied.
      if (fields.round !== undefined) inverse.round = fields.round
      inverse.cards = previous
    }
  }
  const undo = Object.keys(inverse).length > 0 ? action(EventTypes.RoundStateSet, inverse, '', null) : null
  return action(EventTypes.RoundStateSet, { ...fields }, label, undo)
}

export function setPhase(game: ActiveGame, phase: RoundPhase): Action {
  return roundState(game, { round_phase: phase }, phase === Phases.Bidding ? 'Back to bidding' : 'Tricks')
}

/**
 * Seats the chip passes over. A life game eliminates by its own thresholds; a
 * scoring game only when it declared `eliminate_at`, and then by the same totals
 * the finish ranks -- so the rotation and the podium cannot disagree about who
 * is out. A game that composed no elimination element skips nobody.
 */
function dealerSkips(game: ActiveGame): ReadonlySet<string> {
  if (!hasElement(elementsFor(game), 'elimination')) return new Set()
  if (game.engine === Engines.LiveCounter) return outSeats(game)
  const scoring = elementById(ENGINE_SCORING[game.engine])
  const scores = scoring?.scores?.(game) ?? {}
  const out = eliminatedByScore(
    Object.entries(scores).map(([player_id, value]) => ({ player_id, value })),
    game.config,
  )
  // A team game eliminates the partnership, so every member sits out the deal.
  // expandWinners passes a player id through unchanged.
  return new Set(expandWinners(game, [...out]))
}

export function nextRound(game: ActiveGame): Action {
  const uses = elementsFor(game)
  const fields: Record<string, unknown> = { current_round: game.current_round + 1 }
  // A wagering round re-opens bidding and a rotating game passes the chip. Both
  // come from the composition, so a game gets them by declaring the elements.
  if (hasElement(uses, 'wagering')) fields.round_phase = initialPhaseFor(uses)
  if (hasElement(uses, 'dealer')) fields.dealer_index = nextDealerIndex(game, dealerSkips(game))
  return roundState(game, fields, `Round ${game.current_round + 1}`)
}

export function previousRound(game: ActiveGame): Action {
  return roundState(game, { current_round: Math.max(1, game.current_round - 1) }, 'Previous round')
}

/** Jumping the round pointer is how a table fixes an earlier round. */
export function goToRound(game: ActiveGame, round: number): Action {
  // The only entry point that takes a round from outside the state, so it is the
  // only one that can put a negative or fractional pointer in the log. Non-finite
  // input clamps instead of flowing through: Math.trunc(NaN) and Math.max(1, NaN)
  // both stay NaN, and the log is append-only -- a poisoned pointer is permanent.
  const target = Number.isFinite(round) ? Math.max(1, Math.trunc(round)) : 1
  return roundState(game, { current_round: target }, `Round ${target}`)
}

export function rotateDealer(game: ActiveGame): Action {
  return roundState(game, { dealer_index: nextDealerIndex(game, dealerSkips(game)) }, 'Dealer passed')
}

export function setCards(game: ActiveGame, cards: number): Action {
  // A round cannot hold a negative or fractional number of cards. The ceiling is
  // the template's business and the entry sheet clamps to it. Non-finite input
  // clamps to 0 instead of flowing through: Math.trunc(Infinity) is Infinity and
  // Math.max(0, Infinity) does not rescue it -- the log is append-only.
  const count = Number.isFinite(cards) ? Math.max(0, Math.trunc(cards)) : 0
  return roundState(game, { cards: count, round: game.current_round }, `${count} cards`)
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
  const label = bid === null ? 'Cleared bid' : `${nameOf(state, playerID)} bid ${bid}`
  return roundField(game, playerID, 'bid', bid, previous, label)
}

export function setTricks(state: RoomState, game: ActiveGame, playerID: string, tricks: number | null): Action {
  const previous = game.rounds.find((r) => r.round === game.current_round)?.tricks[playerID] ?? null
  const label = tricks === null ? 'Cleared tricks' : `${nameOf(state, playerID)} took ${tricks}`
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
 * A score write plus its inverse: the same payload with one number put back.
 *
 * The two payload shapes are deliberate and must not be merged -- the reducer
 * routes by engine, not by payload key, so a round-cell write carries `round`
 * while a track write carries `track` and no round (applyScoreWrite falls back
 * to current_round, which the track engines ignore).
 */
function scoreWrite(
  type: EventType,
  payload: Record<string, unknown>,
  field: 'delta' | 'value',
  undoTo: number,
  label: string,
): Action {
  return action(type, payload, label, action(type, { ...payload, [field]: undoTo }, '', null))
}

/**
 * Adds to a round's score, which is how a delta-entry ledger is filled in. The
 * inverse is the opposite delta, so a burst of mis-taps unwinds one tap at a
 * time exactly as it was entered.
 */
export function bumpCell(state: RoomState, playerID: string, round: number, delta: number): Action {
  return scoreWrite(
    EventTypes.ScoreDelta,
    { round, player_id: playerID, delta },
    'delta',
    -delta,
    `${nameOf(state, playerID)} ${formatDelta(delta)}`,
  )
}

/**
 * Direct entry. There is no "unset" for a score cell in the canonical model, so
 * undo restores the previous number -- which is 0 for a cell nobody had typed
 * into yet, and prints as 0 rather than blank.
 */
export function setCell(state: RoomState, game: ActiveGame, playerID: string, round: number, value: number): Action {
  const previous = game.rounds.find((r) => r.round === round)?.scores[playerID] ?? 0
  return scoreWrite(
    EventTypes.ScoreSet,
    { round, player_id: playerID, value },
    'value',
    previous,
    `${nameOf(state, playerID)} round ${round}`,
  )
}

/**
 * One entry point for both track-shaped engines: the reducer routes by engine,
 * so a Commander life total and a Wingspan egg count are the same wire event.
 */
export function bumpTrack(state: RoomState, playerID: string, track: string, delta: number): Action {
  return scoreWrite(
    EventTypes.ScoreDelta,
    { player_id: playerID, track, delta },
    'delta',
    -delta,
    `${nameOf(state, playerID)} ${track} ${formatDelta(delta)}`,
  )
}

export function setTrack(state: RoomState, game: ActiveGame, playerID: string, track: string, value: number): Action {
  const table = ENGINE_SCORING[game.engine] === 'categories' ? game.categories : game.counters
  const previous = table[playerID]?.[track] ?? 0
  return scoreWrite(
    EventTypes.ScoreSet,
    { player_id: playerID, track, value },
    'value',
    previous,
    `${nameOf(state, playerID)} ${track}`,
  )
}

// --- clocks ---------------------------------------------------------------

/** The reducer's bound on a clock's remaining time; a press must not exceed it. */
const MAX_CLOCK_MS = 86_400_000

/**
 * A clock write is a whole snapshot, last-write-wins per seat. The undo restores
 * the previous snapshot; arming a clock that did not exist has no undo, because
 * there is no "absent" write to send back.
 */
function clockWrite(game: ActiveGame, seat: string, next: Clock, label: string): Action {
  const previous = own(game.clocks, seat)
  const undo = previous
    ? action(EventTypes.ClockSet, { player_id: seat, ...previous }, '', null)
    : null
  return action(EventTypes.ClockSet, { player_id: seat, ...next }, label, undo)
}

/** Arm every clock the composition asked for, stopped and full. */
export function armClocks(game: ActiveGame): Action[] {
  const config = parseTimer(game.config)
  const out: Action[] = []
  if (config.chess_clock) {
    for (const seat of chessSeats(game)) {
      out.push(
        clockWrite(
          game,
          seat,
          { remaining_ms: config.turn_seconds * 1000, started_at: 0, increment_ms: config.increment_seconds * 1000 },
          'Clocks armed',
        ),
      )
    }
  }
  if (config.round_seconds > 0) {
    out.push(
      clockWrite(
        game,
        TABLE_CLOCK,
        { remaining_ms: config.round_seconds * 1000, started_at: 0, increment_ms: 0 },
        'Round timer armed',
      ),
    )
  }
  return out
}

/**
 * A press on a *running* clock freezes it at the local now, adds the increment
 * and starts the other seat -- two writes, appended together, so the turn passes
 * as one outbox batch. A press on a stopped clock starts that seat instead:
 * otherwise the first tap of a game would burn the opponent's time, which is the
 * opposite of what the button offers.
 */
export function pressClock(game: ActiveGame, seat: string, now: number): Action[] {
  const config = parseTimer(game.config)
  const mine = own(game.clocks, seat)
  const increment = mine?.increment_ms ?? config.increment_seconds * 1000
  if (!clockRunning(mine)) {
    return [
      clockWrite(
        game,
        seat,
        {
          remaining_ms: mine ? clockRemaining(mine, now) : config.turn_seconds * 1000,
          started_at: now,
          increment_ms: increment,
        },
        'Clock started',
      ),
    ]
  }
  const other = chessSeats(game).find((id) => id !== seat)
  const remaining = Math.min(MAX_CLOCK_MS, clockRemaining(mine, now) + increment)
  const out = [clockWrite(game, seat, { remaining_ms: remaining, started_at: 0, increment_ms: increment }, 'Clock pressed')]
  if (other !== undefined) {
    const theirs = own(game.clocks, other)
    out.push(
      clockWrite(
        game,
        other,
        {
          remaining_ms: theirs ? clockRemaining(theirs, now) : config.turn_seconds * 1000,
          started_at: now,
          increment_ms: theirs?.increment_ms ?? config.increment_seconds * 1000,
        },
        'Turn passed',
      ),
    )
  }
  return out
}

/** Start (or resume) one seat's clock without passing the turn. */
export function startClock(game: ActiveGame, seat: string, now: number): Action {
  const config = parseTimer(game.config)
  const clock = own(game.clocks, seat)
  return clockWrite(
    game,
    seat,
    {
      remaining_ms: clock ? clockRemaining(clock, now) : config.turn_seconds * 1000,
      started_at: now,
      increment_ms: clock?.increment_ms ?? config.increment_seconds * 1000,
    },
    'Clock started',
  )
}

export function pauseClock(game: ActiveGame, seat: string, now: number): Action {
  const clock = own(game.clocks, seat)
  const config = parseTimer(game.config)
  return clockWrite(
    game,
    seat,
    {
      remaining_ms: clock ? clockRemaining(clock, now) : config.turn_seconds * 1000,
      started_at: 0,
      increment_ms: clock?.increment_ms ?? config.increment_seconds * 1000,
    },
    'Clock paused',
  )
}

export function startTableTimer(game: ActiveGame, now: number): Action {
  const config = parseTimer(game.config)
  const clock = own(game.clocks, TABLE_CLOCK)
  return clockWrite(
    game,
    TABLE_CLOCK,
    {
      remaining_ms: clock && clock.remaining_ms > 0 ? clockRemaining(clock, now) : config.round_seconds * 1000,
      started_at: now,
      increment_ms: 0,
    },
    'Round timer started',
  )
}

export function resetTableTimer(game: ActiveGame): Action {
  const config = parseTimer(game.config)
  return clockWrite(
    game,
    TABLE_CLOCK,
    { remaining_ms: config.round_seconds * 1000, started_at: 0, increment_ms: 0 },
    'Round timer reset',
  )
}

/**
 * The first-player picker. The picking peer rolls and emits the result as an
 * event, so every phone agrees on the same seat -- nobody rolls locally.
 */
export function pickFirstPlayer(game: ActiveGame): Action {
  const seats = game.participants.length
  // A started game always has seats; if one somehow does not, write the pointer
  // it already has. An empty payload would clear the undo stack while changing
  // nothing, and the bar would then offer to undo a pick that never happened.
  if (seats === 0) return roundState(game, { dealer_index: game.dealer_index }, 'No seats to pick from')
  const index = Math.floor(Math.random() * seats)
  return roundState(game, { dealer_index: index }, 'First player picked')
}

// --- brackets -------------------------------------------------------------

/**
 * A tournament declaration and its results are structural: they change what the
 * room is playing, not a score, so they clear the undo stack like a new game.
 * The draw itself is derived -- see elements/bracket.ts.
 */
export function setBracket(format: BracketFormat, players: string[], rounds: number): Action {
  return action(EventTypes.BracketSet, { format, players, rounds }, 'Tournament drawn', null)
}

export function recordMatchResult(matchId: string, winner: string): Action {
  return action(EventTypes.BracketResult, { match_id: matchId, winner }, 'Result recorded', null)
}

// --- presets --------------------------------------------------------------

/**
 * Saving a preset is structural: it changes what the room offers, not the game
 * on the table, so it clears the undo stack like a new game does. The config is
 * stored opaquely -- every rule in it is derived, on every peer.
 */
export function savePreset(name: string, engine: string, config: Record<string, unknown>): Action {
  return action(EventTypes.PresetUpsert, { name, engine, config }, `Saved ${name}`, null)
}

export function deletePreset(name: string): Action {
  return action(EventTypes.PresetDelete, { name }, `Deleted ${name}`, null)
}

// --- bank -----------------------------------------------------------------

/**
 * Every bank write is an existing score event on a named track, so undo, offline
 * coalescing and the outbox work unchanged. A hand is the game's current round;
 * advancing it is nextRound, which also passes the deal.
 *
 * A transfer is two events, one per side. They are appended together and flush in
 * order, and the outbox persists each, so a crash between them replays both. The
 * window where one side has landed and the other has not is visible only on the
 * peer that is mid-flush.
 */
export function buyIn(state: RoomState, playerID: string, amount: number): Action {
  return scoreWrite(
    EventTypes.ScoreDelta,
    { player_id: playerID, track: BUY_IN, delta: amount },
    'delta',
    -amount,
    `${nameOf(state, playerID)} bought in ${amount}`,
  )
}

export function cashOut(state: RoomState, playerID: string, amount: number): Action {
  return scoreWrite(
    EventTypes.ScoreDelta,
    { player_id: playerID, track: CASH_OUT, delta: amount },
    'delta',
    -amount,
    `${nameOf(state, playerID)} cashed out ${amount}`,
  )
}

export function bet(state: RoomState, game: ActiveGame, playerID: string, amount: number): Action {
  return scoreWrite(
    EventTypes.ScoreDelta,
    { player_id: playerID, track: betTrack(game.current_round), delta: amount },
    'delta',
    -amount,
    `${nameOf(state, playerID)} bet ${amount}`,
  )
}

export function fold(state: RoomState, game: ActiveGame, playerID: string): Action {
  const track = foldTrack(game.current_round)
  const previous = game.counters[playerID]?.[track] ?? 0
  return scoreWrite(
    EventTypes.ScoreSet,
    { player_id: playerID, track, value: 1 },
    'value',
    previous,
    `${nameOf(state, playerID)} folded`,
  )
}

/** Awarding a pot is one event per winner, so a split is undoable slice by slice. */
export function awardPot(state: RoomState, hand: number, awards: { player_id: string; amount: number }[]): Action[] {
  return awards
    .filter((award) => award.amount !== 0)
    .map((award) =>
      scoreWrite(
        EventTypes.ScoreDelta,
        { player_id: award.player_id, track: wonTrack(hand), delta: award.amount },
        'delta',
        -award.amount,
        `Pot ${award.amount} to ${nameOf(state, award.player_id)}`,
      ),
    )
}

export function transfer(state: RoomState, from: string, to: string, amount: number): Action[] {
  return [
    scoreWrite(
      EventTypes.ScoreDelta,
      { player_id: from, track: XFER_OUT, delta: amount },
      'delta',
      -amount,
      `${nameOf(state, from)} paid ${nameOf(state, to)} ${amount}`,
    ),
    scoreWrite(
      EventTypes.ScoreDelta,
      { player_id: to, track: XFER_IN, delta: amount },
      'delta',
      -amount,
      `${nameOf(state, to)} received ${amount}`,
    ),
  ]
}

/**
 * One tap posts the blinds. The picker peer emits the events so every phone
 * agrees -- nobody rolls locally.
 *
 * Idempotent per hand: once any seat has contributed to this hand the blinds are
 * already posted, and a second tap must not double them. The board disables the
 * button on the same condition; this guard is what makes a stale or racing tap
 * harmless rather than relying on the UI alone.
 */
export function postBlinds(state: RoomState, game: ActiveGame): Action[] {
  const config = parseBank(game.config)
  const seats = game.participants
  if (seats.length < 2) return []
  const betKey = betTrack(game.current_round)
  if (seats.some((id) => (ownNumber(game.counters[id] ?? {}, betKey) ?? 0) > 0)) return []
  const at = (offset: number) => seats[(((game.dealer_index + offset) % seats.length) + seats.length) % seats.length]
  // Heads-up the dealer posts the small blind and acts first before the flop;
  // with three or more seats the blinds are the two seats left of the dealer.
  const headsUp = seats.length === 2
  const small = at(headsUp ? 0 : 1)
  const big = at(headsUp ? 1 : 2)
  const out: Action[] = []
  if (config.ante > 0) {
    for (const seat of seats) out.push(bet(state, game, seat, config.ante))
  }
  if (config.small_blind > 0 && small !== undefined) out.push(bet(state, game, small, config.small_blind))
  if (config.big_blind > 0 && big !== undefined) out.push(bet(state, game, big, config.big_blind))
  return out
}
