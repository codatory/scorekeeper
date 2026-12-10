import { describe, expect, it } from 'vitest'
import { formatClock, formatDate, formatDelta } from '../format'

describe('formatDelta', () => {
  it('prints a negative that rounds to zero as plain zero', () => {
    // An aligned column of deltas should never show a minus sign next to
    // nothing.
    expect(formatDelta(-0.04)).toBe('0')
    expect(formatDelta(-0.0001)).toBe('0')
  })

  it('keeps the sign on a real negative', () => {
    expect(formatDelta(-5)).toBe('\u22125')
    expect(formatDelta(-0.4)).toBe('\u22120.4')
    expect(formatDelta(3)).toBe('+3')
    expect(formatDelta(0)).toBe('0')
  })
})

describe('date formatting', () => {
  it('prints nothing for an absent or unparseable stamp', () => {
    // A game started before this field existed, or one a peer left empty.
    for (const iso of ['', 'not a date', '0000-00-00']) {
      expect(formatClock(iso)).toBe('')
      expect(formatDate(iso)).toBe('')
    }
  })

  it('prints a real stamp', () => {
    const iso = new Date(2026, 11, 9, 19, 30).toISOString()
    expect(formatClock(iso)).not.toBe('')
    expect(formatDate(iso)).not.toBe('')
  })
})
