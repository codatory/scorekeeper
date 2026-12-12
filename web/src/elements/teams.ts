// The teams element: partnerships as first-class seats.
//
// Membership, names and colours are game config -- the reducer stores config
// opaquely -- and a team id is the entity key in the same score maps a player id
// uses. The reducer already accepts any non-roster entity key, so a team game
// needs no new score-write shape and no new event type.
//
// What *is* canonical is the archive: GAME_FINISHED carries the composition, so a
// rotating partnership can be read back after the game is gone
// (testdata/fixtures/archived_team_composition.json). Winners are always PLAYER
// ids -- the client expands the winning partnership before the finish event, so
// the evening ledger stays human and a solo game afterwards is unaffected.
//
// Team play applies to the scoring grids (round ledger, category tally) and to
// bid & trick, where bids and tricks stay per player and the points aggregate.
// A live counter has no team semantics yet: two-headed giant needs a shared life
// total, which is a different track shape, so the setup form says so rather than
// silently scoring one member's taps for both.

import type { ActiveGame, Team } from '../domain/types'
import { PLAYER_COLORS } from '../lib/colors'
import { own } from '../lib/own'
import type { Element } from './index'

/** The same bounds the archived composition is held to in both reducers. */
const MAX_TEAMS = 8
const MAX_MEMBERS = 16

/**
 * The partnerships this game declared, parsed defensively: a synced config is
 * untyped, and a team with no id or no members is not a seat anybody can score.
 */
export function teamsOf(config: Record<string, unknown>): Team[] {
  const raw = config.teams
  if (!Array.isArray(raw)) return []
  const out: Team[] = []
  for (const entry of raw.slice(0, MAX_TEAMS)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const team = entry as Record<string, unknown>
    const id = typeof team.id === 'string' ? team.id.trim() : ''
    // ':' separates the components of every LWW path, and the reducer refuses a
    // score write carrying one, so such a team could never be scored into.
    if (id === '' || id.includes(':') || out.some((existing) => existing.id === id)) continue
    const members = Array.isArray(team.members)
      ? [
          ...new Set(
            team.members
              .filter((member): member is string => typeof member === 'string' && member.trim() !== '')
              .map((member) => member.trim()),
          ),
        ].slice(0, MAX_MEMBERS)
      : []
    const name = typeof team.name === 'string' && team.name.trim() !== '' ? team.name.trim() : id
    out.push({ id, name, color: typeof team.color === 'string' ? team.color : '', members })
  }
  return out
}

export function teamsOn(config: Record<string, unknown>): boolean {
  return teamsOf(config).length > 0
}

export function teamById(config: Record<string, unknown>, id: string): Team | undefined {
  return teamsOf(config).find((team) => team.id === id)
}

/** The partnership a player sits on, or undefined in a solo game. */
export function teamOfPlayer(config: Record<string, unknown>, playerID: string): Team | undefined {
  return teamsOf(config).find((team) => team.members.includes(playerID))
}

/**
 * The seats a scoring grid shows: the partnerships when the game has them, the
 * players otherwise. Bid and trick entry does NOT use this -- a bid belongs to
 * the player who made it, and only the points aggregate.
 */
export function entityIds(game: ActiveGame): string[] {
  const teams = teamsOf(game.config)
  return teams.length > 0 ? teams.map((team) => team.id) : game.participants
}

/** Sum per-player scores into team totals. A player on no team is not counted. */
export function aggregateToTeams(
  config: Record<string, unknown>,
  perPlayer: Record<string, number>,
): Record<string, number> {
  const teams = teamsOf(config)
  if (teams.length === 0) return { ...perPlayer }
  const out: Record<string, number> = {}
  for (const team of teams) {
    out[team.id] = team.members.reduce((sum, id) => sum + (own(perPlayer, id) ?? 0), 0)
  }
  return out
}

/**
 * Each member carries their team's total, so the finish sheet, the recap and the
 * television -- all of which read final scores by player id -- keep working
 * unchanged. The team totals themselves stay on the board.
 */
export function perPlayerScores(
  config: Record<string, unknown>,
  teamScores: Record<string, number>,
): Record<string, number> {
  const teams = teamsOf(config)
  if (teams.length === 0) return { ...teamScores }
  const out: Record<string, number> = {}
  for (const team of teams) {
    const total = own(teamScores, team.id) ?? 0
    for (const member of team.members) out[member] = total
  }
  return out
}

/**
 * Winning team ids become the members who won, in seating order. A winner that
 * is already a player id passes through, and a member outside the participants
 * is still credited -- the ledger books the union, and dropping them here would
 * silently under-count the night.
 */
export function expandWinners(game: ActiveGame, winners: string[]): string[] {
  const teams = teamsOf(game.config)
  if (teams.length === 0) return winners
  const won = new Set<string>()
  for (const id of winners) {
    const team = teams.find((candidate) => candidate.id === id)
    if (team) for (const member of team.members) won.add(member)
    else won.add(id)
  }
  const seated = game.participants.filter((id) => won.has(id))
  const unseated = [...won].filter((id) => !game.participants.includes(id))
  return [...seated, ...unseated]
}

/** Across-the-table partnerships: seats 0 and 2 against seats 1 and 3. */
export function defaultTeams(seats: string[]): Team[] {
  const first: string[] = []
  const second: string[] = []
  seats.forEach((id, index) => (index % 2 === 0 ? first : second).push(id))
  return [
    { id: 't_1', name: 'Team 1', color: PLAYER_COLORS[0], members: first },
    { id: 't_2', name: 'Team 2', color: PLAYER_COLORS[1], members: second },
  ]
}

/**
 * Seat anyone the draft does not cover, into the smallest team. A host who edits
 * a team and then re-seats a player who sat out -- or a late arrival -- would
 * otherwise be blocked by "every player needs a team" with no chip to fix it.
 */
export function fillTeams(teams: Team[], participants: string[]): Team[] {
  if (teams.length === 0) return defaultTeams(participants)
  const covered = new Set(teams.flatMap((team) => team.members))
  const missing = participants.filter((id) => !covered.has(id))
  if (missing.length === 0) return teams
  const out = teams.map((team) => ({ ...team, members: [...team.members] }))
  for (const id of missing) {
    let smallest = out[0]!
    for (const team of out) if (team.members.length < smallest.members.length) smallest = team
    smallest.members.push(id)
  }
  return out
}

/**
 * Why this composition cannot start, in plain language, or null when it can.
 * Validation lives at setup: the reducer still folds any team config safely.
 */
export function teamSetupProblem(teams: Team[], participants: string[]): string | null {
  if (teams.length < 2) return 'A team game needs at least two teams.'
  if (teams.some((team) => team.members.length === 0)) return 'Every team needs at least one player.'
  // A team id is a score-cell key, so one that collides with a player id would
  // write two different seats into the same cell.
  if (teams.some((team) => participants.includes(team.id))) return 'A team cannot use a player’s id.'
  const counts = new Map<string, number>()
  for (const team of teams) {
    for (const member of team.members) counts.set(member, (counts.get(member) ?? 0) + 1)
  }
  if ([...counts.values()].some((count) => count > 1)) return 'A player can only sit on one team.'
  if (participants.some((id) => !counts.has(id))) return 'Every player needs a team.'
  return null
}

export const teams: Element = { id: 'teams' }
