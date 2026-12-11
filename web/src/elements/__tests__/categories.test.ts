import { describe, expect, it } from 'vitest'

import { categoryTallyView } from '../categories'
import { foldFixture, game } from './helpers'

describe('categoryTallyView', () => {
  it('sums every category per player', () => {
    const view = categoryTallyView(foldFixture('category_tally_wingspan').active_game!)
    expect(view.categories).toEqual(['food', 'eggs', 'birds', 'end_round'])
    expect(view.rows.find((row) => row.player_id === 'p_ana')).toEqual({
      player_id: 'p_ana',
      values: { food: 6, eggs: 8, birds: 0, end_round: 0 },
      total: 14,
    })
    expect(view.leader).toEqual({ player_ids: ['p_ana'], tied: false, value: 14 })
  })

  it('accepts a comma-separated category list', () => {
    const view = categoryTallyView(
      game({ engine: 'category_tally', config: { categories: 'habitat, food ,nest' } }),
    )
    expect(view.categories).toEqual(['habitat', 'food', 'nest'])
  })

  it('refuses a category that resolves through the prototype', () => {
    const view = categoryTallyView(
      game({ engine: 'category_tally', config: { categories: 'valueOf' }, categories: { p_ana: {} } }),
    )
    expect(view.rows[0]).toEqual({ player_id: 'p_ana', values: { valueOf: 0 }, total: 0 })
  })
})
