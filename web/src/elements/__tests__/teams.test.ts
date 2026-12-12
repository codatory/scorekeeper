// Phase 2: partnerships as first-class seats. Membership is config, a team id is
// the entity key in the existing score maps, winners are expanded to players, and
// the composition is archived with the finished game.

import { describe, expect, it } from 'vitest'

import { newRoomState, newRoundData, type RoomState, type RoundData, type Team } from '../../domain/types'
import { teamRecords } from '../../domain/derive'
import { applyEvent } from '../../domain/reduce'
import { euchreJumps } from '../euchre'
import { roundPoints } from '../formula'
import { roundLedgerView } from '../rounds'
import { teamRound, teamRoundResults, wageringStandings, parseWageringConfig } from '../wagering'
import {
  aggregateToTeams,
  defaultTeams,
  entityIds,
  expandWinners,
  fillTeams,
  perPlayerScores,
  teamById,
  teamOfPlayer,
  teamSetupProblem,
  teamsOf,
} from '../teams'
import { EUCHRE, SPADES, TEAM_ROUND_LEDGER, configDefaults } from '../../templates'
import * as A from '../../state/actions'
import { game } from './helpers'

const NORTH: Team = { id: 't_north', name: 'North', color: 'navy', members: ['p_ana', 'p_bram'] }
const SOUTH: Team = { id: 't_south', name: 'South', color: 'ochre', members: ['p_cy', 'p_dov'] }

function teamGame(config: Record<string, unknown> = {}, partial = {}) {
  return game({
    template_id: 'team_round_ledger',
    engine: 'round_ledger',
    config: { teams: [NORTH, SOUTH], ...config },
    participants: ['p_ana', 'p_bram', 'p_cy', 'p_dov'],
    ...partial,
  })
}

function run(state: RoomState, action: A.Action): void {
  applyEvent(state, A.toEvent('K7M9', 'cli_me', action))
}

function seated(...names: string[]): RoomState {
  const state = newRoomState('K7M9')
  for (const name of names) run(state, A.addPlayer(state, name))
  return state
}

describe('teamsOf', () => {
  it('reads the declared partnerships', () => {
    expect(teamsOf({ teams: [NORTH, SOUTH] })).toEqual([NORTH, SOUTH])
    expect(teamById({ teams: [NORTH] }, 't_north')?.name).toBe('North')
    expect(teamOfPlayer({ teams: [NORTH, SOUTH] }, 'p_dov')?.id).toBe('t_south')
    expect(teamOfPlayer({}, 'p_ana')).toBeUndefined()
  })

  it('parses defensively: no id, no seat', () => {
    expect(teamsOf({})).toEqual([])
    expect(teamsOf({ teams: 'north' })).toEqual([])
    expect(teamsOf({ teams: [null, { name: 'No id' }, { id: '  ' }] })).toEqual([])
  })

  it('refuses an id the reducer could never score into', () => {
    expect(teamsOf({ teams: [{ id: 't:1', name: 'Colon', members: ['p_ana'] }] })).toEqual([])
  })

  it('drops a duplicate id, a duplicate member and a non-string member', () => {
    const teams = teamsOf({
      teams: [
        { id: 't_a', name: 'A', members: ['p_ana', 'p_ana', 42, '  '] },
        { id: 't_a', name: 'A again', members: ['p_bram'] },
      ],
    })
    expect(teams).toHaveLength(1)
    expect(teams[0].members).toEqual(['p_ana'])
  })

  it('falls back to the id when the name is blank, and bounds the composition', () => {
    expect(teamsOf({ teams: [{ id: 't_a', name: '  ', members: [] }] })[0].name).toBe('t_a')
    const many = Array.from({ length: 20 }, (_, n) => ({ id: `t_${n}`, name: `T${n}`, members: ['p_ana'] }))
    expect(teamsOf({ teams: many })).toHaveLength(8)
    const huge = { id: 't_a', members: Array.from({ length: 40 }, (_, n) => `p_${n}`) }
    expect(teamsOf({ teams: [huge] })[0].members).toHaveLength(16)
  })
})

