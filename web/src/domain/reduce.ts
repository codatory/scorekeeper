// Canonical reducer. Mirror of internal/domain/reduce.go -- keep the two in
// step, including the order of LWW field paths and the no-op cases.

import {
  ActiveGame,
  Bracket,
  CompletedGame,
  EngineKind,
  Engines,
  EveningStats,
  EventTypes,
  Phases,
  Player,
  RoomState,
  RoundData,
  RoundPhase,
  ScoreEvent,
  Team,
  newEveningStats,
  newRoundData,
} from './types'

interface PlayerUpsertPayload {
  player?: {
    id?: string
    name?: string | null
    color?: string | null
    active?: boolean | null
  }
}

interface GameStartedPayload {
  game_id?: string
  template_id?: string
  engine?: string
  title?: string
  config?: Record<string, unknown> | null
  participants?: string[] | null
  dealer_index?: number | null
  current_round?: number | null
  round_phase?: RoundPhase | null
  started_at?: string
}

interface ScoreWritePayload {
  round?: number | null
  player_id: string
  track?: string | null
  delta?: number
  value?: number
}

interface RoundFieldSetPayload {
  round?: number | null
  player_id: string
  field: string
  value?: unknown
}

interface RoundStateSetPayload {
  current_round?: number | null
  round_phase?: RoundPhase | null
  dealer_index?: number | null
  cards?: number | null
  round?: number | null
}

interface GameFinishedPayload {
  game_id?: string
  winners?: string[] | null
  final_scores?: Record<string, number> | null
  finished_at?: string
  /** Untyped on purpose: the archive is validated shape-by-shape, as Go decodes it. */
  teams?: unknown
}

interface PresetUpsertPayload {
  name?: string
  engine?: string
  config?: unknown
}

interface PresetDeletePayload {
  name?: string
}

interface ClockSetPayload {
  player_id?: string
  remaining_ms?: unknown
  started_at?: unknown
  increment_ms?: unknown
}

interface BracketSetPayload {
  format?: string
  players?: unknown
  rounds?: unknown
}

interface BracketResultPayload {
  match_id?: string
  winner?: string
}

/**
 * Largest bid/trick value both a JS number and a Go int hold exactly. Mirrors the
 * math.MaxInt32 bound in reduce.go: it is a representability limit, not a game
 * rule -- a template's real trick limit lives in its config and is not enforced.
 */
const MAX_CELL_INT = 2_147_483_647

/** Round indices are 1-based integers, but the wire is untyped, so check both. */
function isPositiveInt(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1
}

/**
 * Names that resolve to members of Object.prototype. This mirror keys plain
 * objects by these ids, where a lookup returns a truthy inherited member and
 * a write lands on the prototype -- poisoning every object in the app. The Go
 * reducer is immune by construction, but both sides must accept exactly the
 * same events, so both refuse them (testdata/fixtures pins the set).
 */
const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
])

/**
 * The one definition of an unusable entity key, shared with the setup and import
 * paths so they refuse exactly what the reducer refuses.
 */
export const forbiddenKey = (key: string): boolean =>
  // ':' separates the components of every LWW key path; an id carrying one can
  // make two different logical fields claim the same slot and silently drop a
  // legitimate write.
  FORBIDDEN_KEYS.has(key) || key.includes(':')

/** Player ids must be non-empty and never an Object.prototype member name. */
const validEntityKey = (key: string): boolean => key !== '' && !forbiddenKey(key)

/**
 * Reserves a field for eventID and reports whether the caller may write it.
 * ULIDs sort by creation time, so the larger id is the later intent and a
 * late-arriving older event can never resurrect a superseded value.
 */
function claimLWW(state: RoomState, path: string, eventID: string): boolean {
  const prev = state.lww[path]
  if (prev !== undefined && prev >= eventID) return false
  state.lww[path] = eventID
  return true
}

/**
 * Folds a single event into state. Purely structural: sums, assignments, roster
 * growth, archiving -- never a scoring formula.
 *
 * Every branch validates its payload before it touches state, so a throw means
 * the event was not applied at all and no LWW slot was consumed. Atomicity
 * across a batch is the caller's: fold into a clone and keep the last good copy.
 *
 * Deduplication is the transport layer's job (the server only assigns a seq to
 * unseen event_ids; clients drop echoed ids from their outbox), so the reducer
 * stays free of an ever-growing applied-id set.
 */
