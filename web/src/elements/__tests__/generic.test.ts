// Phase 3: the configurable game. The composition is derived from the config, so
// every peer recovers it from canonical state alone; the starter presets must
// score identically to the code templates they replace.

import { describe, expect, it } from 'vitest'

import { applyEvent } from '../../domain/reduce'
import { newRoomState, newRoundData, type RoomState } from '../../domain/types'
import { HEARTS, WINGSPAN, configDefaults, elementsFor, genericTemplate } from '../../templates'
import { STARTER_PRESETS, starterByName } from '../../templates/presets'
import * as A from '../../state/actions'
import { categoryTallyView } from '../categories'
import { GENERIC_ID, genericConfig, genericEngine, genericProblem, genericUses, scoringModeOf } from '../generic'
import { roundLedgerView } from '../rounds'
import { game } from './helpers'

function run(state: RoomState, action: A.Action): void {
  applyEvent(state, A.toEvent('K7M9', 'cli_me', action))
}

function seated(...names: string[]): RoomState {
  const state = newRoomState('K7M9')
  for (const name of names) run(state, A.addPlayer(state, name))
  return state
}

describe('genericConfig', () => {
  it('stores only the keys that apply', () => {
    const config = genericConfig({})
    expect(config.scoring_mode).toBe('round_ledger')
    expect(config.delta_entry).toBe(true)
    expect(Object.hasOwn(config, 'game_over_at')).toBe(false)
    expect(Object.hasOwn(config, 'teams')).toBe(false)
    expect(Object.hasOwn(config, 'eliminate_at')).toBe(false)
    expect(Object.hasOwn(config, 'starting_life')).toBe(false)
  })

  it('a threshold that is switched off is absent, not zero', () => {
    expect(Object.hasOwn(genericConfig({ end_threshold: false, game_over_at: 0 }), 'game_over_at')).toBe(false)
    expect(genericConfig({ end_threshold: true, game_over_at: 100 }).game_over_at).toBe(100)
    // On with no value: the key stays absent and the setup guardrail says why.
    expect(Object.hasOwn(genericConfig({ end_threshold: true, game_over_at: '' }), 'game_over_at')).toBe(false)
  })

  it('drops teams from a life game rather than scoring one member for both', () => {
    const config = genericConfig({ scoring_mode: 'live_counter', teams_enabled: true, teams: [{ id: 't_1', members: ['p_ana'] }] })
    expect(Object.hasOwn(config, 'teams')).toBe(false)
    expect(Object.hasOwn(config, 'teams_enabled')).toBe(false)
    expect(config.starting_life).toBe(20)
  })

  it('keeps the partnerships a scoring game asked for', () => {
    const config = genericConfig({
      teams_enabled: true,
      teams: [{ id: 't_1', name: 'Us', color: 'navy', members: ['p_ana', 'p_bram'] }],
    })
    expect(config.teams).toEqual([{ id: 't_1', name: 'Us', color: 'navy', members: ['p_ana', 'p_bram'] }])
  })

  it('gives each mode its own parameters and no others', () => {
    const tally = genericConfig({ scoring_mode: 'category_tally', categories: ' food , eggs ', round_count: 4 })
    expect(tally.categories).toBe('food,eggs')
    expect(tally.round_count).toBe(4)
    expect(Object.hasOwn(tally, 'delta_entry')).toBe(false)

    const freeform = genericConfig({ scoring_mode: 'freeform', delta_entry: true })
    expect(freeform.delta_entry).toBe(false)

    const counter = genericConfig({ scoring_mode: 'live_counter', boss_pool: true, boss_name: 'Dragon' })
    expect(counter.boss_pool).toBe(true)
    expect(counter.boss_name).toBe('Dragon')
    expect(Object.hasOwn(counter, 'round_count')).toBe(false)
  })

  it('is idempotent: sanitizing a stored config changes nothing', () => {
    for (const preset of STARTER_PRESETS) {
      expect(genericConfig(preset.config), preset.name).toEqual(preset.config)
    }
  })
})

describe('genericUses', () => {
  const ids = (config: Record<string, unknown>) => genericUses(config).map((use) => use.id)

  it('composes the mode’s scoring element', () => {
    expect(ids(genericConfig({}))).toEqual(['rounds', 'win'])
    expect(ids(genericConfig({ scoring_mode: 'live_counter' }))).toEqual(['tracks', 'elimination', 'win'])
    expect(ids(genericConfig({ scoring_mode: 'category_tally' }))).toEqual(['categories', 'rounds', 'win'])
    expect(ids(genericConfig({ scoring_mode: 'freeform' }))).toEqual(['rounds', 'win'])
  })

  it('adds the toggles that were asked for', () => {
    expect(ids(genericConfig({ teams_enabled: true, dealer_rotation: true, elimination: true, eliminate_at: 100 }))).toEqual([
      'rounds',
      'elimination',
      'teams',
      'dealer',
      'win',
    ])
    expect(ids(genericConfig({ shoot_the_moon: true, bonus_above_63: true }))).toEqual([
      'moon',
      'rounds',
      'upper_bonus',
      'win',
    ])
  })

  it('offers the threshold field only when the threshold is on', () => {
    const off = genericTemplate(genericConfig({})).options.map((o) => o.key)
    const on = genericTemplate(genericConfig({ end_threshold: true, game_over_at: 100 })).options.map((o) => o.key)
    expect(off).not.toContain('game_over_at')
    expect(on).toContain('game_over_at')
  })

  it('resolves the engine from the mode', () => {
    expect(genericEngine(genericConfig({ scoring_mode: 'live_counter' }))).toBe('live_counter')
    expect(genericEngine(genericConfig({ scoring_mode: 'category_tally' }))).toBe('category_tally')
    expect(scoringModeOf({ scoring_mode: 'nonsense' })).toBe('round_ledger')
  })
})