describe('the scoring grid seats the partnerships', () => {
  it('shows team rows and reads team-id cells', () => {
    const g = teamGame({}, { rounds: [{ ...newRoundData(1), scores: { t_north: 2, t_south: 1 } }] })
    expect(entityIds(g)).toEqual(['t_north', 't_south'])
    const view = roundLedgerView(g)
    expect(view.rows.map((row) => row.player_id)).toEqual(['t_north', 't_south'])
    expect(view.rows.map((row) => row.total)).toEqual([2, 1])
    expect(view.leader?.player_ids).toEqual(['t_north'])
  })

  it('leaves a solo game exactly as it was', () => {
    const g = game({ rounds: [{ ...newRoundData(1), scores: { p_ana: 7 } }] })
    expect(entityIds(g)).toEqual(['p_ana', 'p_bram'])
    expect(roundLedgerView(g).rows.map((row) => row.player_id)).toEqual(['p_ana', 'p_bram'])
  })
})

describe('aggregation and expansion', () => {
  const config = { teams: [NORTH, SOUTH] }

  it('sums members into the team', () => {
    expect(aggregateToTeams(config, { p_ana: 3, p_bram: 4, p_cy: 1, p_dov: 2, p_ghost: 99 })).toEqual({
      t_north: 7,
      t_south: 3,
    })
  })

  it('gives every member their team total', () => {
    expect(perPlayerScores(config, { t_north: 7, t_south: 3 })).toEqual({
      p_ana: 7,
      p_bram: 7,
      p_cy: 3,
      p_dov: 3,
    })
  })

  it('expands winning teams to members in seating order', () => {
    const g = teamGame()
    expect(expandWinners(g, ['t_south'])).toEqual(['p_cy', 'p_dov'])
    expect(expandWinners(g, ['t_north', 't_south'])).toEqual(['p_ana', 'p_bram', 'p_cy', 'p_dov'])
  })

  it('passes a player id through and still credits a member outside the participants', () => {
    const g = teamGame({}, { participants: ['p_ana', 'p_bram', 'p_cy'] })
    expect(expandWinners(g, ['p_dov'])).toEqual(['p_dov'])
    expect(expandWinners(g, ['t_south'])).toEqual(['p_cy', 'p_dov'])
  })

  it('is a no-op for a solo game', () => {
    const g = game()
    expect(expandWinners(g, ['p_ana'])).toEqual(['p_ana'])
    expect(perPlayerScores({}, { p_ana: 5 })).toEqual({ p_ana: 5 })
    expect(aggregateToTeams({}, { p_ana: 5 })).toEqual({ p_ana: 5 })
  })
})

describe('the setup guardrail', () => {
  const seats = ['p_ana', 'p_bram', 'p_cy', 'p_dov']

  it('seats anyone the draft does not cover', () => {
    const draft = [
      { ...NORTH, members: ['p_ana'] },
      { ...SOUTH, members: ['p_cy'] },
    ]
    const filled = fillTeams(draft, seats)
    expect(filled.flatMap((team) => team.members).sort()).toEqual([...seats].sort())
    expect(teamSetupProblem(filled, seats)).toBeNull()
    // An untouched draft is left alone.
    expect(fillTeams([NORTH, SOUTH], seats)).toEqual([NORTH, SOUTH])
    expect(fillTeams([], seats)).toEqual(defaultTeams(seats))
  })

  it('starts from across-the-table partnerships', () => {
    expect(defaultTeams(seats)).toEqual([
      { id: 't_1', name: 'Team 1', color: 'burgundy', members: ['p_ana', 'p_cy'] },
      { id: 't_2', name: 'Team 2', color: 'navy', members: ['p_bram', 'p_dov'] },
    ])
    expect(teamSetupProblem(defaultTeams(seats), seats)).toBeNull()
  })

  it('says why a composition cannot start, in plain language', () => {
    expect(teamSetupProblem([NORTH], seats)).toMatch(/at least two teams/)
    expect(teamSetupProblem([NORTH, { ...SOUTH, members: [] }], seats)).toMatch(/at least one player/)
    expect(teamSetupProblem([NORTH, { ...SOUTH, members: ['p_cy', 'p_dov', 'p_ana'] }], seats)).toMatch(/one team/)
    expect(teamSetupProblem([NORTH, { ...SOUTH, members: ['p_cy'] }], seats)).toMatch(/needs a team/)
    expect(teamSetupProblem([{ ...NORTH, id: 'p_ana' }, SOUTH], seats)).toMatch(/cannot use a player/)
  })
})