export function applyEvent(state: RoomState, event: ScoreEvent): void {
  switch (event.type) {
    case EventTypes.PlayerUpsert:
      applyPlayerUpsert(state, event)
      return
    case EventTypes.GameStarted:
      applyGameStarted(state, event)
      return
    case EventTypes.ScoreDelta:
      applyScoreWrite(state, event, true)
      return
    case EventTypes.ScoreSet:
      applyScoreWrite(state, event, false)
      return
    case EventTypes.RoundFieldSet:
      applyRoundFieldSet(state, event)
      return
    case EventTypes.RoundStateSet:
      applyRoundStateSet(state, event)
      return
    case EventTypes.GameFinished:
      applyGameFinished(state, event)
      return
    case EventTypes.PresetUpsert:
      applyPresetUpsert(state, event)
      return
    case EventTypes.PresetDelete:
      applyPresetDelete(state, event)
      return
    case EventTypes.ClockSet:
      applyClockSet(state, event)
      return
    case EventTypes.BracketSet:
      applyBracketSet(state, event)
      return
    case EventTypes.BracketResult:
      applyBracketResult(state, event)
      return
    default:
      throw new Error(`domain: unknown event type: ${JSON.stringify(event.type)}`)
  }
}

function payload<T>(event: ScoreEvent): T {
  return (event.payload ?? {}) as T
}

function applyPlayerUpsert(state: RoomState, event: ScoreEvent): void {
  const p = payload<PlayerUpsertPayload>(event)
  const id = p.player?.id
  if (typeof id !== 'string' || id === '') throw new Error('domain: PLAYER_UPSERT missing player id')
  if (!validEntityKey(id)) throw new Error(`domain: PLAYER_UPSERT forbidden player id ${JSON.stringify(id)}`)

  const fields: [keyof Player, string, 'string' | 'boolean', unknown][] = [
    ['name', 'name', 'string', p.player?.name],
    ['color', 'color', 'string', p.player?.color],
    ['active', 'active', 'boolean', p.player?.active],
  ]
  // Type-check every field before touching state: Go rejects the whole payload at
  // decode time, and a throw must not leave a half-written player behind.
  for (const [, pathPart, want, value] of fields) {
    if (value === undefined || value === null) continue
    if (typeof value !== want) throw new Error(`domain: PLAYER_UPSERT ${pathPart} wants a ${want}`)
  }

  // Claims are evaluated against a temporary player first: a fully stale upsert
  // -- every field already owned by a newer event -- must not materialise a
  // phantom roster row or ledger entry.
  let player = state.roster[id]
  const temporary = player === undefined
  if (temporary) player = { id, name: '', color: '', active: true }
  let claimed = false
  for (const [key, pathPart, , value] of fields) {
    if (value === undefined || value === null) continue
    if (claimLWW(state, `player:${id}:${pathPart}`, event.event_id)) {
      // The three fields above are the only string/bool members of Player, and the
      // loop above proved each one matches its declared type.
      ;(player[key] as string | boolean) = value as string | boolean
      claimed = true
    }
  }
  if (!claimed) return
  if (temporary) {
    state.roster[id] = player
    state.player_order.push(id)
  }
  if (!state.evening_ledger[id]) state.evening_ledger[id] = newEveningStats()
}

