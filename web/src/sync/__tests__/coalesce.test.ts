import { describe, expect, it } from 'vitest'
import { EventTypes, ScoreEvent } from '../../domain/types'
import { chunkForSend, coalesce, isBarrier, MaxEventsPerFrame } from '../coalesce'

export function uid(n: number): string {
  // 26 characters of Crockford base32, exactly like a real ULID, so ordering
  // matches what the reducer's LWW comparison will see.
  return `01JTEST${String(n).padStart(19, '0')}`
}

export function delta(
  n: number,
  player: string,
  value: number,
  extra: Record<string, unknown> = {},
): ScoreEvent {
  return {
    event_id: uid(n),
    room_code: 'K7M9',
    seq: 0,
    actor_id: 'cli_me',
    type: EventTypes.ScoreDelta,
    payload: { player_id: player, delta: value, ...extra },
  }
}

export function set(n: number, player: string, value: number, extra: Record<string, unknown> = {}) {
  return {
    event_id: uid(n),
    room_code: 'K7M9',
    seq: 0,
    actor_id: 'cli_me',
    type: EventTypes.ScoreSet,
    payload: { player_id: player, value, ...extra },
  } as ScoreEvent
}

export function field(
  n: number,
  player: string,
  name: string,
  value: unknown,
  extra: Record<string, unknown> = {},
) {
  return {
    event_id: uid(n),
    room_code: 'K7M9',
    seq: 0,
    actor_id: 'cli_me',
    type: EventTypes.RoundFieldSet,
    payload: { player_id: player, field: name, value, ...extra },
  } as ScoreEvent
}

export function barrier(n: number, type: (typeof EventTypes)[keyof typeof EventTypes]) {
  return {
    event_id: uid(n),
    room_code: 'K7M9',
    seq: 0,
    actor_id: 'cli_me',
    type,
    payload: {},
  } as ScoreEvent
}

const deltas = (events: ScoreEvent[]) =>
  events.map((e) => (e.payload as Record<string, unknown>).delta)

describe('coalesce', () => {
  it('sums a burst of taps on one cell into a single event', () => {
    // The spec's headline case: five +1 taps inside one debounce window.
    const burst = [1, 2, 3, 4, 5].map((n) => delta(n, 'p_ana', 1, { track: 'life' }))
    const merged = coalesce(burst)

    expect(merged).toHaveLength(1)
    expect(deltas(merged)).toEqual([5])
    // The surviving id is the first of the run: it is the one the server may
    // already have been told about, so it must not be replaced by a fresh id.
    expect(merged[0].event_id).toBe(uid(1))
  })

  it('drops a tap that cancels its predecessor', () => {
    expect(coalesce([delta(1, 'p_ana', 1), delta(2, 'p_ana', -1)])).toEqual([])
  })

  it('keeps the residue of a partially cancelled burst', () => {
    const merged = coalesce([delta(1, 'p_ana', 3), delta(2, 'p_ana', -1), delta(3, 'p_ana', -1)])
    expect(deltas(merged)).toEqual([1])
  })

  it('never merges cells that only look alike', () => {
    const merged = coalesce([
      delta(1, 'p_ana', 1, { track: 'life' }),
      delta(2, 'p_bram', 1, { track: 'life' }),
      delta(3, 'p_ana', 1, { track: 'poison' }),
      delta(4, 'p_ana', 1, { round: 2 }),
      delta(5, 'p_ana', 1, { round: 3 }),
    ])
    expect(merged).toHaveLength(5)
  })

  it('keeps an omitted round distinct from an explicit one', () => {
    // The coalescer has no state to resolve `round` against, so it merges only
    // what is spelled identically. A missed merge costs a byte; a wrong one
    // costs a score.
    const merged = coalesce([delta(1, 'p_ana', 1), delta(2, 'p_ana', 1, { round: 1 })])
    expect(deltas(merged)).toEqual([1, 1])
  })

  it('collapses repeated writes to the latest value and carries its event_id', () => {
    const merged = coalesce([
      set(1, 'p_ana', 7, { round: 2 }),
      set(2, 'p_ana', 4, { round: 2 }),
      set(3, 'p_ana', 11, { round: 2 }),
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0].payload).toMatchObject({ value: 11 })
    // LWW compares event_ids, so the newest id has to be the one on the wire.
    expect(merged[0].event_id).toBe(uid(3))
  })

  it('collapses ROUND_FIELD_SET per field', () => {
    const merged = coalesce([
      field(1, 'p_ana', 'bid', 3, { round: 2 }),
      field(2, 'p_ana', 'bid', 4, { round: 2 }),
      field(3, 'p_ana', 'tricks', 4, { round: 2 }),
      field(4, 'p_ana', 'note', 'oops', { round: 2 }),
    ])
    expect(merged).toHaveLength(3)
    expect(merged.map((e) => [e.type, (e.payload as Record<string, unknown>).field])).toEqual([
      [EventTypes.RoundFieldSet, 'bid'],
      [EventTypes.RoundFieldSet, 'tricks'],
      [EventTypes.RoundFieldSet, 'note'],
    ])
    expect(merged[0].payload).toMatchObject({ value: 4 })
  })

  it('never merges a delta with a set on the same cell', () => {
    // Summing across the two would change the result: the set overwrites, the
    // delta adds. They are different operations and stay separate events.
    const merged = coalesce([set(1, 'p_ana', 10), delta(2, 'p_ana', 3)])
    expect(merged.map((e) => e.type)).toEqual([EventTypes.ScoreSet, EventTypes.ScoreDelta])
  })

  it('treats structural events as barriers that end the mergeable run', () => {
    for (const type of [
      EventTypes.GameStarted,
      EventTypes.GameFinished,
      EventTypes.RoundStateSet,
      EventTypes.PlayerUpsert,
    ] as const) {
      expect(isBarrier(barrier(0, type))).toBe(true)
      // Two runs of the same cell separated by a barrier must not be summed
      // across it: the barrier is what makes the order meaningful.
      const merged = coalesce([delta(1, 'p_ana', 1), barrier(2, type), delta(3, 'p_ana', 1)])
      expect(deltas(merged.filter((e) => e.type === EventTypes.ScoreDelta))).toEqual([1, 1])
      expect(merged).toHaveLength(3)
    }
  })

  it('does not merge across a barrier even when the values would cancel', () => {
    const merged = coalesce([delta(1, 'p_ana', 1), barrier(2, EventTypes.RoundStateSet), delta(3, 'p_ana', -1)])
    expect(merged).toHaveLength(3)
  })

  it('leaves unknown and structural events alone', () => {
    const merged = coalesce([barrier(1, EventTypes.GameFinished), barrier(2, EventTypes.GameStarted)])
    expect(merged).toHaveLength(2)
  })

  it('does not mutate the events it is given', () => {
    const burst = [delta(1, 'p_ana', 1), delta(2, 'p_ana', 2)]
    const merged = coalesce(burst)
    expect((burst[0].payload as Record<string, unknown>).delta).toBe(1)
    expect((merged[0].payload as Record<string, unknown>).delta).toBe(3)
  })

  it('refuses to merge a delta that is not a number', () => {
    const broken: ScoreEvent = {
      event_id: uid(1),
      room_code: 'K7M9',
      seq: 0,
      actor_id: 'cli_me',
      type: EventTypes.ScoreDelta,
      payload: { player_id: 'p_ana', delta: 'nope' },
    }
    expect(coalesce([broken, delta(2, 'p_ana', 1)])).toHaveLength(2)
  })
})

