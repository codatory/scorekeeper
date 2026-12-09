import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { fold, normalizeState } from '../fold'
import { RoomState, ScoreEvent, newRoomState } from '../types'

/**
 * testdata/fixtures/*.json is the shared contract: internal/domain/parity_test.go
 * reads the same files, so a reducer change that only lands on one side fails.
 */
interface Fixture {
  name: string
  description: string
  initial_state: RoomState | null
  events: ScoreEvent[]
  expected_state: RoomState
}

const fixturesDir = path.resolve(import.meta.dirname, '../../../../testdata/fixtures')

function loadFixtures(): { file: string; fixture: Fixture }[] {
  return readdirSync(fixturesDir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((file) => ({
      file,
      fixture: JSON.parse(readFileSync(path.join(fixturesDir, file), 'utf8')) as Fixture,
    }))
}

const fixtures = loadFixtures()

it('finds the shared fixture corpus', () => {
  expect(fixtures.length).toBeGreaterThan(0)
})

it('exercises every event type in the catalog', () => {
  const seen = new Set<string>()
  for (const { fixture } of fixtures) for (const event of fixture.events) seen.add(event.type)
  expect([...seen].sort()).toEqual([
    'GAME_FINISHED',
    'GAME_STARTED',
    'PLAYER_UPSERT',
    'ROUND_FIELD_SET',
    'ROUND_STATE_SET',
    'SCORE_DELTA',
    'SCORE_SET',
  ])
})

describe.each(fixtures)('$fixture.name', ({ fixture }) => {
  it('folds to the canonical expected state', () => {
    // Same rule as the Go harness: a fixture with an initial_state is the
    // fast-join shape (snapshot plus tail), otherwise the room starts empty and
    // takes its code from the first event.
    const state = fixture.initial_state
      ? normalizeState(fixture.initial_state)
      : newRoomState(fixture.events[0].room_code)
    expect(fold(state, fixture.events)).toEqual(fixture.expected_state)
  })
})