describe('the finish credits people and archives the partnership', () => {
  it('expands the winners and writes each member their team total', () => {
    const g = teamGame({}, { rounds: [{ ...newRoundData(1), scores: { t_north: 2, t_south: 1 } }] })
    expect(A.gameResult(g)).toEqual({
      winners: ['p_ana', 'p_bram'],
      final_scores: { p_ana: 2, p_bram: 2, p_cy: 1, p_dov: 1 },
    })
  })

  it('books the individuals and keeps the composition for the night', () => {
    const state = seated('Ana', 'Bram', 'Cy', 'Dov')
    const ids = state.player_order
    const teams: Team[] = [
      { id: 't_north', name: 'North', color: 'navy', members: [ids[0], ids[1]] },
      { id: 't_south', name: 'South', color: 'ochre', members: [ids[2], ids[3]] },
    ]
    run(state, A.startGame(state, EUCHRE, ids, { ...configDefaults(EUCHRE, 4), teams }))
    const g = state.active_game!
    run(state, A.setCell(state, g, 't_north', 1, 4))
    run(state, A.setCell(state, g, 't_south', 1, 1))
    run(state, A.finishGame(g))

    expect(state.evening_ledger[ids[0]]).toMatchObject({ wins: 1, losses: 0, games_played: 1 })
    expect(state.evening_ledger[ids[2]]).toMatchObject({ wins: 0, losses: 1, games_played: 1 })
    expect(state.completed_games[0].teams).toEqual(teams)
    expect(state.completed_games[0].winners).toEqual([ids[0], ids[1]])
  })

  it('keeps individual records sane when a solo game follows', () => {
    const state = seated('Ana', 'Bram', 'Cy', 'Dov')
    const ids = state.player_order
    const teams: Team[] = [
      { id: 't_north', name: 'North', color: 'navy', members: [ids[0], ids[1]] },
      { id: 't_south', name: 'South', color: 'ochre', members: [ids[2], ids[3]] },
    ]
    run(state, A.startGame(state, EUCHRE, ids, { ...configDefaults(EUCHRE, 4), teams }))
    run(state, A.setCell(state, state.active_game!, 't_north', 1, 4))
    run(state, A.finishGame(state.active_game!))
    run(state, A.startGame(state, TEAM_ROUND_LEDGER, ids, { ...configDefaults(TEAM_ROUND_LEDGER, 4), teams: [] }))
    run(state, A.setCell(state, state.active_game!, ids[2], 1, 9))
    run(state, A.finishGame(state.active_game!))

    expect(state.evening_ledger[ids[2]]).toMatchObject({ wins: 1, losses: 1, games_played: 2 })
    expect(state.completed_games[1].teams).toEqual([])
  })
})