function applyGameStarted(state: RoomState, event: ScoreEvent): void {
  const p = payload<GameStartedPayload>(event)
  const gameID = p.game_id
  if (typeof gameID !== 'string' || gameID === '') throw new Error('domain: GAME_STARTED missing game_id')
  if (forbiddenKey(gameID)) throw new Error(`domain: GAME_STARTED forbidden game_id ${JSON.stringify(gameID)}`)
  const engine = engineOrDefault(p.engine)
  // Validate before claiming the start slot: a rejected payload must not consume
  // it, or the corrected announcement that follows would be dropped. Go enforces
  // the same shapes at decode time and here.
  if (p.participants !== undefined && p.participants !== null) {
    if (!Array.isArray(p.participants) || p.participants.some((x) => typeof x !== 'string' || !validEntityKey(x))) {
      throw new Error('domain: GAME_STARTED participants must be an array of player ids')
    }
  }
  if (p.dealer_index !== undefined && p.dealer_index !== null) {
    if (
      typeof p.dealer_index !== 'number' ||
      !Number.isInteger(p.dealer_index) ||
      p.dealer_index < 0 ||
      p.dealer_index > MAX_CELL_INT
    ) {
      throw new Error(`domain: GAME_STARTED dealer_index ${JSON.stringify(p.dealer_index)} out of range`)
    }
  }
  if (p.current_round !== undefined && p.current_round !== null && !isPositiveInt(p.current_round)) {
    throw new Error(`domain: GAME_STARTED current_round ${JSON.stringify(p.current_round)} must be a positive integer`)
  }
  if (
    p.round_phase !== undefined &&
    p.round_phase !== null &&
    p.round_phase !== Phases.Bidding &&
    p.round_phase !== Phases.Scoring
  ) {
    throw new Error(`domain: GAME_STARTED unknown round_phase ${JSON.stringify(p.round_phase)}`)
  }
  if (finishedGame(state, gameID)) {
    // A reconnect re-announcing a match that already finished is a no-op, not an
    // error: finishing it a second time would double-count the ledger.
    return
  }
  // A stale announcement for a game that already lost the table must not
  // clobber the match that is actually running: an offline client flushing an
  // old outbox, or two devices announcing different matches, would otherwise
  // replace the active game and drop its in-flight rounds. The active game's
  // own start claim is the reference, so no new state field.
  const active = state.active_game
  if (active && active.game_id !== gameID) {
    const startID = state.lww[`game:${active.game_id}:start`]
    if (startID !== undefined && event.event_id < startID) return
  }
  if (!claimLWW(state, `game:${gameID}:start`, event.event_id)) return

  // A match still active when a new one starts is dropped, not archived: only
  // GAME_FINISHED touches the evening ledger, so restarting a half-played game
  // can never double-count it.
  state.active_game = {
    game_id: gameID,
    template_id: p.template_id ?? '',
    engine,
    title: p.title ?? '',
    config: p.config ?? {},
    participants: p.participants ? [...p.participants] : [],
    dealer_index: p.dealer_index ?? 0,
    current_round: p.current_round ?? 1,
    round_phase: p.round_phase ?? Phases.Bidding,
    rounds: [],
    counters: {},
    categories: {},
    clocks: {},
    started_at: p.started_at ?? '',
  }
}

function applyScoreWrite(state: RoomState, event: ScoreEvent, isDelta: boolean): void {
  const game = state.active_game
  if (!game) return
  const p = payload<ScoreWritePayload>(event)
  const playerID = p.player_id
  if (typeof playerID !== 'string' || playerID === '') throw new Error('domain: SCORE write missing player id')
  if (forbiddenKey(playerID)) throw new Error(`domain: SCORE write forbidden player id ${JSON.stringify(playerID)}`)
  const round = p.round ?? game.current_round
  if (!isPositiveInt(round)) {
    throw new Error(`domain: SCORE write round ${JSON.stringify(round)} must be a positive integer`)
  }
  // A missing number is malformed, not a deliberate zero.
  const amount = isDelta ? p.delta : p.value
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    throw new Error(isDelta ? 'domain: SCORE_DELTA missing delta' : 'domain: SCORE_SET missing value')
  }
  const track = p.track ?? 'score'
  if (forbiddenKey(track)) throw new Error(`domain: SCORE write forbidden track ${JSON.stringify(track)}`)

  // shortcut: SCORE_DELTA skips claimLWW on purpose. Deltas are a commutative sum
  // (testdata/fixtures/delta_commutativity.json), so ordering them by event_id
  // would drop a concurrent tap whose ULID sorts lower; exactly-once delivery is
  // the transport's job. Revisit only if the transport redelivers.

  // The resulting value is checked before the claim or any write: a rejected
  // event must consume no LWW slot, and an overflowed Infinity would poison
  // every later Clone of the room.
  switch (game.engine) {
    case Engines.LiveCounter:
    // The bank folds the same sums a live counter does: buy-ins, bets, awards and
    // transfers are named tracks. No mutable balance is stored as truth -- stacks,
    // pots, side pots and settlement are derived in the elements.
    case Engines.Bank: {
      const current = game.counters[playerID]?.[track] ?? 0
      if (!Number.isFinite(isDelta ? current + amount : amount)) {
        throw new Error(`domain: score write for track ${JSON.stringify(track)} overflowed to a non-finite value`)
      }
      if (!isDelta && !claimLWW(state, `num:${game.game_id}:c:${playerID}:${track}`, event.event_id)) return
      bumpTrack(game.counters, playerID, track, amount, isDelta)
      return
    }
    case Engines.CategoryTally: {
      const current = game.categories[playerID]?.[track] ?? 0
      if (!Number.isFinite(isDelta ? current + amount : amount)) {
        throw new Error(`domain: score write for track ${JSON.stringify(track)} overflowed to a non-finite value`)
      }
      if (!isDelta && !claimLWW(state, `num:${game.game_id}:k:${playerID}:${track}`, event.event_id)) return
      bumpTrack(game.categories, playerID, track, amount, isDelta)
      return
    }
    default: {
      let current = 0
      for (const rd of game.rounds) {
        if (rd.round === round) {
          current = rd.scores[playerID] ?? 0
          break
        }
      }
      if (!Number.isFinite(isDelta ? current + amount : amount)) {
        throw new Error('domain: score write overflowed to a non-finite value')
      }
      const cell = `num:${game.game_id}:r:${round}:${playerID}`
      if (!isDelta && !claimLWW(state, cell, event.event_id)) return
      ensureRound(game, round).scores[playerID] = isDelta ? current + amount : amount
    }
  }
}

