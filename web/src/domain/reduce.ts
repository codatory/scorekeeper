// Canonical reducer. Mirror of internal/domain/reduce.go -- keep the two in
// step, including the order of LWW field paths and the no-op cases.

import {
  ActiveGame,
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

  let player = state.roster[id]
  if (!player) {
    player = { id, name: '', color: '', active: true }
    state.roster[id] = player
    state.player_order.push(id)
  }
  if (!state.evening_ledger[id]) state.evening_ledger[id] = newEveningStats()

  for (const [key, pathPart, , value] of fields) {
    if (value === undefined || value === null) continue
    if (claimLWW(state, `player:${id}:${pathPart}`, event.event_id)) {
      // The three fields above are the only string/bool members of Player, and the
      // loop above proved each one matches its declared type.
      ;(player[key] as string | boolean) = value as string | boolean
    }
  }
}

function applyGameStarted(state: RoomState, event: ScoreEvent): void {
  const p = payload<GameStartedPayload>(event)
  const gameID = p.game_id
  if (typeof gameID !== 'string' || gameID === '') throw new Error('domain: GAME_STARTED missing game_id')
  const engine = engineOrDefault(p.engine)
  if (finishedGame(state, gameID)) {
    // A reconnect re-announcing a match that already finished is a no-op, not an
    // error: finishing it a second time would double-count the ledger.
    return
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
    started_at: p.started_at ?? '',
  }
}

function applyScoreWrite(state: RoomState, event: ScoreEvent, isDelta: boolean): void {
  const game = state.active_game
  if (!game) return
  const p = payload<ScoreWritePayload>(event)
  const playerID = p.player_id
  if (typeof playerID !== 'string' || playerID === '') throw new Error('domain: SCORE write missing player id')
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

  // shortcut: SCORE_DELTA skips claimLWW on purpose. Deltas are a commutative sum
  // (testdata/fixtures/delta_commutativity.json), so ordering them by event_id
  // would drop a concurrent tap whose ULID sorts lower; exactly-once delivery is
  // the transport's job. Revisit only if the transport redelivers.
  switch (game.engine) {
    case Engines.LiveCounter:
      if (!isDelta && !claimLWW(state, `num:${game.game_id}:c:${playerID}:${track}`, event.event_id)) return
      bumpTrack(game.counters, playerID, track, amount, isDelta)
      return
    case Engines.CategoryTally:
      if (!isDelta && !claimLWW(state, `num:${game.game_id}:k:${playerID}:${track}`, event.event_id)) return
      bumpTrack(game.categories, playerID, track, amount, isDelta)
      return
    default: {
      const cell = `num:${game.game_id}:r:${round}:${playerID}`
      if (!isDelta && !claimLWW(state, cell, event.event_id)) return
      const rd = ensureRound(game, round)
      rd.scores[playerID] = isDelta ? (rd.scores[playerID] ?? 0) + amount : amount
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

function applyGameFinished(state: RoomState, event: ScoreEvent): void {
  const game = state.active_game
  if (!game) return
  const p = payload<GameFinishedPayload>(event)
  if (p.game_id && p.game_id !== game.game_id) return
  const rawWinners = p.winners
  if (!Array.isArray(rawWinners) || !rawWinners.every((w) => typeof w === 'string')) {
    // Absent or null winners is a truncated payload. Only an explicit [] books a
    // draw, and the finish slot cannot be rewritten to undo a wrong one.
    throw new Error('domain: GAME_FINISHED missing winners')
  }
  if (!claimLWW(state, `finish:${game.game_id}`, event.event_id)) return

  const winners = [...rawWinners]
  const finalScores: Record<string, number> = {}
  if (p.final_scores) Object.assign(finalScores, p.final_scores)

  const archived: CompletedGame = {
    game_id: game.game_id,
    template_id: game.template_id,
    title: game.title,
    winners,
    final_scores: finalScores,
    finished_at: p.finished_at ?? '',
  }
  state.completed_games.push(archived)

  const isWinner = new Set(winners)
  for (const playerID of game.participants) {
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
  throw new Error(`domain: GAME_STARTED unknown engine ${JSON.stringify(engine)}`)
}

/**
 * Reports whether a match is already archived, which is what stops a re-announced
 * GAME_STARTED from resurrecting it and counting the night twice.
 */
function finishedGame(state: RoomState, gameID: string): boolean {
  return state.completed_games.some((cg) => cg.game_id === gameID)
}