describe('a generic game is interpretable from canonical state alone', () => {
  it('recovers the same composition on any peer', () => {
    const config = genericConfig({
      scoring_mode: 'round_ledger',
      teams_enabled: true,
      dealer_rotation: true,
      elimination: true,
      eliminate_at: 100,
      teams: [
        { id: 't_1', name: 'Us', color: 'navy', members: ['p_ana', 'p_bram'] },
        { id: 't_2', name: 'Them', color: 'ochre', members: ['p_cy', 'p_dov'] },
      ],
    })
    const g = game({ template_id: GENERIC_ID, engine: 'round_ledger', config })
    expect(elementsFor(g)).toEqual(genericUses(config))
    expect(elementsFor(g)).toEqual(genericTemplate(config).elements)
  })

  it('plays, scores and finishes through the real reducer', () => {
    const state = seated('Ana', 'Bram', 'Cy', 'Dov')
    const ids = state.player_order
    const config = genericConfig({
      game_title: 'House rules',
      teams_enabled: true,
      dealer_rotation: true,
      elimination: true,
      eliminate_at: 100,
      teams: [
        { id: 't_1', name: 'Us', color: 'navy', members: [ids[0], ids[1]] },
        { id: 't_2', name: 'Them', color: 'ochre', members: [ids[2], ids[3]] },
      ],
    })
    run(state, A.startGame(state, genericTemplate(config), ids, config))
    const g = state.active_game!
    expect(g.template_id).toBe(GENERIC_ID)
    expect(g.title).toBe('House rules')
    run(state, A.setCell(state, g, 't_1', 1, 100))
    run(state, A.setCell(state, g, 't_2', 1, 40))
    // Elimination and the dealer rotation are both live in the same game: t_1
    // reached the threshold, so both of its members sit out the next deal.
    expect(A.rotateDealer(g).payload.dealer_index).toBe(2)
    const view = roundLedgerView(g)
    expect(view.rows.map((row) => row.player_id)).toEqual(['t_1', 't_2'])
    run(state, A.finishGame(g))
    expect(state.completed_games[0].winners).toEqual([ids[0], ids[1]])
    expect(state.completed_games[0].teams).toHaveLength(2)
  })
})

describe('the setup guardrail', () => {
  it('refuses a combination with a plain-language reason, never coerces it', () => {
    expect(genericProblem({ win_condition: 'target_score', target_score: '' }, 2)).toMatch(/needs a target/)
    expect(genericProblem({ end_threshold: true, game_over_at: '' }, 2)).toMatch(/needs the threshold/)
    expect(genericProblem({ elimination: true }, 2)).toMatch(/needs a threshold/)
    expect(genericProblem({ scoring_mode: 'category_tally', categories: '' }, 2)).toMatch(/at least one category/)
    expect(genericProblem({ scoring_mode: 'category_tally', categories: 'food', shoot_the_moon: true }, 2)).toMatch(/round ledger/)
    expect(genericProblem({ scoring_mode: 'live_counter', bonus_above_63: true }, 2)).toMatch(/round ledger/)
    expect(genericProblem({}, 0)).toMatch(/at least one player/)
  })

  it('accepts the combinations that are legal', () => {
    expect(genericProblem({}, 2)).toBeNull()
    expect(genericProblem({ win_condition: 'lowest', elimination: true, eliminate_at: 100, eliminate_direction: 'at_or_below' }, 4)).toBeNull()
    expect(genericProblem({ scoring_mode: 'live_counter', elimination: true }, 2)).toBeNull()
    expect(genericProblem({ end_threshold: true, game_over_at: 100 }, 2)).toBeNull()
  })

  it('says why team life totals are not offered', () => {
    expect(genericProblem({ scoring_mode: 'live_counter', teams_enabled: true }, 2)).toMatch(/not supported yet/)
    // Sanitizing drops the teams rather than scoring one member's taps for both.
    expect(Object.hasOwn(genericConfig({ scoring_mode: 'live_counter', teams_enabled: true }), 'teams')).toBe(false)
  })

  it('refuses a race whose target is zero, which everybody has already reached', () => {
    expect(genericProblem({ scoring_mode: 'live_counter', death_direction: 'at_or_above', death_threshold: 0 }, 2)).toMatch(/target above zero/)
    expect(genericProblem({ scoring_mode: 'live_counter', death_direction: 'at_or_above' }, 2)).toMatch(/target above zero/)
    expect(genericProblem({ scoring_mode: 'live_counter', death_direction: 'at_or_above', death_threshold: 100 }, 2)).toBeNull()
    expect(genericProblem({ scoring_mode: 'live_counter', death_threshold: 0 }, 2)).toBeNull()
  })
})