function bumpTrack(
  tracks: Record<string, Record<string, number>>,
  playerID: string,
  track: string,
  amount: number,
  isDelta: boolean,
): void {
  let inner = tracks[playerID]
  if (!inner) {
    inner = {}
    tracks[playerID] = inner
  }
  inner[track] = isDelta ? (inner[track] ?? 0) + amount : amount
}

function applyRoundFieldSet(state: RoomState, event: ScoreEvent): void {
  const game = state.active_game
  if (!game) return
  const p = payload<RoundFieldSetPayload>(event)
  const round = p.round ?? game.current_round
  const cleared = p.value === undefined || p.value === null

  // Validate before claiming the LWW slot: a rejected event must not consume
  // the field, or a later event for that cell would be silently ignored.
  if (typeof p.player_id !== 'string' || p.player_id === '') {
    throw new Error('domain: ROUND_FIELD_SET missing player id')
  }
  if (forbiddenKey(p.player_id)) {
    throw new Error(`domain: ROUND_FIELD_SET forbidden player id ${JSON.stringify(p.player_id)}`)
  }
  if (!isPositiveInt(round)) {
    throw new Error(`domain: ROUND_FIELD_SET round ${JSON.stringify(round)} must be a positive integer`)
  }
  let number: number | undefined
  let note: string | undefined
  switch (p.field) {
    case 'bid':
    case 'tricks':
      if (!cleared) {
        if (typeof p.value !== 'number' || !Number.isInteger(p.value) || p.value < 0 || p.value > MAX_CELL_INT) {
          throw new Error(`domain: ROUND_FIELD_SET ${p.field} wants a number`)
        }
        number = p.value
      }
      break
    case 'note':
      if (!cleared) {
        if (typeof p.value !== 'string') {
          throw new Error('domain: ROUND_FIELD_SET note wants a string')
        }
        note = p.value
      }
      break
    default:
      throw new Error(`domain: ROUND_FIELD_SET unknown field ${JSON.stringify(p.field)}`)
  }

  const path = `rf:${game.game_id}:${round}:${p.player_id}:${p.field}`
  if (!claimLWW(state, path, event.event_id)) return

  const rd = ensureRound(game, round)
  switch (p.field) {
    case 'bid':
      if (cleared) delete rd.bids[p.player_id]
      else rd.bids[p.player_id] = number as number
      return
    case 'tricks':
      if (cleared) delete rd.tricks[p.player_id]
      else rd.tricks[p.player_id] = number as number
      return
    default:
      if (cleared) delete rd.notes[p.player_id]
      else rd.notes[p.player_id] = note as string
  }
}

