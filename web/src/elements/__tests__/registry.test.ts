import { describe, expect, it } from 'vitest'

import {
  ELEMENTS,
  ENGINE_DEFAULTS,
  ENGINE_SCORING,
  composeDefaults,
  composeOptions,
  elementById,
  hasElement,
  minPlayersFor,
  previewFor,
  type ElementUse,
} from '../index'
import { numberOption, toggleOption } from '../options'
import { TEMPLATES, configDefaults, elementsFor, templateById } from '../../templates'
import { Engines, Phases, type ActiveGame, type EngineKind } from '../../domain/types'

/**
 * The setup form each template shows, in order. The golden file pins the
 * resulting config values; this pins the form itself, so a reordered or dropped
 * option cannot slip through an object comparison that ignores key order.
 *
 * Hearts and Yahtzee gained fields when their inert options were implemented:
 * Hearts now exposes the win condition it pins to 'lowest', and Yahtzee names
 * its thirteen categories.
 */
const FORM: Record<string, string[]> = {
  generic: ['round_count', 'round_labels', 'delta_entry', 'win_condition', 'target_score'],
  oh_hell: ['round_progression', 'max_cards', 'scoring_preset', 'hook', 'zero_bid_bonus'],
  spades: ['round_progression', 'max_cards', 'fixed_rounds', 'scoring_preset', 'win_condition', 'game_over_at'],
  generic_round_ledger: ['win_condition', 'target_score', 'round_count', 'delta_entry'],
  team_round_ledger: ['win_condition', 'target_score', 'round_count', 'delta_entry'],
  hearts: ['queen_of_spades', 'shoot_the_moon', 'win_condition', 'game_over_at'],
  euchre: ['euchre_scoring', 'win_condition', 'game_over_at', 'round_count', 'delta_entry'],
  yahtzee: ['round_count', 'round_labels', 'bonus_above_63'],
  mtg_commander: ['starting_life', 'commander_damage', 'poison', 'all_eliminated'],
  life_counter: ['starting_life', 'quick_deltas', 'floor'],
  boss_pool: ['boss_pool', 'boss_name', 'starting_life', 'quick_deltas', 'floor'],
  race_to_target: ['starting_life', 'death_threshold', 'death_direction', 'quick_deltas'],
  poker: ['bank_mode', 'small_blind', 'big_blind', 'ante', 'denominations', 'allow_negative', 'starting_stack'],
  bank: ['bank_mode', 'small_blind', 'big_blind', 'ante', 'denominations', 'allow_negative', 'starting_stack'],
  chess: ['chess_clock', 'turn_seconds', 'increment_seconds', 'round_seconds', 'round_count', 'delta_entry'],
  cribbage: ['quick_deltas', 'skunk', 'double_skunk', 'entry_mode', 'win_condition', 'game_over_at'],
  wingspan: ['categories', 'round_count'],
  seven_wonders: ['categories', 'ages'],
  freeform: ['round_labels', 'delta_entry'],
}

function gameWith(engine: EngineKind, templateId: string): ActiveGame {
  return {
    game_id: 'g_test',
    template_id: templateId,
    engine,
    title: 'Test',
    config: {},
    participants: ['p_ana', 'p_bram'],
    dealer_index: 0,
    current_round: 1,
    round_phase: Phases.Scoring,
    rounds: [],
    counters: {},
    categories: {},
    clocks: {},
    started_at: '',
  }
}

describe('the registry', () => {
  it('resolves every element a template composes', () => {
    for (const template of TEMPLATES) {
      for (const use of template.elements) {
        expect(elementById(use.id), `${template.id} uses ${use.id}`).toBeDefined()
      }
    }
  })

  it('leaves no element unused', () => {
    const used = new Set(TEMPLATES.flatMap((t) => t.elements.map((u) => u.id)))
    for (const element of ELEMENTS) {
      // The engine fallbacks count as use too: an unknown template still runs.
      const fallback = Object.values(ENGINE_DEFAULTS).some((uses) => uses.some((u) => u.id === element.id))
      expect(used.has(element.id) || fallback, `${element.id} is composed by nobody`).toBe(true)
    }
  })

  it('names a scoring element for every engine the reducer accepts', () => {
    for (const engine of Object.values(Engines)) {
      expect(elementById(ENGINE_SCORING[engine]), engine).toBeDefined()
    }
  })
})

