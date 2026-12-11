// Phase 0/1's parameterized counter: the thresholds, tap amounts and bounds a
// generic HP game declares, and the dealer rotation that skips eliminated seats.
// All derived or config-level -- no event type and no canonical state moves.

import { describe, expect, it } from 'vitest'

import { newRoundData } from '../../domain/types'
import { nextDealerIndex } from '../dealer'
import {
  eliminatedByScore,
  eliminationWinners,
  isOut,
  isRace,
  outLabel,
  outSeats,
  parseThresholds,
  thresholdsOf,
} from '../elimination'
import { LIFE_COUNTER, MTG_COMMANDER, configDefaults } from '../../templates'
import { BOSS_SEAT_ID, bossSeatOf, clampTrackValue, liveCounterView, quickDeltasOf, tracks } from '../tracks'
import { game } from './helpers'

function counter(config: Record<string, unknown>, counters: Record<string, Record<string, number>> = {}) {
  return game({ template_id: 'life_counter', engine: 'live_counter', config, counters })
}

describe('quick taps', () => {
  it('keeps the Commander jumps when the game declares none', () => {
    expect(quickDeltasOf({})).toEqual([-10, -5, -3, -1, 1, 5])
    expect(quickDeltasOf({ quick_deltas: '' })).toEqual([-10, -5, -3, -1, 1, 5])
    expect(quickDeltasOf({ quick_deltas: [] })).toEqual([-10, -5, -3, -1, 1, 5])
  })

  it('reads a comma string and an already-split list the same', () => {
    expect(quickDeltasOf({ quick_deltas: '-5,-1,+1,+5' })).toEqual([-5, -1, 1, 5])
    expect(quickDeltasOf({ quick_deltas: ['-5', -1, 1, '5'] })).toEqual([-5, -1, 1, 5])
  })

  it('drops a zero, a duplicate and a jump no button can hold', () => {
    expect(quickDeltasOf({ quick_deltas: '0,-1,-1,1000,2' })).toEqual([-1, 2])
  })

  it('bounds the count a peer event can declare', () => {
    const many = Array.from({ length: 40 }, (_, n) => n + 1).join(',')
    expect(quickDeltasOf({ quick_deltas: many })).toHaveLength(12)
  })
})

describe('floor and ceiling', () => {
  it('clamps the primary counter only', () => {
    const config = { floor: 0, ceiling: 40 }
    expect(clampTrackValue(config, 'life', -3)).toBe(0)
    expect(clampTrackValue(config, 'life', 45)).toBe(40)
    expect(clampTrackValue(config, 'poison', 45)).toBe(45)
  })

  it('leaves a counter with no declared bounds alone', () => {
    expect(clampTrackValue({}, 'life', -3)).toBe(-3)
    expect(clampTrackValue({ floor: 0 }, 'life', 1000)).toBe(1000)
  })

  it('does not rescue a non-finite value: the reducer refuses it loudly', () => {
    expect(clampTrackValue({ floor: 0 }, 'life', NaN)).toBeNaN()
  })
})

describe('lethal thresholds', () => {
  it('keeps life at zero and poison at ten for a game that declares nothing', () => {
    expect(thresholdsOf({ poison: true })).toEqual([
      { track: 'life', value: 0, direction: 'at_or_below' },
      { track: 'poison', value: 10, direction: 'at_or_above' },
    ])
    expect(thresholdsOf({})).toEqual([{ track: 'life', value: 0, direction: 'at_or_below' }])
  })

  it('takes the threshold and direction from config', () => {
    expect(thresholdsOf({ death_threshold: 5, death_direction: 'at_or_above' })).toEqual([
      { track: 'life', value: 5, direction: 'at_or_above' },
    ])
  })

  it('parses the named-counter field and lets it override a default', () => {
    expect(parseThresholds('poison>=15, stamina<=0')).toEqual([
      { track: 'poison', value: 15, direction: 'at_or_above' },
      { track: 'stamina', value: 0, direction: 'at_or_below' },
    ])
    expect(thresholdsOf({ poison: true, thresholds: 'poison>=15' })).toEqual([
      { track: 'life', value: 0, direction: 'at_or_below' },
      { track: 'poison', value: 15, direction: 'at_or_above' },
    ])
  })

  it('skips an entry without a comparison or a number', () => {
    expect(parseThresholds('poison, >=10, foo>=bar, <=3')).toEqual([])
    expect(parseThresholds(null)).toEqual([])
    expect(parseThresholds(42)).toEqual([])
  })

  it('badges a track that exists and crossed, and only that track', () => {
    const config = { thresholds: 'stamina<=0' }
    const row = { player_id: 'p_ana', tracks: [{ name: 'stamina', value: 0, from_template: false }] }
    expect(isOut(row, config)).toBe(true)
    expect(isOut({ player_id: 'p_ana', tracks: [] }, config)).toBe(false)
  })

  it('reads a missing track as zero for the finish rule, as it always has', () => {
    const rows = liveCounterView(counter({ starting_life: 20 }, { p_ana: { life: 0 } })).rows
    // Bram never tapped: his 20 is a template default, so he is alive.
    expect(rows.filter((row) => isOut(row, { starting_life: 20 })).map((row) => row.player_id)).toEqual(['p_ana'])
  })
})