function applyRoundStateSet(state: RoomState, event: ScoreEvent): void {
  const game = state.active_game
  if (!game) return
  const p = payload<RoundStateSetPayload>(event)
  // Validate before claiming any slot: a rejected event must not consume one.
  if (p.current_round !== undefined && p.current_round !== null && !isPositiveInt(p.current_round)) {
    throw new Error(`domain: ROUND_STATE_SET round ${JSON.stringify(p.current_round)} must be a positive integer`)
  }
  const cardsRound = p.round ?? game.current_round
  if (p.cards !== undefined && p.cards !== null && !isPositiveInt(cardsRound)) {
    throw new Error(`domain: ROUND_STATE_SET round ${JSON.stringify(cardsRound)} must be a positive integer`)
  }
  if (
    p.round_phase !== undefined &&
    p.round_phase !== null &&
    p.round_phase !== Phases.Bidding &&
    p.round_phase !== Phases.Scoring
  ) {
    throw new Error(`domain: ROUND_STATE_SET unknown round_phase ${JSON.stringify(p.round_phase)}`)
  }
  if (
    p.dealer_index !== undefined &&
    p.dealer_index !== null &&
    (typeof p.dealer_index !== 'number' ||
      !Number.isInteger(p.dealer_index) ||
      p.dealer_index < 0 ||
      p.dealer_index > MAX_CELL_INT)
  ) {
    throw new Error(`domain: ROUND_STATE_SET dealer_index ${JSON.stringify(p.dealer_index)} out of range`)
  }
  if (
    p.cards !== undefined &&
    p.cards !== null &&
    (typeof p.cards !== 'number' || !Number.isInteger(p.cards) || p.cards < 0 || p.cards > MAX_CELL_INT)
  ) {
    throw new Error(`domain: ROUND_STATE_SET cards ${JSON.stringify(p.cards)} out of range`)
  }
  if (p.current_round !== undefined && p.current_round !== null) {
    if (claimLWW(state, `rs:${game.game_id}:current_round`, event.event_id)) {
      game.current_round = p.current_round
    }
  }
  if (p.round_phase !== undefined && p.round_phase !== null) {
    if (claimLWW(state, `rs:${game.game_id}:round_phase`, event.event_id)) {
      game.round_phase = p.round_phase
    }
  }
  if (p.dealer_index !== undefined && p.dealer_index !== null) {
    if (claimLWW(state, `rs:${game.game_id}:dealer_index`, event.event_id)) {
      game.dealer_index = p.dealer_index
    }
  }
  if (p.cards !== undefined && p.cards !== null) {
    if (claimLWW(state, `rs:${game.game_id}:round:${cardsRound}:cards`, event.event_id)) {
      ensureRound(game, cardsRound).cards = p.cards
    }
  }
}

/**
 * Table-scale bounds on the archived composition, mirroring maxArchivedTeams and
 * maxTeamMembers in reduce.go. A partnership game has a handful of teams; an
 * unbounded archive would grow every snapshot of the room.
 */
const MAX_ARCHIVED_TEAMS = 8
const MAX_TEAM_MEMBERS = 16

/**
 * Validates the archived composition before the finish slot is claimed, so a
 * malformed archive cannot consume it and drop the corrected finish that
 * follows. A team id becomes a score-cell key during play, so it is held to the
 * same rule as a player id: non-empty, no prototype member, no ':'.
 */
function validateTeams(raw: unknown): Team[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error('domain: GAME_FINISHED teams wants an array')
  if (raw.length > MAX_ARCHIVED_TEAMS) {
    throw new Error(`domain: GAME_FINISHED accepts at most ${MAX_ARCHIVED_TEAMS} teams`)
  }
  return raw.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('domain: GAME_FINISHED invalid team')
    }
    const team = entry as Record<string, unknown>
    const id = team.id
    if (typeof id !== 'string' || id === '' || forbiddenKey(id)) {
      throw new Error(`domain: GAME_FINISHED invalid team id ${JSON.stringify(id)}`)
    }
    for (const field of ['name', 'color'] as const) {
      const value = team[field]
      if (value !== undefined && value !== null && typeof value !== 'string') {
        throw new Error(`domain: GAME_FINISHED team ${field} wants a string`)
      }
    }
    const rawMembers = team.members
    if (rawMembers !== undefined && rawMembers !== null && !Array.isArray(rawMembers)) {
      throw new Error(`domain: GAME_FINISHED team ${JSON.stringify(id)} members wants an array`)
    }
    const members: string[] = []
    for (const member of (rawMembers ?? []) as unknown[]) {
      if (typeof member !== 'string' || member === '' || forbiddenKey(member)) {
        throw new Error(`domain: GAME_FINISHED invalid team member ${JSON.stringify(member)}`)
      }
      members.push(member)
    }
    if (members.length > MAX_TEAM_MEMBERS) {
      throw new Error(`domain: GAME_FINISHED team ${JSON.stringify(id)} accepts at most ${MAX_TEAM_MEMBERS} members`)
    }
    return {
      id,
      name: typeof team.name === 'string' ? team.name : '',
      color: typeof team.color === 'string' ? team.color : '',
      members,
    }
  })
}

