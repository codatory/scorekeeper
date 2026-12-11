// The options that used to be declared and inert, now that each is consumed by
// the element that owns it. Every case here is derived or config-level: none of
// these rules adds an event type or changes canonical state.

import { describe, expect, it } from 'vitest'

import { newRoundData, type RoundData } from '../../domain/types'
import { gameResult } from '../../state/actions'
import { HEARTS, configDefaults } from '../../templates'
import { MILITARY_CATEGORY, categoryTallyView, militaryTokens } from '../categories'
import { moonEnabled, moonTotal, queenOfSpadesOf } from '../moon'
import { roundCountOf, roundLabelsOf, roundLedgerView } from '../rounds'
import { liveCounterView } from '../tracks'
import { ledgerColumns } from '../../components/elements/Rounds'
import { UPPER_BONUS, upperBonusReport } from '../upperBonus'
import { gameOverReport } from '../win'
import { game } from './helpers'

function upperRounds(ana: number, bram: number): RoundData[] {
  return [1, 2, 3, 4, 5, 6].map((n) => ({ ...newRoundData(n), scores: { p_ana: ana, p_bram: bram } }))
}

describe('round_count', () => {
  it('shows the whole declared sheet from the start', () => {
    const view = roundLedgerView(game({ config: { round_count: 4 } }))
    expect(view.rounds).toEqual([1, 2, 3, 4])
    expect(view.rows[0].cells).toHaveLength(4)
  })

  it('never hides a round somebody already scored in', () => {
    const view = roundLedgerView(
      game({
        config: { round_count: 2 },
        current_round: 5,
        rounds: [{ ...newRoundData(5), scores: { p_ana: 7 } }],
      }),
    )
    expect(view.rounds).toEqual([1, 2, 5])
    expect(view.rows[0].total).toBe(7)
  })

  it('reads zero and an absent count as play it by ear', () => {
    expect(roundCountOf({ round_count: 0 })).toBe(0)
    expect(roundCountOf({})).toBe(0)
    expect(roundCountOf({ round_count: '' })).toBe(0)
    expect(roundLedgerView(game({ config: { round_count: 0 } })).rounds).toEqual([1])
  })
})

describe('round_labels', () => {
  it('names the columns and falls back to the round number', () => {
    const config = { round_labels: 'Aces,Twos', round_count: 3 }
    const view = roundLedgerView(game({ config }))
    expect(ledgerColumns(view, config).map((column) => column.label)).toEqual(['Aces', 'Twos', '3'])
  })

  it('leaves a blank or absent list numbered', () => {
    const view = roundLedgerView(game({ config: { round_count: 2 } }))
    expect(ledgerColumns(view, { round_labels: '' }).map((c) => c.label)).toEqual(['1', '2'])
    expect(ledgerColumns(view, {}).map((c) => c.label)).toEqual(['1', '2'])
  })

  it('parses the list defensively', () => {
    expect(roundLabelsOf({ round_labels: ' Aces , Twos ,, ' })).toEqual(['Aces', 'Twos'])
    expect(roundLabelsOf({})).toEqual([])
  })

  it('keeps the canonical column key a round number', () => {
    const config = { round_labels: 'Aces,Twos', round_count: 2 }
    const view = roundLedgerView(game({ config }))
    expect(view.rounds).toEqual([1, 2])
    expect(ledgerColumns(view, config).map((column) => column.key)).toEqual(['1', '2'])
  })
})

describe('game_over_at', () => {
  const entries = [
    { player_id: 'p_ana', value: 100 },
    { player_id: 'p_bram', value: 5 },
  ]

  it('says nothing when the game declared no threshold', () => {
    expect(gameOverReport({}, entries)).toBeNull()
    expect(gameOverReport({ game_over_at: '' }, entries)).toBeNull()
    expect(gameOverReport({ game_over_at: null }, entries)).toBeNull()
  })

  it('ends play at the threshold, not before it', () => {
    expect(gameOverReport({ game_over_at: 100 }, [{ player_id: 'p_ana', value: 99 }])).toMatchObject({ over: false })
    expect(gameOverReport({ game_over_at: 100 }, entries)).toEqual({ threshold: 100, reached: ['p_ana'], over: true })
  })

  it('does not pick a winner: reaching it in a lowest-wins game is losing', () => {
    const config = configDefaults(HEARTS, 2)
    const view = roundLedgerView(
      game({ template_id: 'hearts', config, rounds: [{ ...newRoundData(1), scores: { p_ana: 100, p_bram: 5 } }] }),
    )
    expect(gameOverReport(config, view.rows.map((r) => ({ player_id: r.player_id, value: r.total })))?.over).toBe(true)
    expect(view.leader?.player_ids).toEqual(['p_bram'])
  })
})

