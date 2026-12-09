import { readFileSync } from 'node:fs'
import path from 'node:path'

import { fold, normalizeState } from '../fold'
import { RoomState, ScoreEvent, newRoomState } from '../types'

export interface Fixture {
  name: string
  description: string
  initial_state: RoomState | null
  events: ScoreEvent[]
  expected_state: RoomState
}

export function readFixture(name: string): Fixture {
  const file = path.resolve(import.meta.dirname, '../../../../testdata/fixtures', `${name}.json`)
  return JSON.parse(readFileSync(file, 'utf8')) as Fixture
}

/**
 * Folds a fixture, optionally dropping the trailing events -- handy for deriving
 * a view of a match that the fixture later archives.
 */
export function foldFixture(name: string, dropLast = 0): RoomState {
  const fixture = readFixture(name)
  const state = fixture.initial_state
    ? normalizeState(fixture.initial_state)
    : newRoomState(fixture.events[0].room_code)
  return fold(state, fixture.events.slice(0, fixture.events.length - dropLast))
}
