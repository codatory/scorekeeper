import { describe, expect, it } from 'vitest'

import { fold, sortEvents } from '../fold'
import { applyEvent } from '../reduce'
import { EventTypes, ScoreEvent, generateRoomCode, newRoomState, validRoomCode } from '../types'

function ev(eventID: string, seq: number, type: ScoreEvent['type'], payload = {}): ScoreEvent {
  return { event_id: eventID, room_code: 'K7M9', seq, actor_id: 'cli_test', type, payload }
}

describe('sortEvents', () => {
  it('orders by seq, then by event_id for unsynced events', () => {
    const events = [
      ev('01J000000000000000000000C', 2, EventTypes.ScoreDelta),
      ev('01J000000000000000000000B', 0, EventTypes.ScoreDelta),
      ev('01J000000000000000000000A', 0, EventTypes.ScoreDelta),
      ev('01J000000000000000000000D', 1, EventTypes.ScoreDelta),
    ]
    sortEvents(events)
    expect(events.map((e) => e.event_id)).toEqual([
      '01J000000000000000000000A',
      '01J000000000000000000000B',
      '01J000000000000000000000D',
      '01J000000000000000000000C',
    ])
  })

  it('leaves the caller slice alone', () => {
    const events = [
      ev('01J000000000000000000000B', 5, EventTypes.ScoreDelta),
      ev('01J000000000000000000000A', 4, EventTypes.ScoreDelta),
    ]
    fold(newRoomState('K7M9'), events)
    expect(events[0].event_id).toBe('01J000000000000000000000B')
  })
})

describe('applyEvent', () => {
  it('rejects an event type outside the catalog', () => {
    const state = newRoomState('K7M9')
    const bogus = ev('01J000000000000000000000A', 1, 'TELEPORT' as ScoreEvent['type'])
    expect(() => applyEvent(state, bogus)).toThrow(/unknown event type/)
  })

  it('treats a missing payload as an empty object', () => {
    const state = newRoomState('K7M9')
    const bare = {
      event_id: '01J000000000000000000000A',
      room_code: 'K7M9',
      seq: 1,
      actor_id: 'cli_test',
      type: EventTypes.RoundStateSet,
    } as unknown as ScoreEvent
    expect(() => applyEvent(state, bare)).not.toThrow()
  })
})

describe('room codes', () => {
  it('generates Crockford codes with no ambiguous glyphs', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 500; i++) {
      const code = generateRoomCode()
      expect(code).toMatch(/^[0-9A-Z]{4}$/)
      expect(code).not.toMatch(/[ILOU]/)
      seen.add(code)
    }
    expect(seen.size).toBeGreaterThan(450)
  })

  it.each(['', 'K7M', 'K7M99', 'K7M9 ', 'ILOU', 'k7m9'])('rejects %j', (code) => {
    expect(validRoomCode(code)).toBe(false)
  })

  it.each(['K7M9', '0000', 'WXYZ'])('accepts %j', (code) => {
    expect(validRoomCode(code)).toBe(true)
  })

  it('rejects a missing code instead of throwing on it', () => {
    expect(validRoomCode(null as unknown as string)).toBe(false)
    expect(validRoomCode(undefined as unknown as string)).toBe(false)
  })
})
