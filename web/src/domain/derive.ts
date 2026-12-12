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

export interface TeamRecord {
  /** The composition's signature: sorted member ids, so a rotating partnership is its own row. */
  key: string
  name: string
  members: string[]
  wins: number
  losses: number
  draws: number
  games_played: number
}

/**
 * Wins and losses per partnership composition, read back from the archived
 * teams. The individuals are already credited by the evening ledger -- winners
 * are player ids -- so this is the extra record for a night that rotated
 * partners: Ana with Bram is not Ana with Cy.
 *
 * A composition is keyed by its membership, not by its name: the same four
 * hands calling themselves "North" in one game and "East" in the next are one
 * record, and the most recent name is the one shown.
 *
 * A partnership is credited when *any* of its members is among the winners. The
 * client's finish path expands a winning team to all its members, so the usual
 * archive credits the whole partnership; requiring all of them would book a loss
 * for the team that actually won whenever an archive carries a subset (a
 * survivors-only finish, or an older client that wrote team ids).
 */
export function teamRecords(state: RoomState): TeamRecord[] {
  const byKey = new Map<string, TeamRecord>()
  const nameOf = (id: string) => state.roster[id]?.name || id
  for (const game of state.completed_games) {
    const winners = new Set(game.winners)
    // One record per composition per game: an archive holding the same
    // membership under two team ids must not count the game twice.
    const counted = new Set<string>()
    for (const team of game.teams ?? []) {
      const members = [...team.members].sort()
      if (members.length === 0) continue
      const key = members.join('|')
      if (counted.has(key)) continue
      counted.add(key)
      let record = byKey.get(key)
      if (!record) {
        record = {
          key,
          name: team.name || members.map(nameOf).join(' & '),
          members,
          wins: 0,
          losses: 0,
          draws: 0,
          games_played: 0,
        }
        byKey.set(key, record)
      }
      if (team.name) record.name = team.name
      record.games_played += 1
      if (winners.size === 0) record.draws += 1
      else if (members.some((id) => winners.has(id))) record.wins += 1
      else record.losses += 1
    }
  }
  return [...byKey.values()]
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
  /** Partnership records, empty for a night of solo games. */
  teams: TeamRecord[]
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
    teams: teamRecords(state),
    games,
  }
}