describe('shoot the moon', () => {
  it('reads the queen defensively and clamps to the form bounds', () => {
    expect(queenOfSpadesOf({})).toBe(13)
    expect(queenOfSpadesOf({ queen_of_spades: 0 })).toBe(0)
    expect(queenOfSpadesOf({ queen_of_spades: 99 })).toBe(26)
    expect(queenOfSpadesOf({ queen_of_spades: '13' })).toBe(13)
  })

  it('is worth thirteen hearts plus the queen', () => {
    expect(moonTotal({ queen_of_spades: 13 })).toBe(26)
    expect(moonTotal({ queen_of_spades: 0 })).toBe(13)
    expect(moonTotal({})).toBe(26)
  })

  it('is off unless the template turned it on', () => {
    expect(moonEnabled({ shoot_the_moon: true })).toBe(true)
    expect(moonEnabled({})).toBe(false)
    expect(moonEnabled({ shoot_the_moon: 'true' })).toBe(false)
  })

  it('credits the negative total to the shooter and nobody else', () => {
    const config = configDefaults(HEARTS, 2)
    const g = game({
      template_id: 'hearts',
      config,
      rounds: [{ ...newRoundData(1), scores: { p_ana: -moonTotal(config), p_bram: 13 } }],
    })
    const view = roundLedgerView(g)
    expect(view.rows.find((r) => r.player_id === 'p_ana')?.total).toBe(-26)
    expect(view.rows.find((r) => r.player_id === 'p_bram')?.total).toBe(13)
    expect(gameResult(g).winners).toEqual(['p_ana'])
  })
})

describe('the upper-section bonus', () => {
  it('adds 35 at 63 or more over the first six rounds', () => {
    const report = upperBonusReport({ bonus_above_63: true }, upperRounds(11, 10), ['p_ana', 'p_bram'], 13)
    expect(report.active).toBe(true)
    expect(report.byPlayer).toEqual({ p_ana: UPPER_BONUS, p_bram: 0 })
  })

  it('stays off for a game that never declared it', () => {
    expect(upperBonusReport({}, upperRounds(20, 20), ['p_ana', 'p_bram'], 13).active).toBe(false)
    expect(upperBonusReport({ bonus_above_63: false }, upperRounds(20, 20), ['p_ana', 'p_bram'], 13).active).toBe(false)
  })

  it('explains itself when the sheet has fewer than six rounds', () => {
    const report = upperBonusReport({ bonus_above_63: true }, upperRounds(20, 20), ['p_ana'], 3)
    expect(report.active).toBe(false)
    expect(report.note).toMatch(/needs all 6 upper rounds/)
    expect(report.byPlayer).toEqual({})
  })

  it('counts into the ledger total and the leader', () => {
    const view = roundLedgerView(
      game({ config: { bonus_above_63: true, round_count: 13 }, current_round: 6, rounds: upperRounds(11, 10) }),
    )
    expect(view.rows.find((r) => r.player_id === 'p_ana')?.total).toBe(66 + UPPER_BONUS)
    expect(view.rows.find((r) => r.player_id === 'p_bram')?.total).toBe(60)
    expect(view.leader?.player_ids).toEqual(['p_ana'])
    expect(view.bonus_note).toBeNull()
  })

  it('ignores rounds below the upper section', () => {
    const rounds = [...upperRounds(10, 10), { ...newRoundData(7), scores: { p_ana: 500 } }]
    const report = upperBonusReport({ bonus_above_63: true }, rounds, ['p_ana', 'p_bram'], 13)
    expect(report.byPlayer).toEqual({ p_ana: 0, p_bram: 0 })
  })
})