describe('chunkForSend', () => {
  it('splits a long backlog at the server per-frame event cap', () => {
    const events = Array.from({ length: MaxEventsPerFrame + 5 }, (_, i) => delta(i + 1, 'p_ana', 1))
    const chunks = chunkForSend(events)
    expect(chunks.map((c) => c.length)).toEqual([MaxEventsPerFrame, 5])
  })

  it('splits on size as well as count', () => {
    const fat: ScoreEvent = {
      event_id: uid(1),
      room_code: 'K7M9',
      seq: 0,
      actor_id: 'cli_me',
      type: EventTypes.ScoreDelta,
      payload: { player_id: 'p_ana', delta: 1, blob: 'x'.repeat(2000) },
    }
    const events = Array.from({ length: 60 }, (_, i) => ({ ...fat, event_id: uid(i + 1) }))
    const chunks = chunkForSend(events, MaxEventsPerFrame, 64 * 1024)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.flat()).toHaveLength(60)
  })

  it('returns nothing for nothing', () => {
    expect(chunkForSend([])).toEqual([])
  })

  it('measures the frame in bytes, not characters', () => {
    // Emoji cost four bytes per character on the wire. Counting characters would
    // report a frame well under the limit and the server would refuse the lot.
    const wide: ScoreEvent = {
      event_id: uid(1),
      room_code: 'K7M9',
      seq: 0,
      actor_id: 'cli_me',
      type: EventTypes.ScoreDelta,
      payload: { player_id: 'p_ana', delta: 1, blob: '\u{1F389}'.repeat(500) },
    }
    const events = Array.from({ length: 4 }, (_, i) => ({ ...wide, event_id: uid(i + 1) }))
    expect(chunkForSend(events, MaxEventsPerFrame, 4 * 1024).length).toBeGreaterThan(1)
  })

  it('isolates an event that will not serialise', () => {
    // A payload that cannot be serialised has no measurable size, so it has to
    // stand alone in its frame rather than be counted as if it fit.
    const loop: Record<string, unknown> = { player_id: 'p_ana', delta: 1 }
    loop.self = loop
    const bad: ScoreEvent = {
      event_id: uid(9),
      room_code: 'K7M9',
      seq: 0,
      actor_id: 'cli_me',
      type: EventTypes.ScoreDelta,
      payload: loop,
    }
    const events = [delta(1, 'p_ana', 1), delta(2, 'p_ana', 1), bad, delta(3, 'p_ana', 1)]
    // A cap this generous groups everything else into one frame; only the
    // unmeasurable event forces a split.
    const chunks = chunkForSend(events, MaxEventsPerFrame, 128 * 1024)
    expect(chunks.map((c) => c.length)).toEqual([2, 1, 1])
  })
})