describe('a race counts up', () => {
  it('reads the direction as reaching the target, not dying', () => {
    expect(isRace({ death_direction: 'at_or_above' })).toBe(true)
    expect(isRace({})).toBe(false)
    expect(outLabel({ death_direction: 'at_or_above' })).toBe('reached')
    expect(outLabel({})).toBe('out')
  })

  it('credits whoever reached the target first', () => {
    const g = counter(
      { starting_life: 0, death_threshold: 100, death_direction: 'at_or_above' },
      { p_ana: { life: 100 }, p_bram: { life: 40 } },
    )
    expect(eliminationWinners(g, ['p_bram'])).toEqual(['p_ana'])
  })

  it('falls back to the leader while nobody has reached it', () => {
    const g = counter({ starting_life: 0, death_threshold: 100, death_direction: 'at_or_above' }, { p_ana: { life: 40 } })
    expect(eliminationWinners(g, ['p_ana'])).toEqual(['p_ana'])
  })
})

describe('a boss pool is one shared counter', () => {
  const config = { boss_pool: true, boss_name: 'The Dragon', starting_life: 100 }

  it('seats the table-owned counter instead of the players', () => {
    const view = liveCounterView(counter(config))
    expect(view.rows.map((row) => row.player_id)).toEqual([BOSS_SEAT_ID])
    expect(view.rows[0].tracks[0]).toEqual({ name: 'life', value: 100, from_template: true })
    expect(bossSeatOf(config)).toEqual({ id: BOSS_SEAT_ID, name: 'The Dragon', color: 'burgundy' })
  })

  it('names the counter Boss when the field is blank', () => {
    expect(bossSeatOf({ boss_pool: true, boss_name: '  ' })?.name).toBe('Boss')
    expect(bossSeatOf({})).toBeNull()
  })

  it('is not a competitor: the boss has no final score', () => {
    expect(tracks.scores!(counter(config, { [BOSS_SEAT_ID]: { life: 40 } }))).toEqual({})
  })

  it('credits the whole table when it dies, and nobody while it lives', () => {
    const alive = counter(config, { [BOSS_SEAT_ID]: { life: 40 } })
    const dead = counter(config, { [BOSS_SEAT_ID]: { life: 0 } })
    expect(eliminationWinners(alive, [])).toEqual([])
    expect(eliminationWinners(dead, [])).toEqual(['p_ana', 'p_bram'])
  })
})

describe('Commander is unchanged by the parameterization', () => {
  const config = configDefaults(MTG_COMMANDER, 2)

  it('still eliminates on life at zero and poison at ten', () => {
    const g = game({
      template_id: 'mtg_commander',
      engine: 'live_counter',
      config,
      counters: { p_ana: { life: 0 }, p_bram: { life: 40, poison: 10 } },
    })
    expect([...outSeats(g)].sort()).toEqual(['p_ana', 'p_bram'])
    expect(eliminationWinners(g, ['p_ana'])).toEqual(['p_ana'])
  })

  it('still does not enforce the per-source commander rule', () => {
    const g = game({
      template_id: 'mtg_commander',
      engine: 'live_counter',
      config,
      counters: { p_ana: { life: 40, commander: 21 } },
    })
    expect(outSeats(g).size).toBe(0)
  })

  it('keeps the generic HP preset on the same engine with different numbers', () => {
    const hp = configDefaults(LIFE_COUNTER, 2)
    expect(hp.starting_life).toBe(20)
    expect(liveCounterView(counter(hp)).rows[0].tracks[0].value).toBe(20)
  })
})

describe('elimination by total', () => {
  const entries = [
    { player_id: 'p_ana', value: 100 },
    { player_id: 'p_bram', value: 5 },
  ]

  it('requires a declared threshold', () => {
    expect(eliminatedByScore(entries, {}).size).toBe(0)
    expect(eliminatedByScore(entries, { eliminate_at: '' }).size).toBe(0)
  })

  it('knocks out the highest totals by default', () => {
    expect([...eliminatedByScore(entries, { eliminate_at: 100 })]).toEqual(['p_ana'])
  })

  it('can knock out the lowest instead, for a lowest-wins game', () => {
    expect([...eliminatedByScore(entries, { eliminate_at: 5, eliminate_direction: 'at_or_below' })]).toEqual(['p_bram'])
  })
})

describe('dealer rotation skips eliminated seats', () => {
  const seats = game({ participants: ['p_ana', 'p_bram', 'p_cyd'], dealer_index: 0 })

  it('advances one seat when nobody is out', () => {
    expect(nextDealerIndex(seats)).toBe(1)
    expect(nextDealerIndex(seats, new Set())).toBe(1)
  })

  it('passes over an eliminated seat', () => {
    expect(nextDealerIndex(seats, new Set(['p_bram']))).toBe(2)
    expect(nextDealerIndex({ ...seats, dealer_index: 2 }, new Set(['p_ana']))).toBe(1)
  })

  it('still advances when every seat is out, rather than spinning', () => {
    expect(nextDealerIndex(seats, new Set(['p_ana', 'p_bram', 'p_cyd']))).toBe(1)
  })

  it('normalises a stray pointer and an empty table', () => {
    expect(nextDealerIndex({ ...seats, dealer_index: -1 })).toBe(0)
    expect(nextDealerIndex(game({ participants: [] }))).toBe(0)
  })

  it('skips the seats a life game has already eliminated', () => {
    const g = game({
      template_id: 'life_counter',
      engine: 'live_counter',
      participants: ['p_ana', 'p_bram', 'p_cyd'],
      config: configDefaults(LIFE_COUNTER, 3),
      counters: { p_bram: { life: 0 } },
    })
    expect(nextDealerIndex(g, outSeats(g))).toBe(2)
  })
})

describe('a scoring game eliminates only what it declared', () => {
  it('does not infer a threshold from the win condition', () => {
    const g = game({
      config: { win_condition: 'lowest', game_over_at: 100 },
      rounds: [{ ...newRoundData(1), scores: { p_ana: 100, p_bram: 5 } }],
    })
    expect(eliminatedByScore([{ player_id: 'p_ana', value: 100 }], g.config).size).toBe(0)
  })
})