describe('ages and the military entry', () => {
  it('offers one conflict token per age', () => {
    expect(militaryTokens({ ages: 3 })).toEqual([1, 3, 5])
    expect(militaryTokens({ ages: 4 })).toEqual([1, 3, 5, 7])
    expect(militaryTokens({ ages: 1 })).toEqual([1])
  })

  it('offers nothing to a game with no age structure', () => {
    expect(militaryTokens({})).toEqual([])
    expect(militaryTokens({ ages: '' })).toEqual([])
  })

  it('names the category the tokens belong to', () => {
    expect(MILITARY_CATEGORY).toBe('military')
  })
})

describe('the Wingspan round bonuses', () => {
  it('expands the round-bonus category into one column per round', () => {
    const view = categoryTallyView(
      game({ engine: 'category_tally', config: { categories: 'food,eggs,birds,end_round', round_count: 4 } }),
    )
    expect(view.categories).toEqual(['food', 'eggs', 'birds', 'end_round_1', 'end_round_2', 'end_round_3', 'end_round_4'])
  })

  it('leaves the sheet alone when no round count is declared', () => {
    const view = categoryTallyView(
      game({ engine: 'category_tally', config: { categories: 'food,eggs,birds,end_round' } }),
    )
    expect(view.categories).toEqual(['food', 'eggs', 'birds', 'end_round'])
  })

  it('still shows a round bonus recorded under the old single category', () => {
    const view = categoryTallyView(
      game({
        engine: 'category_tally',
        config: { categories: 'food,end_round', round_count: 2 },
        categories: { p_ana: { end_round: 9 } },
      }),
    )
    expect(view.categories).toContain('end_round')
    expect(view.rows[0].total).toBe(9)
  })
})

describe('Hearts', () => {
  it('pins the win condition its blurb promises', () => {
    expect(configDefaults(HEARTS, 2).win_condition).toBe('lowest')
  })

  it('only offers win conditions it can honour', () => {
    const option = HEARTS.options.find((o) => o.key === 'win_condition')
    expect(option?.kind).toBe('select')
    if (option?.kind === 'select') {
      // 'target_score' with no target_score field would silently ignore the pick.
      expect(option.choices.map((c) => c.value)).toEqual(['highest', 'lowest'])
    }
  })

  it('crowns the lowest total at the finish', () => {
    const g = game({
      template_id: 'hearts',
      config: configDefaults(HEARTS, 2),
      rounds: [{ ...newRoundData(1), scores: { p_ana: 26, p_bram: 5 } }],
    })
    expect(gameResult(g)).toEqual({ winners: ['p_bram'], final_scores: { p_ana: 26, p_bram: 5 } })
  })
})

describe('a switched-off rule advertises nothing', () => {
  it('reports the upper bonus inactive when the host unchecked it', () => {
    const view = roundLedgerView(
      game({ config: { bonus_above_63: false, round_count: 13 }, rounds: upperRounds(20, 20) }),
    )
    expect(view.bonus_active).toBe(false)
    expect(view.bonus_note).toBeNull()
    expect(view.rows.every((row) => row.bonus === 0)).toBe(true)
  })

  it('reports it active when it is running and nobody has earned it yet', () => {
    const view = roundLedgerView(game({ config: { bonus_above_63: true, round_count: 13 } }))
    expect(view.bonus_active).toBe(true)
  })
})

describe('defensive config reading', () => {
  it('does not read a blank initial track as a deliberate zero', () => {
    const view = liveCounterView(game({ engine: 'live_counter', config: { initial: { life: '' } } }))
    expect(view.rows[0].tracks).toEqual([])
  })

  it('still reads a numeric-string initial track', () => {
    const view = liveCounterView(game({ engine: 'live_counter', config: { initial: { life: '40' } } }))
    expect(view.rows[0].tracks).toEqual([{ name: 'life', value: 40, from_template: true }])
  })

  it('trims an already-split category list the same as a comma string', () => {
    const view = categoryTallyView(
      game({ engine: 'category_tally', config: { categories: [' food ', '', 'eggs'] } }),
    )
    expect(view.categories).toEqual(['food', 'eggs'])
  })
})
