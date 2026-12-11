import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { fold, cloneState, normalizeState } from '../fold'
import { applyEvent } from '../reduce'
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
  /**
   * Folded one at a time onto a fresh copy of initial_state. Each must throw with
   * the state untouched, so a malformed event provably cannot consume an LWW slot.
   */
  rejects?: ScoreEvent[]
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
    'BRACKET_RESULT',
    'BRACKET_SET',
    'CLOCK_SET',
    'GAME_FINISHED',
    'GAME_STARTED',
    'PLAYER_UPSERT',
    'PRESET_DELETE',
    'PRESET_UPSERT',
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

// The malformed-input half of the shared contract; the Go harness reads the same
// `rejects` lists, so a validation rule that only lands on one side fails.
describe.each(fixtures.filter(({ fixture }) => (fixture.rejects?.length ?? 0) > 0))(
  '$fixture.name rejects',
  ({ fixture }) => {
    it('rejects each malformed event without touching state', () => {
      expect(fixture.initial_state).not.toBeNull()
      const base = normalizeState(structuredClone(fixture.initial_state as RoomState))
      for (const [i, event] of (fixture.rejects as ScoreEvent[]).entries()) {
        const after = cloneState(base)
        let threw = false
        try {
          applyEvent(after, event)
        } catch {
          threw = true
        }
        if (!threw) throw new Error(`${fixture.name}: reject #${i} (${event.type}) was accepted`)
        expect(after, `${fixture.name}: reject #${i} (${event.type}) changed the state`).toEqual(base)
      }
    })
  },
)
