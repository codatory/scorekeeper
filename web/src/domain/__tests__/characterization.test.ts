// Characterization harness for the derived layer.
//
// The golden file was captured from the pre-refactor implementation: eight
// templates x three seat counts, each driven through the real reducer with a
// fixed event script, recording the composed config, the engine's derived view,
// gameResult and the archived ledger. The element extraction must not move any
// of these numbers. A deliberate rule change updates the golden in the same
// commit and says so.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { TEMPLATES, configDefaults, type GameTemplate } from '../../templates'
import { applyEvent } from '../reduce'
import {
  EventTypes,
  newRoomState,
  type ActiveGame,
  type EventType,
  type RoomState,
  type ScoreEvent,
} from '../types'
import { categoryTallyView } from '../../elements/categories'
import { cardProgression, roundCount } from '../../elements/progression'
import { roundLedgerView } from '../../elements/rounds'
import { liveCounterView } from '../../elements/tracks'
import { bankView } from '../../elements/bank'
import { timerView } from '../../elements/timer'
import { cribbageView } from '../../elements/cribbage'
import { parseWageringConfig, wageringRoundView, wageringStandings } from '../../elements/wagering'
import { defaultTeams, entityIds, teamsOf } from '../../elements/teams'
import { gameResult } from '../../state/actions'

const NAMES = ['Ana Bo', 'Bram Cai', 'Cyd Dee', 'Dov Eli', 'Eli Fox']
const IDS = ['p_ana', 'p_bram', 'p_cyd', 'p_dov', 'p_eli']
const COUNTS = [2, 4, 5]

interface Golden {
  config: Record<string, unknown>
  progression?: number[]
  round_count?: number
  round_view?: unknown
  standings?: unknown
  view?: unknown
  timer_view?: unknown
  cribbage_view?: unknown
  result: { winners: string[]; final_scores: Record<string, number> }
  completed_games: unknown
  evening_ledger: unknown
}

const golden = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, 'characterization.golden.json'), 'utf8'),
) as Record<string, Record<string, Golden>>

/**
 * The script is deterministic by construction: fixed event ids and timestamps,
 * no ulid() and no clock, so the golden is reproducible on any machine.
 */
class Script {
  state: RoomState
  private counter = 0

  constructor(count: number) {
    this.state = newRoomState('K7M9')
    for (let i = 0; i < count; i++) {
      this.emit(EventTypes.PlayerUpsert, {
        player: { id: IDS[i], name: NAMES[i], color: 'navy', active: true },
      })
    }
  }

  emit(type: EventType, payload: Record<string, unknown>): void {
    this.counter += 1
    const event: ScoreEvent = {
      event_id: `01CHAR${String(this.counter).padStart(20, '0')}`,
      room_code: 'K7M9',
      seq: this.counter,
      actor_id: 'cli_char',
      type,
      payload,
    }
    applyEvent(this.state, event)
  }

  start(template: GameTemplate, count: number, config: Record<string, unknown>): ActiveGame {
    this.emit(EventTypes.GameStarted, {
      game_id: 'g_char',
      template_id: template.id,
      engine: template.engine,
      title: template.title,
      config,
      participants: IDS.slice(0, count),
      dealer_index: 0,
      current_round: 1,
      round_phase: template.engine === 'bid_and_trick' ? 'bidding' : 'scoring',
      started_at: '2026-12-11T12:00:00.000Z',
    })
    return this.state.active_game!
  }

  field(round: number, player: string, name: string, value: unknown): void {
    this.emit(EventTypes.RoundFieldSet, { round, player_id: player, field: name, value })
  }

  wagering(count: number): void {
    const ids = IDS.slice(0, count)
    // Round 1 deals one card: the first seat bids it, everyone else bids zero.
    ids.forEach((id, i) => this.field(1, id, 'bid', i === 0 ? 1 : 0))
    this.emit(EventTypes.RoundStateSet, { round_phase: 'scoring' })
    ids.forEach((id, i) => this.field(1, id, 'tricks', i === 0 ? 1 : 0))
    this.emit(EventTypes.RoundStateSet, { current_round: 2, round_phase: 'bidding', dealer_index: 1 })
    // Round 2 deals two cards: the first two seats bid one each.
    ids.forEach((id, i) => this.field(2, id, 'bid', i < 2 ? 1 : 0))
    this.field(2, ids[0], 'note', 'tight hand')
    this.emit(EventTypes.RoundStateSet, { round_phase: 'scoring' })
    ids.forEach((id, i) => this.field(2, id, 'tricks', i === 0 ? 2 : 0))
  }

  liveCounter(count: number): void {
    // The first life tap is an absolute write: the 40 is a template default, not state.
    this.emit(EventTypes.ScoreSet, { player_id: IDS[0], track: 'life', value: 37 })
    this.emit(EventTypes.ScoreDelta, { player_id: IDS[0], track: 'life', delta: -5 })
    this.emit(EventTypes.ScoreDelta, { player_id: IDS[1], track: 'poison', delta: 10 })
    this.emit(EventTypes.ScoreDelta, { player_id: IDS[1], track: 'commander', delta: 7 })
    if (count > 2) this.emit(EventTypes.ScoreDelta, { player_id: IDS[2], track: 'life', delta: -1 })
  }

  categories(game: ActiveGame, seats: string[]): void {
    // Tap the categories the derived sheet actually shows, which is what the UI
    // writes -- a declared round count expands the round-bonus category.
    for (const category of categoryTallyView(game).categories) {
      for (let i = 0; i < seats.length; i++) {
        this.emit(EventTypes.ScoreDelta, { player_id: seats[i], track: category, delta: (i + 1) * 3 })
      }
    }
  }

