// Engine-agnostic derived selectors: running totals, category sums, live counter
// display values, the evening ledger and the Night Recap card.
//
// Derived state only -- never stored, never computed in Go.

import type { ActiveGame, RoomState } from './types'
import { pickLeader, type Leader } from './ohhell'

export type WinCondition = 'highest' | 'lowest' | 'target_score'

export interface LedgerCell {
  round: number
  value: number | null
}

export interface LedgerRow {
  player_id: string
  cells: LedgerCell[]
  total: number
}

export interface LedgerView {
  rounds: number[]
  rows: LedgerRow[]
  leader: Leader | null
  win_condition: WinCondition
  target: number | null
}

function winConditionOf(config: Record<string, unknown>): WinCondition {
  const raw = config.win_condition
  return raw === 'lowest' || raw === 'target_score' ? raw : 'highest'
}

/**
 * Synced payloads are plain objects, so an id or track name shaped like
 * `constructor` or `toString` would otherwise resolve through the prototype.
 */
function own<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined
}

/** A synced cell only counts when it really holds a finite number. */
function ownNumber(map: Record<string, number>, key: string): number | null {
  const value = own(map, key)
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Absent, empty and unparseable are all "no target set"; only a real 0 is a target of 0. */
function targetOf(config: Record<string, unknown>): number | null {
  const raw = config.target_score
  if (raw === undefined || raw === null || String(raw).trim() === '') return null
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : null
}

/** Players × rounds grid with running totals. Also backs the freeform engine. */
export function roundLedgerView(game: ActiveGame): LedgerView {
  const condition = winConditionOf(game.config)
  const target = targetOf(game.config)

  const rounds = new Set<number>(game.rounds.map((r) => r.round))
  rounds.add(game.current_round)
  const ordered = [...rounds].sort((a, b) => a - b)
  // One index instead of a find per cell: the grid is participants x rounds,
  // and a lookup each way was quadratic in the table size.
  const entryByRound = new Map(game.rounds.map((r) => [r.round, r]))

  const rows = game.participants.map((playerID) => {
    const cells = ordered.map((round) => {
      const entry = entryByRound.get(round)
      const value = entry ? ownNumber(entry.scores, playerID) : null
      return { round, value }
    })
    const total = cells.reduce((sum, cell) => sum + (cell.value ?? 0), 0)
    return { player_id: playerID, cells, total }
  })

  let leader: Leader | null
  if (condition === 'target_score' && target != null) {
    leader = closestToTarget(rows, target)
  } else {
    leader = pickLeader(
      rows.map((row) => ({ player_id: row.player_id, value: row.total })),
      condition === 'lowest' ? 'lowest' : 'highest',
    )
  }

  return { rounds: ordered, rows, leader, win_condition: condition, target }
}

function closestToTarget(rows: { player_id: string; total: number }[], target: number): Leader | null {
  if (rows.length === 0) return null
  const best = Math.min(...rows.map((row) => Math.abs(row.total - target)))
  const winners = rows.filter((row) => Math.abs(row.total - target) === best)
  // `value` stays the leader's score, as in pickLeader; the gap is derivable from it and target.
  return { player_ids: winners.map((row) => row.player_id), tied: winners.length > 1, value: winners[0].total }
}

export interface CounterCell {
  name: string
  value: number
  /** True when nothing was tapped and the template default is being shown. */
  from_template: boolean
}

export interface CounterRow {
  player_id: string
  tracks: CounterCell[]
}

export interface CounterView {
  tracks: string[]
  rows: CounterRow[]
}

/**
 * Template defaults (a Commander player's 40 life) are applied here rather than
 * written into canonical state, so a fresh game stores nothing until a player
 * actually taps a counter.
 */
function templateDefaults(config: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {}
  const initial = config.initial
  if (initial && typeof initial === 'object') {
    for (const [key, value] of Object.entries(initial as Record<string, unknown>)) {
      const n = Number(value)
      if (Number.isFinite(n)) out[key] = n
    }
  }
  // Number(null), Number('') and Number([]) are all 0, so an unset field must
  // be recognised as unset first -- otherwise a blank Commander setup shows
  // every player at 0 life instead of "no default".
  const rawLife = config.starting_life
  if (rawLife !== undefined && rawLife !== null && String(rawLife).trim() !== '') {
    const startingLife = Number(rawLife)
    if (Number.isFinite(startingLife) && out.life == null) out.life = Math.trunc(startingLife)
  }
  return out
}

export function liveCounterView(game: ActiveGame): CounterView {
  const configured = Array.isArray(game.config.tracks)
    ? (game.config.tracks as unknown[]).map(String)
    : []
  const defaults = templateDefaults(game.config)

  const tracks = new Set<string>([...configured, ...Object.keys(defaults)])
  for (const perPlayer of Object.values(game.counters)) {
    for (const track of Object.keys(perPlayer)) tracks.add(track)
  }
  if (game.config.commander_damage === true) tracks.add('commander')
  if (game.config.poison === true) tracks.add('poison')
  const ordered = [...tracks]

  const rows = game.participants.map((playerID) => {
    const tapped = game.counters[playerID] ?? {}
    const tracksOut: CounterCell[] = ordered.map((name) => {
      const tappedValue = ownNumber(tapped, name)
      if (tappedValue != null) return { name, value: tappedValue, from_template: false }
      const fallback = own(defaults, name) ?? 0
      return { name, value: fallback, from_template: true }
    })
    return { player_id: playerID, tracks: tracksOut }
  })

  return { tracks: ordered, rows }
}

export interface CategoryRow {
  player_id: string
  values: Record<string, number>
  total: number
}

export interface CategoryView {
  categories: string[]
  rows: CategoryRow[]
  leader: Leader | null
}

/**
 * Category names come from the template, which may declare them as an array or as
 * a comma-separated setup field.
 */
function configuredCategories(config: Record<string, unknown>): string[] {
  const raw = config.categories
  if (Array.isArray(raw)) return raw.map(String)
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  }
  return []
}