function applyGameFinished(state: RoomState, event: ScoreEvent): void {
  const game = state.active_game
  if (!game) return
  const p = payload<GameFinishedPayload>(event)
  if (p.game_id && p.game_id !== game.game_id) {
    // Finish for a match that has already been replaced: a deliberate no-op
    // (testdata/fixtures/stale_and_noop.json pins it). A replaced game never
    // reaches the ledger, so the matching finish must not either.
    return
  }
  const rawWinners = p.winners
  if (!Array.isArray(rawWinners) || !rawWinners.every((w) => typeof w === 'string')) {
    // Absent or null winners is a truncated payload. Only an explicit [] books a
    // draw, and the finish slot cannot be rewritten to undo a wrong one.
    throw new Error('domain: GAME_FINISHED missing winners')
  }
  for (const w of rawWinners) {
    if (!validEntityKey(w)) throw new Error(`domain: GAME_FINISHED invalid winner ${JSON.stringify(w)}`)
  }
  if (p.final_scores) {
    // Validated entry by entry before anything copies them: Object.assign would
    // apply a wire-supplied "__proto__" key through the prototype setter.
    for (const [key, value] of Object.entries(p.final_scores)) {
      if (forbiddenKey(key)) {
        throw new Error(`domain: GAME_FINISHED forbidden final_scores key ${JSON.stringify(key)}`)
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`domain: GAME_FINISHED final_scores[${JSON.stringify(key)}] wants a finite number`)
      }
    }
  }
  const teams = validateTeams(p.teams)
  if (!claimLWW(state, `finish:${game.game_id}`, event.event_id)) return

  const winners = [...rawWinners]
  const finalScores: Record<string, number> = {}
  if (p.final_scores) Object.assign(finalScores, p.final_scores)

  const archived: CompletedGame = {
    game_id: game.game_id,
    template_id: game.template_id,
    engine: game.engine,
    title: game.title,
    winners,
    final_scores: finalScores,
    finished_at: p.finished_at ?? '',
    teams,
  }
  state.completed_games.push(archived)

  const isWinner = new Set(winners)
  // The ledger books the union of participants and winners: a winner listed
  // outside participants (allowed -- GAME_STARTED does not require membership)
  // must still count, or the evening ledger silently under-counts and the
  // finish slot cannot be rewritten afterwards.
  const booked = new Set<string>()
  const book = (playerID: string): void => {
    let stats: EveningStats = state.evening_ledger[playerID]
    if (!stats) {
      stats = newEveningStats()
      state.evening_ledger[playerID] = stats
    }
    stats.games_played += 1
    if (winners.length === 0) stats.draws += 1
    else if (isWinner.has(playerID)) stats.wins += 1
    else stats.losses += 1
  }
  for (const playerID of game.participants) {
    if (!booked.has(playerID)) {
      booked.add(playerID)
      book(playerID)
    }
  }
  for (const w of winners) {
    if (!booked.has(w)) {
      booked.add(w)
      book(w)
    }
  }
  state.active_game = null
}

/**
 * Returns the round entry, creating it if absent. Maps are normalised because
 * state arriving from a snapshot or a hand-written fixture may carry nulls where
 * the constructors always wrote {}.
 */
function ensureRound(game: ActiveGame, n: number): RoundData {
  for (const rd of game.rounds) {
    if (rd.round === n) {
      normalizeRound(rd)
      return rd
    }
  }
  const rd = newRoundData(n)
  game.rounds.push(rd)
  return rd
}

function normalizeRound(rd: RoundData): void {
  rd.scores ??= {}
  rd.bids ??= {}
  rd.tricks ??= {}
  rd.notes ??= {}
}