  bank(ids: string[]): void {
    for (const id of ids) this.emit(EventTypes.ScoreDelta, { player_id: id, track: 'buy_in', delta: 100 })
    this.emit(EventTypes.ScoreDelta, { player_id: ids[0], track: 'bet_1', delta: 40 })
    this.emit(EventTypes.ScoreDelta, { player_id: ids[1], track: 'bet_1', delta: 40 })
    if (ids[2] !== undefined) this.emit(EventTypes.ScoreSet, { player_id: ids[2], track: 'fold_1', value: 1 })
    this.emit(EventTypes.ScoreDelta, { player_id: ids[0], track: 'won_1', delta: 80 })
    this.emit(EventTypes.ScoreDelta, { player_id: ids[0], track: 'xfer_out', delta: 25 })
    this.emit(EventTypes.ScoreDelta, { player_id: ids[1], track: 'xfer_in', delta: 25 })
  }

  cribbage(ids: string[]): void {
    // Ana pegs to 121; Bram is left on 70 -- past the double-skunk line, short of
    // the skunk line, so the margin is a skunk.
    for (const delta of [26, 25, 25, 25, 20]) {
      this.emit(EventTypes.ScoreDelta, { player_id: ids[0], track: 'points', delta })
    }
    for (const delta of [25, 25, 20]) {
      this.emit(EventTypes.ScoreDelta, { player_id: ids[1], track: 'points', delta })
    }
    this.emit(EventTypes.RoundStateSet, { dealer_index: 1 })
  }

  clocks(seats: string[]): void {
    const pair = seats.slice(0, 2)
    for (const id of pair) {
      this.emit(EventTypes.ClockSet, { player_id: id, remaining_ms: 300000, started_at: 0, increment_ms: 5000 })
    }
    if (pair[0] === undefined || pair[1] === undefined) return
    this.emit(EventTypes.ClockSet, { player_id: pair[0], remaining_ms: 300000, started_at: 1765500000000, increment_ms: 5000 })
    this.emit(EventTypes.ClockSet, { player_id: pair[0], remaining_ms: 295000, started_at: 0, increment_ms: 5000 })
    this.emit(EventTypes.ClockSet, { player_id: pair[1], remaining_ms: 300000, started_at: 1765500010000, increment_ms: 5000 })
  }

  ledger(seats: string[]): void {
    for (let round = 1; round <= 3; round++) {
      for (let i = 0; i < seats.length; i++) {
        this.emit(EventTypes.ScoreSet, { round, player_id: seats[i], value: round * 10 + i * 3 })
      }
    }
    this.emit(EventTypes.ScoreDelta, { round: 2, player_id: seats[0], delta: 5 })
    this.emit(EventTypes.RoundStateSet, { current_round: 3 })
  }
}

function capture(template: GameTemplate, count: number): Golden {
  const script = new Script(count)
  const ids = IDS.slice(0, count)
  // A team game's partnerships come from the setup editor, not from the
  // composition's defaults, so the harness supplies the same across-the-table
  // split the form starts with.
  const usesTeams = template.elements.some((use) => use.id === 'teams')
  const config = usesTeams ? { ...configDefaults(template, count), teams: defaultTeams(ids) } : configDefaults(template, count)
  const game = script.start(template, count, config)
  const seats = entityIds(game)

  switch (template.engine) {
    case 'bid_and_trick':
      script.wagering(count)
      break
    case 'live_counter':
      if (template.elements.some((use) => use.id === 'cribbage')) script.cribbage(ids)
      else script.liveCounter(count)
      break
    case 'category_tally':
      script.categories(game, seats)
      break
    case 'bank':
      script.bank(ids)
      break
    default:
      script.ledger(seats)
  }
  if (template.elements.some((use) => use.id === 'timer')) script.clocks(ids)

  const out: Golden = { config, result: { winners: [], final_scores: {} }, completed_games: null, evening_ledger: null }
  const current = script.state.active_game!
  switch (template.engine) {
    case 'bid_and_trick': {
      const parsed = parseWageringConfig(current.config)
      out.progression = cardProgression(parsed)
      out.round_count = roundCount(parsed)
      out.round_view = wageringRoundView(current, current.current_round, parsed)
      out.standings = wageringStandings(current, parsed)
      break
    }
    case 'live_counter':
      out.view = liveCounterView(current)
      break
    case 'category_tally':
      out.view = categoryTallyView(current)
      break
    case 'bank':
      out.view = bankView(current)
      break
    default:
      out.view = roundLedgerView(current)
  }

  out.result = gameResult(current)
  if (template.elements.some((use) => use.id === 'timer')) {
    // A fixed now: the countdown is derived from wall-clock, and the golden has
    // to be deterministic. Five seconds into the second seat's turn.
    out.timer_view = timerView(current, 1765500015000)
  }
  if (template.elements.some((use) => use.id === 'cribbage')) out.cribbage_view = cribbageView(current)
  script.emit(EventTypes.GameFinished, {
    game_id: current.game_id,
    winners: out.result.winners,
    final_scores: out.result.final_scores,
    // What finishGame sends: the composition is archived with the game.
    teams: teamsOf(current.config),
    finished_at: '2026-12-11T13:00:00.000Z',
  })
  out.completed_games = script.state.completed_games
  out.evening_ledger = script.state.evening_ledger
  return out
}

describe('the derived layer matches the captured golden', () => {
  for (const template of TEMPLATES) {
    for (const count of COUNTS) {
      it(`${template.id} with ${count} seats`, () => {
        expect(capture(template, count)).toEqual(golden[template.id][String(count)])
      })
    }
  }

  it('covers every template in the catalog', () => {
    expect(Object.keys(golden).sort()).toEqual(TEMPLATES.map((t) => t.id).sort())
  })
})