describe('template composition', () => {
  it('projects the setup form in the declared order', () => {
    for (const template of TEMPLATES) {
      expect(template.options.map((o) => o.key), template.id).toEqual(FORM[template.id])
    }
  })

  it('declares each option key at most once', () => {
    for (const template of TEMPLATES) {
      const keys = template.options.map((o) => o.key)
      expect(new Set(keys).size, template.id).toBe(keys.length)
    }
  })

  it('asks for two seats only where the composition needs them', () => {
    for (const template of TEMPLATES) {
      const needsTwo = template.engine === Engines.BidAndTrick || hasElement(template.elements, 'timer')
      expect(minPlayersFor(template.elements), template.id).toBe(needsTwo ? 2 : 1)
    }
  })

  it('offers a preview only where an element declares one', () => {
    for (const template of TEMPLATES) {
      const config = configDefaults(template, 4)
      const preview = previewFor(template.elements, config, 4)
      if (template.engine === Engines.BidAndTrick) {
        expect(preview).toMatch(/^\d+ rounds? · \d+ to \d+ cards$/)
      } else {
        expect(preview, template.id).toBeNull()
      }
    }
  })
})

describe('elementsFor', () => {
  it('uses the template composition when the catalog knows the game', () => {
    const game = gameWith(Engines.BidAndTrick, 'oh_hell')
    expect(elementsFor(game)).toBe(templateById('oh_hell')!.elements)
  })

  it('falls back to the engine when the template is not in this build', () => {
    for (const engine of Object.values(Engines)) {
      const game = gameWith(engine, 'a_preset_from_a_newer_build')
      expect(elementsFor(game)).toEqual(ENGINE_DEFAULTS[engine])
    }
  })

  it('falls back to an empty composition for an engine outside the catalog', () => {
    const game = { ...gameWith(Engines.RoundLedger, 'x'), engine: 'nonsense' as EngineKind }
    expect(elementsFor(game)).toEqual([])
  })
})

describe('template defaults', () => {
  it('keeps a pinned default only for a declared option', () => {
    const ohHell = templateById('oh_hell')!
    const template = {
      ...ohHell,
      elements: ohHell.elements.map((use) =>
        use.id === 'progression' ? { ...use, defaults: { max_cards: 7, typo_key: 3 } } : use,
      ),
    }
    const config = configDefaults(template, 4)
    expect(config.max_cards).toBe(7)
    expect(Object.hasOwn(config, 'typo_key')).toBe(false)
  })

  it('shares one round_count label across the templates that ask for one', () => {
    const labels = TEMPLATES.flatMap((t) => t.options.filter((o) => o.key === 'round_count').map((o) => o.label))
    expect(labels).toHaveLength(7)
    expect(new Set(labels).size).toBe(1)
  })
})

describe('composeDefaults', () => {
  const options = [numberOption('max_cards', 'Largest hand', 10, 1, 13), toggleOption('hook', 'Hook', true)]
  // 'win' declares no defaultsFor, so these cases isolate the override path from
  // the player-count defaults an element like progression contributes.
  const use = (defaults: Record<string, unknown>): ElementUse[] => [{ id: 'win', options, defaults }]

  it('clamps a numeric override into the declared bounds', () => {
    expect(composeDefaults(use({ max_cards: 99 }), options, 4).max_cards).toBe(13)
    expect(composeDefaults(use({ max_cards: -4 }), options, 4).max_cards).toBe(1)
  })

  it('ignores an override of the wrong type, an unknown key and an undeclared one', () => {
    const config = composeDefaults(use({ max_cards: '8', typo_key: 3, hook: 'yes' }), options, 4)
    expect(config.max_cards).toBe(10)
    expect(config.hook).toBe(true)
    expect(Object.hasOwn(config, 'typo_key')).toBe(false)
  })

  it('takes a boolean override for a toggle', () => {
    expect(composeDefaults(use({ hook: false }), options, 4).hook).toBe(false)
  })

  it('ignores an element id that is not registered', () => {
    expect(composeDefaults([{ id: 'not_an_element' }], options, 4)).toEqual({ max_cards: 10, hook: true })
    expect(composeOptions([{ id: 'not_an_element' }])).toEqual([])
  })

  it('lets a use hide an element options while keeping its rule', () => {
    expect(composeOptions([{ id: 'win', options: [] }])).toEqual([])
    expect(composeOptions([{ id: 'win' }]).map((o) => o.key)).toEqual(['win_condition', 'target_score'])
  })
})
