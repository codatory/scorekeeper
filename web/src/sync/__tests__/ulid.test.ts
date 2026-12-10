import { beforeEach, describe, expect, it } from 'vitest'
import { newClientId, resetUlid, ulid } from '../ulid'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

describe('ulid', () => {
  beforeEach(() => resetUlid())

  it('produces 26 Crockford characters', () => {
    const id = ulid(1_700_000_000_000)
    expect(id).toHaveLength(26)
    expect([...id].every((c) => CROCKFORD.includes(c))).toBe(true)
  })

  it('sorts ids strictly increasing inside one millisecond', () => {
    // A rapid +1 burst all lands in the same millisecond, and event_id is the
    // last-write-wins tie-breaker, so equal ids would be a real bug.
    const ids = Array.from({ length: 2000 }, () => ulid(1_700_000_000_000))
    for (let i = 1; i < ids.length; i++) {
      expect(ids[i] > ids[i - 1]).toBe(true)
    }
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('orders a later millisecond after every earlier id', () => {
    const early = ulid(1_700_000_000_000)
    const late = ulid(1_700_000_000_001)
    expect(late > early).toBe(true)
  })

  it('stays increasing when the clock steps backwards', () => {
    // A phone syncing its clock mid-game must not start producing ids that lose
    // every LWW comparison against the ones it issued a second ago.
    const before = ulid(1_700_000_050_000)
    const after = ulid(1_700_000_000_000)
    expect(after > before).toBe(true)
  })

  it('ignores a non-finite clock instead of poisoning the generator', () => {
    // A NaN `now` would leave the stored timestamp NaN forever, so every id after
    // it would carry a zero timestamp and lose every LWW comparison.
    const before = ulid(1_700_000_000_000)
    const junk = ulid(Number.NaN)
    expect(junk).toHaveLength(26)
    expect(junk > before).toBe(true)
    expect(ulid(1_700_000_000_500) > junk).toBe(true)
  })

  it('prefixes the client id so it reads as a device, not an event', () => {
    const id = newClientId()
    expect(id).toMatch(/^cli_/)
    const suffix = id.slice(4)
    expect(suffix).toHaveLength(26)
    expect([...suffix].every((c) => CROCKFORD.includes(c))).toBe(true)
  })
})