describe('the starter presets score like the templates they replace', () => {
  // One room for both runs, so the player ids are the same and the comparison is
  // about the scoring, not about which ULIDs the roster happened to mint.
  function hearts(state: RoomState, ids: string[], kind: 'code' | 'preset'): ReturnType<typeof A.gameResult> {
    const preset = starterByName('Hearts')!
    const config = kind === 'code' ? configDefaults(HEARTS, 2) : preset.config
    const tpl = kind === 'code' ? HEARTS : genericTemplate(preset.config)
    run(state, A.startGame(state, tpl, ids, config))
    const g = state.active_game!
    run(state, A.setCell(state, g, ids[0], 1, -26))
    run(state, A.setCell(state, g, ids[1], 1, 13))
    return A.gameResult(g)
  }

  function wingspan(state: RoomState, ids: string[], kind: 'code' | 'preset'): ReturnType<typeof A.gameResult> {
    const preset = starterByName('Wingspan')!
    const config = kind === 'code' ? configDefaults(WINGSPAN, 2) : preset.config
    const tpl = kind === 'code' ? WINGSPAN : genericTemplate(preset.config)
    run(state, A.startGame(state, tpl, ids, config))
    const g = state.active_game!
    for (const category of categoryTallyView(g).categories) {
      run(state, A.bumpTrack(state, ids[0], category, 7))
      run(state, A.bumpTrack(state, ids[1], category, 4))
    }
    return A.gameResult(g)
  }

  it('Hearts: the moon still writes the negative total and lowest still wins', () => {
    const state = seated('Ana', 'Bram')
    const ids = state.player_order
    const code = hearts(state, ids, 'code')
    run(state, A.finishGame(state.active_game!))
    const preset = hearts(state, ids, 'preset')
    expect(preset).toEqual(code)
    expect(preset.winners).toEqual([ids[0]])
  })

  it('Wingspan: the round-bonus columns still expand and the sheet still sums', () => {
    const state = seated('Ana', 'Bram')
    const ids = state.player_order
    const code = wingspan(state, ids, 'code')
    run(state, A.finishGame(state.active_game!))
    const preset = wingspan(state, ids, 'preset')
    expect(preset).toEqual(code)
    expect(preset.final_scores[ids[0]]).toBe(7 * 7)
  })

  it('every starter is a generic config that starts and scores', () => {
    for (const preset of STARTER_PRESETS) {
      const state = seated('Ana', 'Bram')
      const ids = state.player_order
      run(state, A.startGame(state, genericTemplate(preset.config), ids, preset.config))
      const g = state.active_game!
      expect(g.template_id, preset.name).toBe(GENERIC_ID)
      expect(g.engine, preset.name).toBe(preset.engine)
      const result = A.gameResult(g)
      expect(Object.keys(result.final_scores).length, preset.name).toBeGreaterThan(0)
    }
  })

  it('a preset round-trips through the room and back into a game', () => {
    const state = seated('Ana', 'Bram')
    const preset = starterByName('Golf')!
    run(state, A.savePreset(preset.name, preset.engine, preset.config))
    expect(state.presets['Golf'].config).toEqual(preset.config)
    const stored = state.presets['Golf']
    run(state, A.startGame(state, genericTemplate(stored.config), state.player_order, stored.config))
    const g = state.active_game!
    expect(g.title).toBe('Golf')
    expect(roundLedgerView(g).rounds).toHaveLength(9)
    expect(g.config.win_condition).toBe('lowest')
    run(state, A.deletePreset('Golf'))
    expect(state.presets['Golf']).toBeUndefined()
  })

  it('preset actions are structural, so they clear the undo stack', () => {
    expect(A.savePreset('X', 'round_ledger', {}).undo).toBeNull()
    expect(A.deletePreset('X').undo).toBeNull()
    expect(A.savePreset('X', 'round_ledger', {}).payload).toEqual({ name: 'X', engine: 'round_ledger', config: {} })
  })
})

describe('the grid a generic ledger shows', () => {
  it('honours the declared round count and labels', () => {
    const config = genericConfig({ round_count: 3, round_labels: 'A,B,C' })
    const g = game({ template_id: GENERIC_ID, config, rounds: [newRoundData(1)] })
    const view = roundLedgerView(g)
    expect(view.rounds).toEqual([1, 2, 3])
  })
})