/**
 * Maps an omitted engine to the default and rejects anything outside the catalog,
 * so a typo cannot silently fall through to round-ledger scoring in applyScoreWrite.
 */
function engineOrDefault(engine: string | undefined): EngineKind {
  // Omitted, null and empty all count as "no engine given", because that is how the
  // Go reducer reads them (a struct field decodes to ""). Treating any of them as
  // an unknown engine would make one frame fold on the server and throw here.
  const value = engine || Engines.RoundLedger
  for (const known of Object.values(Engines)) {
    if (known === value) return known
  }
  throw new Error(`domain: unknown engine ${JSON.stringify(engine)}`)
}

/**
 * Reports whether a match is already archived, which is what stops a re-announced
 * GAME_STARTED from resurrecting it and counting the night twice.
 */
function finishedGame(state: RoomState, gameID: string): boolean {
  return state.completed_games.some((cg) => cg.game_id === gameID)
}

/**
 * Bounds a room's saved house rules, mirroring maxPresets in reduce.go. The list
 * is a night's working set, not a library: presets evaporate with the room, and
 * an unbounded map would grow every snapshot.
 */
const MAX_PRESETS = 50

/** Go decodes the config into map[string]any, so anything but an object fails. */
function presetConfig(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('domain: PRESET_UPSERT config wants an object')
  }
  return raw as Record<string, unknown>
}

function applyPresetUpsert(state: RoomState, event: ScoreEvent): void {
  const p = payload<PresetUpsertPayload>(event)
  const name = p.name
  // A preset name is a map key and an LWW path component, so it is held to the
  // same rule as a player id.
  if (typeof name !== 'string' || name === '' || forbiddenKey(name)) {
    throw new Error(`domain: PRESET_UPSERT invalid preset name ${JSON.stringify(name)}`)
  }
  const engine = engineOrDefault(p.engine)
  if (!Object.hasOwn(state.presets, name) && Object.keys(state.presets).length >= MAX_PRESETS) {
    throw new Error(`domain: PRESET_UPSERT a room holds at most ${MAX_PRESETS} presets`)
  }
  const config = presetConfig(p.config)
  if (!claimLWW(state, `preset:${name}`, event.event_id)) return
  state.presets[name] = { name, engine, config }
}

function applyPresetDelete(state: RoomState, event: ScoreEvent): void {
  const p = payload<PresetDeletePayload>(event)
  const name = p.name
  if (typeof name !== 'string' || name === '' || forbiddenKey(name)) {
    throw new Error(`domain: PRESET_DELETE invalid preset name ${JSON.stringify(name)}`)
  }
  // The delete claims the same slot an upsert does, so a stale save flushed
  // afterwards cannot resurrect the preset. A genuinely newer save can.
  if (!claimLWW(state, `preset:${name}`, event.event_id)) return
  delete state.presets[name]
}

/**
 * Table-scale bounds on a clock, mirroring reduce.go: a day of remaining time, an
 * hour of increment, a wall-clock timestamp before 2100. A press writes the whole
 * snapshot, so the three fields are required together -- a partial write could
 * leave a clock running against a stale remainder.
 */
const MAX_CLOCK_REMAINING_MS = 86_400_000
const MAX_CLOCK_INCREMENT_MS = 3_600_000
const MAX_CLOCK_STARTED_AT = 4_102_444_800_000

function clockMS(value: unknown, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    throw new Error(`domain: CLOCK_SET ${field} ${JSON.stringify(value)} out of range`)
  }
  return value
}

function applyClockSet(state: RoomState, event: ScoreEvent): void {
  const game = state.active_game
  if (!game) return
  const p = payload<ClockSetPayload>(event)
  const seat = p.player_id
  if (typeof seat !== 'string' || seat === '' || forbiddenKey(seat)) {
    throw new Error(`domain: CLOCK_SET invalid player_id ${JSON.stringify(seat)}`)
  }
  if (p.remaining_ms === undefined || p.started_at === undefined || p.increment_ms === undefined) {
    throw new Error('domain: CLOCK_SET requires remaining_ms, started_at and increment_ms')
  }
  const remaining = clockMS(p.remaining_ms, MAX_CLOCK_REMAINING_MS, 'remaining_ms')
  const increment = clockMS(p.increment_ms, MAX_CLOCK_INCREMENT_MS, 'increment_ms')
  const started = clockMS(p.started_at, MAX_CLOCK_STARTED_AT, 'started_at')
  if (!claimLWW(state, `clock:${game.game_id}:${seat}`, event.event_id)) return
  game.clocks[seat] = { remaining_ms: remaining, started_at: started, increment_ms: increment }
}

