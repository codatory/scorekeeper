import { describe, expect, it } from 'vitest'

import { fold, normalizeState, sortEvents } from '../fold'
import { applyEvent } from '../reduce'
import {
  EventTypes,
  RoomState,
  ScoreEvent,
  generateRoomCode,
  newRoomState,
  newRoundData,
  validRoomCode,
} from '../types'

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

describe('normalizeState', () => {
  it('repairs nulls one level down, exactly like domain.Normalize', () => {
    // The same raw snapshot Go's TestNormalizeRepairsNestedNulls folds: a null
    // at every depth the reducer dereferences. Go replaces those entries rather
    // than throwing, so the mirror must replace them the same way -- including
    // the fabricated round number -- or the canonical states diverge.
    const raw = JSON.parse(`{
      "room_code": "K7M9",
      "roster": { "p_ana": null },
      "player_order": null,
      "evening_ledger": { "p_ana": null },
      "completed_games": [null],
      "active_game": {
        "engine": "round_ledger",
        "rounds": [null],
        "counters": { "p_ana": null },
        "categories": { "p_ana": null }
      },
      "lww": null
    }`) as RoomState

    const got = normalizeState(raw)

    expect(got.roster.p_ana).toEqual({ id: 'p_ana', name: '', color: '', active: false })
    expect(got.evening_ledger.p_ana).toEqual({ wins: 0, losses: 0, draws: 0, games_played: 0 })
    expect(got.completed_games[0]).toEqual({
      game_id: '',
      template_id: '',
      engine: '',
      title: '',
      winners: [],
      final_scores: {},
      finished_at: '',
      teams: [],
    })
    expect(got.active_game?.rounds[0]).toEqual(newRoundData(1))
    expect(got.active_game?.counters.p_ana).toEqual({})
    expect(got.active_game?.categories.p_ana).toEqual({})
    expect(got.player_order).toEqual([])
    expect(got.lww).toEqual({})
    // And the repaired state survives a fold, which is where a null round used
    // to panic.
    expect(() =>
      fold(got, [ev('01J000000000000000000000A', 1, EventTypes.ScoreDelta, { round: 1, player_id: 'p_ana', delta: 2 })]),
    ).not.toThrow()
  })

  it('repairs the archived composition one level down, like domain.Normalize', () => {
    const raw = JSON.parse(`{
      "completed_games": [
        { "teams": null },
        { "teams": [null, { "id": "t_north", "name": "North", "color": "navy", "members": null }] }
      ]
    }`) as RoomState

    const got = normalizeState(raw)

    expect(got.completed_games[0].teams).toEqual([])
    expect(got.completed_games[1].teams).toEqual([
      { id: '', name: '', color: '', members: [] },
      { id: 't_north', name: 'North', color: 'navy', members: [] },
    ])
  })

  it('backfills the string fields Go decodes to empty, so the canonical forms match', () => {
    const raw = JSON.parse(`{
      "completed_games": [
        { "game_id": "g_1", "winners": [], "final_scores": {}, "teams": [{ "id": "t_a", "members": [] }] }
      ],
      "presets": { "golf": { "config": {} } }
    }`) as RoomState

    const got = normalizeState(raw)

    expect(got.completed_games[0]).toMatchObject({ template_id: '', engine: '', title: '', finished_at: '' })
    expect(got.completed_games[0].teams[0]).toMatchObject({ name: '', color: '' })
    expect(got.presets.golf).toMatchObject({ name: '', engine: '' })
  })

  it('drops a nil preset rather than materialising a phantom one', () => {
    const raw = JSON.parse(`{
      "presets": { "gone": null, "golf": { "name": "golf", "engine": "round_ledger", "config": null } }
    }`) as RoomState

    const got = normalizeState(raw)

    expect(Object.keys(got.presets)).toEqual(['golf'])
    expect(got.presets.golf.config).toEqual({})
  })
})
