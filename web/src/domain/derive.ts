// Room-scope derived selectors: the evening ledger and the Night Recap card.
//
// These outlive any single match, so they are not game elements -- they read the
// roster and the archived games, never an active game's config. The per-engine
// views live in web/src/elements, one module per element.
//
// Derived state only -- never stored, never computed in Go.

import type { RoomState } from './types'
import { own } from '../lib/own'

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
