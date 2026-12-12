// Canonical RoomState, ScoreEvent and event catalog.
//
// This is the mirror of internal/domain in Go. Both reducers must fold the same
// event list to equivalent canonical state (see testdata/fixtures). Keep the
// two files structurally in step: raw updates only, no scoring formulas here --
// those live in the derived selectors.

export type EngineKind =
  | 'round_ledger'
  | 'bid_and_trick'
  | 'live_counter'
  | 'category_tally'
  | 'freeform'
  | 'bank'

export type RoundPhase = 'bidding' | 'scoring'

export const Engines = {
  RoundLedger: 'round_ledger',
  BidAndTrick: 'bid_and_trick',
  LiveCounter: 'live_counter',
  CategoryTally: 'category_tally',
  Freeform: 'freeform',
  Bank: 'bank',
} as const satisfies Record<string, EngineKind>

export const Phases = {
  Bidding: 'bidding',
  Scoring: 'scoring',
} as const satisfies Record<string, RoundPhase>

export const EventTypes = {
  PlayerUpsert: 'PLAYER_UPSERT',
  GameStarted: 'GAME_STARTED',
  ScoreDelta: 'SCORE_DELTA',
  ScoreSet: 'SCORE_SET',
  RoundFieldSet: 'ROUND_FIELD_SET',
  RoundStateSet: 'ROUND_STATE_SET',
  GameFinished: 'GAME_FINISHED',
  PresetUpsert: 'PRESET_UPSERT',
  PresetDelete: 'PRESET_DELETE',
  ClockSet: 'CLOCK_SET',
  BracketSet: 'BRACKET_SET',
  BracketResult: 'BRACKET_RESULT',
} as const

export type EventType = (typeof EventTypes)[keyof typeof EventTypes]

export interface ScoreEvent {
  event_id: string
  room_code: string
  /** Canonical server sequence; 0 while the event is still in a local outbox. */
  seq: number
  actor_id: string
  type: EventType
  payload: Record<string, unknown>
}

export interface Player {
  id: string
  name: string
  color: string
  active: boolean
}

export interface EveningStats {
  wins: number
  losses: number
  draws: number
  games_played: number
}

/**
 * One partnership archived with a finished team game. Membership *during* play
 * is game config, which the reducer stores opaquely; only the archive is
 * canonical, so a rotating partnership can be read back after the game is gone.
 */
export interface Team {
  id: string
  name: string
  color: string
  members: string[]
}

export interface CompletedGame {
  game_id: string
  template_id: string
  /** A plain string: an archive can outlive the catalog that wrote it. */
  engine: string
  title: string
  winners: string[]
  final_scores: Record<string, number>
  finished_at: string
  teams: Team[]
}

/**
 * Raw per-round entry. An absent map key means "not entered yet", which is why
 * bids and tricks are plain maps rather than nullable cells.
 */
export interface RoundData {
  round: number
  cards: number | null
  scores: Record<string, number>
  bids: Record<string, number>
  tricks: Record<string, number>
  notes: Record<string, string>
}

/**
 * One countdown, stored as a snapshot rather than a ticking value. `remaining_ms`
 * is the time left while stopped; `started_at` > 0 means running, and the live
 * remainder is derived locally on every peer. Wall-clock is the one thing the
 * reducer cannot own, so the timestamp is the pressing client's.
 */
export interface Clock {
  remaining_ms: number
  started_at: number
  increment_ms: number
}

export interface ActiveGame {
  game_id: string
  template_id: string
  engine: EngineKind
  title: string
  config: Record<string, unknown>
  participants: string[]
  dealer_index: number
  current_round: number
  round_phase: RoundPhase
  rounds: RoundData[]
  counters: Record<string, Record<string, number>>
  categories: Record<string, Record<string, number>>
  clocks: Record<string, Clock>
  started_at: string
}

/**
 * A saved configuration of the configurable game, kept in room state so every
 * peer sees the same house rules. It evaporates with the room: no profile, no
 * history across nights. The config is opaque, exactly as ActiveGame.config is.
 */
export interface GamePreset {
  name: string
  /** A plain string: a preset can outlive the catalog that saved it. */
  engine: string
  config: Record<string, unknown>
}

/**
 * A tournament over the night. Only the declaration and the recorded results are
 * canonical: pairings and advancement are derived from them, so the reducer never
 * computes a draw. Results are keyed by a deterministic match id.
 */
export interface Bracket {
  format: 'single' | 'double' | 'swiss'
  players: string[]
  rounds: number
  results: Record<string, string>
}

/**
 * Canonical state. Every map and array is always non-null so the serialised form
 * never drifts between {} and null across the two implementations.
 */
export interface RoomState {
  room_code: string
  name: string
  roster: Record<string, Player>
  player_order: string[]
  evening_ledger: Record<string, EveningStats>
  completed_games: CompletedGame[]
  presets: Record<string, GamePreset>
  bracket: Bracket | null
  active_game: ActiveGame | null
  /** field path -> winning event_id, for last-write-wins conflict resolution. */
  lww: Record<string, string>
}

export function newRoomState(roomCode: string): RoomState {
  return {
    room_code: roomCode,
    name: '',
    roster: {},
    player_order: [],
    evening_ledger: {},
    completed_games: [],
    presets: {},
    bracket: null,
    active_game: null,
    lww: {},
  }
}

export function newRoundData(round: number): RoundData {
  return {
    round,
    cards: null,
    scores: {},
    bids: {},
    tricks: {},
    notes: {},
  }
}

export function newEveningStats(): EveningStats {
  return { wins: 0, losses: 0, draws: 0, games_played: 0 }
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/**
 * Crockford Base32 alphabet: no I, L, O or U, so a code survives being read
 * aloud across a table or copied off a TV.
 *
 * shortcut: four characters is ~2^20 codes and the code is the only join secret,
 * so this stays safe only while the server rate-limits join attempts; lengthen it
 * if that protection is ever relaxed.
 */
export function generateRoomCode(): string {
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  let out = ''
  for (const b of bytes) out += CROCKFORD[b % CROCKFORD.length]
  return out
}

export function validRoomCode(code: string): boolean {
  // Callers hand this a router segment or a server field, which is not typed.
  return typeof code === 'string' && code.length === 4 && [...code].every((c) => CROCKFORD.includes(c))
}
