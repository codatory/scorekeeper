import { describe, expect, it } from 'vitest'
import { formatClock, formatDate } from '../format'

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