describe('rotating partnerships', () => {
  it('records each composition separately', () => {
    const state = seated('Ana', 'Bram', 'Cy', 'Dov')
    const ids = state.player_order
    const first: Team[] = [
      { id: 't_north', name: 'North', color: 'navy', members: [ids[0], ids[1]] },
      { id: 't_south', name: 'South', color: 'ochre', members: [ids[2], ids[3]] },
    ]
    const second: Team[] = [
      { id: 't_east', name: 'East', color: 'forest', members: [ids[0], ids[2]] },
      { id: 't_west', name: 'West', color: 'plum', members: [ids[1], ids[3]] },
    ]
    run(state, A.startGame(state, EUCHRE, ids, { ...configDefaults(EUCHRE, 4), teams: first }))
    run(state, A.setCell(state, state.active_game!, 't_north', 1, 4))
    run(state, A.finishGame(state.active_game!))
    run(state, A.startGame(state, EUCHRE, ids, { ...configDefaults(EUCHRE, 4), teams: second }))
    run(state, A.setCell(state, state.active_game!, 't_west', 1, 4))
    run(state, A.finishGame(state.active_game!))

    const records = teamRecords(state)
    expect(records).toHaveLength(4)
    const north = records.find((r) => r.key === [ids[0], ids[1]].sort().join('|'))!
    expect(north).toMatchObject({ name: 'North', wins: 1, losses: 0, games_played: 1 })
    const east = records.find((r) => r.key === [ids[0], ids[2]].sort().join('|'))!
    expect(east).toMatchObject({ name: 'East', wins: 0, losses: 1, games_played: 1 })
  })

  it('credits a partnership when any of its members is credited, and counts a composition once', () => {
    const state = seated('Ana', 'Bram', 'Cy', 'Dov')
    const ids = state.player_order
    const north: Team = { id: 't_north', name: 'North', color: 'navy', members: [ids[0], ids[1]] }
    const south: Team = { id: 't_south', name: 'South', color: 'ochre', members: [ids[2], ids[3]] }
    run(state, A.startGame(state, EUCHRE, ids, { ...configDefaults(EUCHRE, 4), teams: [north, south] }))
    run(state, A.setCell(state, state.active_game!, 't_north', 1, 4))
    run(state, A.finishGame(state.active_game!))
    // An archive carrying the same membership twice, and a winners list naming
    // only one member of the winning side.
    const archived = state.completed_games[0]
    archived.teams = [north, { ...north, id: 't_north_again' }, south]
    archived.winners = [ids[0]]
    const records = teamRecords(state)
    const northRecord = records.find((r) => r.key === [ids[0], ids[1]].sort().join('|'))!
    expect(northRecord).toMatchObject({ wins: 1, losses: 0, games_played: 1 })
    expect(records.find((r) => r.key === [ids[2], ids[3]].sort().join('|'))).toMatchObject({ wins: 0, losses: 1 })
  })

  it('names an unnamed partnership from its members, not its raw key', () => {
    const state = seated('Ana', 'Bram')
    const ids = state.player_order
    run(state, A.startGame(state, EUCHRE, ids, {
      ...configDefaults(EUCHRE, 2),
      teams: [{ id: 't_a', name: 'Us', color: '', members: ids }],
    }))
    run(state, A.finishGame(state.active_game!))
    // An archive written without a name -- an older client, or a hand-authored
    // snapshot. The client's own parser would have substituted the id.
    state.completed_games[0].teams[0].name = ''
    expect(teamRecords(state)[0].name).toBe('Ana & Bram')
  })

  it('merges the same membership under its latest name', () => {
    const state = seated('Ana', 'Bram')
    const ids = state.player_order
    const members = [ids[0], ids[1]]
    for (const name of ['North', 'Us']) {
      run(state, A.startGame(state, EUCHRE, ids, {
        ...configDefaults(EUCHRE, 2),
        teams: [{ id: 't_a', name, color: 'navy', members }, { id: 't_b', name: 'Them', color: 'ochre', members: [] }],
      }))
      run(state, A.setCell(state, state.active_game!, 't_a', 1, 4))
      run(state, A.finishGame(state.active_game!))
    }
    const records = teamRecords(state)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ name: 'Us', wins: 2, games_played: 2 })
  })
})

