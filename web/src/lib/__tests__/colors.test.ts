import { describe, expect, it } from 'vitest'

import { PLAYER_COLORS, colorForIndex } from '../colors'

describe('colorForIndex', () => {
  it('hands out a colour for any index', () => {
    expect(colorForIndex(0)).toBe('burgundy')
    expect(colorForIndex(-1)).toBe(PLAYER_COLORS[PLAYER_COLORS.length - 1])
    expect(colorForIndex(2.5)).toBe(colorForIndex(2))
    expect(colorForIndex(NaN)).toBe('burgundy')
  })

  it('wraps around the curated palette', () => {
    expect(colorForIndex(PLAYER_COLORS.length)).toBe(PLAYER_COLORS[0])
  })
})
