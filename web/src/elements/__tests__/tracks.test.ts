import { describe, expect, it } from 'vitest'

import { liveCounterView } from '../tracks'
import { foldFixture, game } from './helpers'

describe('liveCounterView', () => {
  it('reads tapped tracks', () => {
    const view = liveCounterView(foldFixture('live_counter_mtg').active_game!)
    expect(view.tracks).toEqual(['life', 'commander', 'poison'])
    const ana = view.rows.find((row) => row.player_id === 'p_ana')!
    expect(ana.tracks.find((t) => t.name === 'life')).toEqual({ name: 'life', value: -10, from_template: false })
    expect(ana.tracks.find((t) => t.name === 'poison')).toEqual({ name: 'poison', value: 0, from_template: true })
  })

  it('shows the template starting life for an untouched player', () => {
    const view = liveCounterView(
      game({
        engine: 'live_counter',
        config: { tracks: ['life'], starting_life: 40 },
      }),
    )
    expect(view.rows[0].tracks).toEqual([{ name: 'life', value: 40, from_template: true }])
  })

  it('refuses a track name that resolves through the prototype', () => {
    const view = liveCounterView(
      game({
        engine: 'live_counter',
        config: { tracks: ['toString'], starting_life: 40 },
        counters: { p_ana: {} },
      }),
    )
    expect(view.rows[0].tracks.find((t) => t.name === 'toString')).toEqual({
      name: 'toString',
      value: 0,
      from_template: true,
    })
  })
})