export function categoryTallyView(game: ActiveGame): CategoryView {
  const categories = new Set<string>(configuredCategories(game.config))
  for (const perPlayer of Object.values(game.categories)) {
    for (const category of Object.keys(perPlayer)) categories.add(category)
  }
  const ordered = [...categories]

  const rows = game.participants.map<CategoryRow>((playerID) => {
    const tapped = game.categories[playerID] ?? {}
    const values: Record<string, number> = {}
    let total = 0
    for (const category of ordered) {
      const value = ownNumber(tapped, category) ?? 0
      values[category] = value
      total += value
    }
    return { player_id: playerID, values, total }
  })

  return {
    categories: ordered,
    rows,
    // Category tallies are always highest-wins by design; pass it explicitly so
    // the assumption is visible rather than relying on pickLeader's default.
    leader: pickLeader(rows.map((row) => ({ player_id: row.player_id, value: row.total })), 'highest'),
  }
}

export interface EveningStanding {
  player_id: string
  name: string
  wins: number
  losses: number
  draws: number
  games_played: number
  /** wins ÷ games_played, so a draw counts against the rate; 0 while no game has finished. */
  win_rate: number
}

/** The evening ledger in seating order, which is what the TV ticker scrolls. */
export function eveningStandings(state: RoomState): EveningStanding[] {
  return state.player_order.map((playerID) => {
    const stats = own(state.evening_ledger, playerID)
    const wins = stats?.wins ?? 0
    const losses = stats?.losses ?? 0
    const draws = stats?.draws ?? 0
    const games = stats?.games_played ?? 0
    return {
      player_id: playerID,
      name: own(state.roster, playerID)?.name || playerID,
      wins,
      losses,
      draws,
      games_played: games,
      win_rate: games > 0 ? wins / games : 0,
    }
  })
}

export interface RecapGame {
  game_id: string
  title: string
  template_id: string
  winners: string[]
  /**
   * Highest final score in the game, which is the winning score only for a
   * highest-wins game; CompletedGame carries no win condition to do better.
   */
  top_score: number | null
  finished_at: string
}

export interface NightRecap {
  room_code: string
  name: string
  /** Latest finish time in the log; null until a game ends. */
  finished_at: string | null
  standings: EveningStanding[]
  games: RecapGame[]
}

/** The end-of-night screenshot card. */
export function nightRecap(state: RoomState): NightRecap {
  const games = state.completed_games.map<RecapGame>((game) => {
    const scores = Object.values(game.final_scores)
    return {
      game_id: game.game_id,
      title: game.title || game.template_id,
      template_id: game.template_id,
      winners: game.winners.map((id) => own(state.roster, id)?.name || id),
      top_score: scores.length > 0 ? Math.max(...scores) : null,
      finished_at: typeof game.finished_at === 'string' ? game.finished_at : '',
    }
  })
  // An unparseable non-empty timestamp makes the comparator return NaN, which
  // leaves the sort order unspecified -- "latest finish" could then name the
  // wrong game. Those are filtered out; formatClock already prints them as
  // absent.
  const finishes = games
    .map((g) => g.finished_at)
    .filter((t) => t.length > 0 && !Number.isNaN(Date.parse(t)))
    .sort((a, b) => Date.parse(a) - Date.parse(b) || (a < b ? -1 : 1))
  return {
    room_code: state.room_code,
    name: state.name,
    finished_at: finishes.length > 0 ? finishes[finishes.length - 1] : null,
    standings: eveningStandings(state),
    games,
  }
}