/**
 * Table-scale bounds on a tournament, mirroring reduce.go. The pairings are
 * derived, so the reducer only keeps the declaration and the results honest.
 */
const MAX_BRACKET_PLAYERS = 32
const MAX_BRACKET_ROUNDS = 16
const MAX_BRACKET_RESULTS = 256
const BRACKET_FORMATS = ['single', 'double', 'swiss'] as const

function applyBracketSet(state: RoomState, event: ScoreEvent): void {
  const p = payload<BracketSetPayload>(event)
  const format = p.format
  if (typeof format !== 'string' || !(BRACKET_FORMATS as readonly string[]).includes(format)) {
    throw new Error(`domain: BRACKET_SET unknown format ${JSON.stringify(format)}`)
  }
  if (!Array.isArray(p.players) || p.players.length < 2 || p.players.length > MAX_BRACKET_PLAYERS) {
    throw new Error(`domain: BRACKET_SET needs 2 to ${MAX_BRACKET_PLAYERS} players`)
  }
  const players: string[] = []
  for (const id of p.players) {
    if (typeof id !== 'string' || id === '' || forbiddenKey(id)) {
      throw new Error(`domain: BRACKET_SET invalid player id ${JSON.stringify(id)}`)
    }
    if (players.includes(id)) throw new Error(`domain: BRACKET_SET player ${JSON.stringify(id)} appears twice`)
    players.push(id)
  }
  let rounds = 0
  if (p.rounds !== undefined && p.rounds !== null) {
    if (typeof p.rounds !== 'number' || !Number.isInteger(p.rounds)) {
      throw new Error(`domain: BRACKET_SET rounds ${JSON.stringify(p.rounds)} must be an integer`)
    }
    rounds = p.rounds
  }
  if (format === 'swiss') {
    if (rounds < 1 || rounds > MAX_BRACKET_ROUNDS) {
      throw new Error(`domain: BRACKET_SET swiss needs 1 to ${MAX_BRACKET_ROUNDS} rounds`)
    }
  } else if (rounds !== 0) {
    throw new Error('domain: BRACKET_SET an elimination bracket declares no round count')
  }
  if (!claimLWW(state, 'bracket', event.event_id)) return
  // A new declaration is a new tournament: the old results do not carry over.
  state.bracket = { format: format as Bracket['format'], players, rounds, results: {} }
  // Match ids are deterministic, so the next draw reuses the same claim paths.
  // Leaving the old claims would silently drop a genuinely new result whose ULID
  // is lower -- reachable with a phone whose clock runs behind.
  for (const path of Object.keys(state.lww)) {
    if (path.startsWith('bracketresult:')) delete state.lww[path]
  }
}

function applyBracketResult(state: RoomState, event: ScoreEvent): void {
  const bracket = state.bracket
  if (!bracket) return
  const p = payload<BracketResultPayload>(event)
  const match = p.match_id
  if (typeof match !== 'string' || match === '' || forbiddenKey(match)) {
    throw new Error(`domain: BRACKET_RESULT invalid match_id ${JSON.stringify(match)}`)
  }
  const winner = p.winner
  if (typeof winner !== 'string' || winner === '' || forbiddenKey(winner)) {
    throw new Error(`domain: BRACKET_RESULT invalid winner ${JSON.stringify(winner)}`)
  }
  if (!bracket.players.includes(winner)) {
    throw new Error(`domain: BRACKET_RESULT winner ${JSON.stringify(winner)} is not in the draw`)
  }
  if (!Object.hasOwn(bracket.results, match) && Object.keys(bracket.results).length >= MAX_BRACKET_RESULTS) {
    throw new Error(`domain: BRACKET_RESULT a bracket holds at most ${MAX_BRACKET_RESULTS} results`)
  }
  if (!claimLWW(state, `bracketresult:${match}`, event.event_id)) return
  bracket.results[match] = winner
}