describe('Spades scores the partnership', () => {
  const spadesConfig = { ...configDefaults(SPADES, 4), teams: [NORTH, SOUTH] }

  function spades(rounds: RoundData[]) {
    return game({
      template_id: 'spades',
      engine: 'bid_and_trick',
      config: spadesConfig,
      participants: ['p_ana', 'p_bram', 'p_cy', 'p_dov'],
      rounds,
    })
  }

  function round(n: number, bids: Record<string, number>, tricks: Record<string, number>): RoundData {
    return { ...newRoundData(n), bids, tricks }
  }

  it('deals a full hand every round', () => {
    const config = parseWageringConfig(spadesConfig)
    expect(config.round_progression).toBe('fixed')
    expect(config.max_cards).toBe(13)
  })

  it('lets one partner carry the other: the team makes its combined bid', () => {
    const g = spades([round(1, { p_ana: 3, p_bram: 2, p_cy: 3, p_dov: 2 }, { p_ana: 1, p_bram: 4, p_cy: 2, p_dov: 2 })])
    expect(teamRound(g, 1, 't_north')).toEqual({ bid: 5, tricks: 5 })
    const results = teamRoundResults(g, parseWageringConfig(spadesConfig))
    expect(results.find((r) => r.team_id === 't_north')).toMatchObject({ made: true, points: 50, bags: 0 })
    // Ana fell short on her own bid but the team made it, so she scores +30.
    expect(roundPoints(3, 1, parseWageringConfig(spadesConfig), { bid: 5, tricks: 5 })).toBe(30)
  })

  it('scores a nil as the side bet it is, either way', () => {
    const made = spades([round(1, { p_ana: 0, p_bram: 3, p_cy: 3, p_dov: 2 }, { p_ana: 0, p_bram: 3, p_cy: 2, p_dov: 2 })])
    const failed = spades([round(1, { p_ana: 0, p_bram: 3, p_cy: 3, p_dov: 2 }, { p_ana: 1, p_bram: 3, p_cy: 2, p_dov: 2 })])
    const config = parseWageringConfig(spadesConfig)
    expect(teamRoundResults(made, config).find((r) => r.team_id === 't_north')?.points).toBe(130)
    // A failed nil costs 100, and its trick still counts against the team.
    expect(teamRoundResults(failed, config).find((r) => r.team_id === 't_north')?.points).toBe(-70)
  })

  it('misses the combined bid as a team', () => {
    const g = spades([round(1, { p_ana: 3, p_bram: 2, p_cy: 3, p_dov: 2 }, { p_ana: 1, p_bram: 1, p_cy: 4, p_dov: 4 })])
    const results = teamRoundResults(g, parseWageringConfig(spadesConfig))
    expect(results.find((r) => r.team_id === 't_north')).toMatchObject({ made: false, points: -50 })
    expect(results.find((r) => r.team_id === 't_south')).toMatchObject({ made: true, points: 50, bags: 3 })
  })

  it('carries bags across rounds and charges 100 at ten', () => {
    const config = parseWageringConfig(spadesConfig)
    // Bid 2, took 12: ten bags in one hand costs the 100 immediately.
    const one = spades([round(1, { p_ana: 1, p_bram: 1, p_cy: 1, p_dov: 1 }, { p_ana: 11, p_bram: 1, p_cy: 1, p_dov: 1 })])
    expect(wageringStandings(one, config).find((r) => r.player_id === 't_north')).toMatchObject({ total: -80, bags: 0 })

    // Five bags a hand: the penalty lands in the second round, not the first.
    const two = spades([
      round(1, { p_ana: 1, p_bram: 1, p_cy: 1, p_dov: 1 }, { p_ana: 6, p_bram: 1, p_cy: 1, p_dov: 1 }),
      round(2, { p_ana: 1, p_bram: 1, p_cy: 1, p_dov: 1 }, { p_ana: 6, p_bram: 1, p_cy: 1, p_dov: 1 }),
    ])
    const standings = wageringStandings(two, config)
    expect(standings.find((r) => r.player_id === 't_north')).toMatchObject({ total: -60, bags: 0, scored_rounds: 2 })
    const results = teamRoundResults(two, config).filter((r) => r.team_id === 't_north')
    expect(results.map((r) => r.points)).toEqual([20, -80])
  })

  it('skips a round nobody has finished entering', () => {
    const g = spades([round(1, { p_ana: 3, p_bram: 2, p_cy: 3, p_dov: 2 }, { p_ana: 1 })])
    expect(teamRound(g, 1, 't_north')).toBeNull()
    expect(wageringStandings(g, parseWageringConfig(spadesConfig)).every((row) => row.scored_rounds === 0)).toBe(true)
  })

  it('crowns the partnership and credits its members', () => {
    const g = spades([round(1, { p_ana: 3, p_bram: 2, p_cy: 3, p_dov: 2 }, { p_ana: 3, p_bram: 2, p_cy: 1, p_dov: 1 })])
    expect(A.gameResult(g)).toEqual({
      winners: ['p_ana', 'p_bram'],
      final_scores: { p_ana: 50, p_bram: 50, p_cy: -50, p_dov: -50 },
    })
  })
})

describe('Euchre', () => {
  it('offers the points one hand can be worth', () => {
    expect(euchreJumps({})).toEqual([1, 2, 4])
    expect(euchreJumps({ euchre_scoring: 'loner_two' })).toEqual([1, 2])
    expect(euchreJumps({ euchre_scoring: 'nonsense' })).toEqual([1, 2, 4])
  })

  it('ends play at ten without picking the winner for you', () => {
    const config = configDefaults(EUCHRE, 4)
    expect(config.game_over_at).toBe(10)
    expect(config.win_condition).toBe('highest')
  })
})
