// Phase 7: brackets. The declaration and the results are canonical; the draw --
// seedings, byes, advancement, losers routing, swiss pairings -- is derived.

import { describe, expect, it } from 'vitest'

import { applyEvent } from '../../domain/reduce'
import { newRoomState, type Bracket, type RoomState } from '../../domain/types'
import * as A from '../../state/actions'
import { bracketProblem, bracketView, seedSlots, type Match } from '../bracket'

function run(state: RoomState, action: A.Action): void {
  applyEvent(state, A.toEvent('K7M9', 'cli_me', action))
}

const EIGHT = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']

function bracket(format: Bracket['format'], players: string[], rounds = 0, results: Record<string, string> = {}): Bracket {
  return { format, players, rounds, results }
}

function match(view: ReturnType<typeof bracketView>, id: string): Match {
  const found = view.matches.find((m) => m.id === id)
  if (!found) throw new Error(`no match ${id}`)
  return found
}

describe('seeding', () => {
  it('puts seed 1 and seed 2 on opposite halves', () => {
    expect(seedSlots(4)).toEqual([1, 4, 2, 3])
    expect(seedSlots(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6])
  })
})

describe('single elimination', () => {
  it('draws the first round from the seeds', () => {
    const view = bracketView(bracket('single', EIGHT))
    expect(match(view, 'W1-0')).toMatchObject({ a: 'p0', b: 'p7', ready: true })
    expect(match(view, 'W1-1')).toMatchObject({ a: 'p3', b: 'p4' })
    expect(match(view, 'W1-2')).toMatchObject({ a: 'p1', b: 'p6' })
    expect(match(view, 'W1-3')).toMatchObject({ a: 'p2', b: 'p5' })
    expect(view.champion).toBeNull()
  })

  it('advances the winners to a champion', () => {
    const results = {
      'W1-0': 'p0',
      'W1-1': 'p3',
      'W1-2': 'p1',
      'W1-3': 'p2',
      'W2-0': 'p0',
      'W2-1': 'p1',
      'W3-0': 'p0',
    }
    const view = bracketView(bracket('single', EIGHT, 0, results))
    expect(match(view, 'W2-0')).toMatchObject({ a: 'p0', b: 'p3', winner: 'p0' })
    expect(match(view, 'W3-0')).toMatchObject({ a: 'p0', b: 'p1', winner: 'p0' })
    expect(view.champion).toBe('p0')
  })

  it('gives a bye to the odd seats and advances them without a game', () => {
    const view = bracketView(bracket('single', EIGHT.slice(0, 5)))
    expect(match(view, 'W1-0')).toMatchObject({ a: 'p0', b: null, bye: true, winner: 'p0' })
    expect(match(view, 'W1-1')).toMatchObject({ a: 'p3', b: 'p4', bye: false, winner: null })
    expect(match(view, 'W2-1')).toMatchObject({ a: 'p1', b: 'p2', ready: true })
    // The undecided real match blocks the final, but not the byes.
    expect(match(view, 'W2-0').ready).toBe(false)
  })

  it('a result recorded for a later round waits for its feeders', () => {
    const view = bracketView(bracket('single', EIGHT, 0, { 'W3-0': 'p0' }))
    expect(match(view, 'W3-0').winner).toBe('p0')
    expect(match(view, 'W3-0').ready).toBe(false)
    expect(view.champion).toBe('p0')
  })
})

describe('double elimination', () => {
  const results = {
    'W1-0': 'p0',
    'W1-1': 'p3',
    'W1-2': 'p1',
    'W1-3': 'p2',
    'W2-0': 'p0',
    'W2-1': 'p1',
    'W3-0': 'p0',
    'L1-0': 'p7',
    'L1-1': 'p6',
    'L2-0': 'p7',
    'L2-1': 'p6',
    'L3-0': 'p7',
    'L4-0': 'p1',
    'GF-0': 'p1',
  }

  it('routes the losers bracket and crosses the major rounds', () => {
    const view = bracketView(bracket('double', EIGHT, 0, results))
    expect(match(view, 'L1-0')).toMatchObject({ a: 'p7', b: 'p4' })
    expect(match(view, 'L2-0')).toMatchObject({ a: 'p7', b: 'p2' })
    expect(match(view, 'L2-1')).toMatchObject({ a: 'p6', b: 'p3' })
    expect(match(view, 'L4-0')).toMatchObject({ a: 'p7', b: 'p1' })
    expect(match(view, 'GF-0')).toMatchObject({ a: 'p0', b: 'p1', winner: 'p1' })
  })

  it('plays the bracket reset when the losers side wins the first final', () => {
    const view = bracketView(bracket('double', EIGHT, 0, results))
    expect(match(view, 'GF-1')).toMatchObject({ a: 'p0', b: 'p1', ready: true })
    expect(view.champion).toBeNull()
    const reset = bracketView(bracket('double', EIGHT, 0, { ...results, 'GF-1': 'p0' }))
    expect(reset.champion).toBe('p0')
  })

  it('needs no reset when the winners side takes the first final', () => {
    const view = bracketView(bracket('double', EIGHT, 0, { ...results, 'GF-0': 'p0' }))
    expect(view.matches.some((m) => m.id === 'GF-1')).toBe(false)
    expect(view.champion).toBe('p0')
  })

  it('a two-player draw has no losers bracket to route', () => {
    const view = bracketView(bracket('double', ['p0', 'p1'], 0, { 'W1-0': 'p0' }))
    expect(view.matches.some((m) => m.side === 'L')).toBe(false)
  })
})

describe('swiss', () => {
  it('pairs by seed in round one and by score afterwards, without repeats', () => {
    let results: Record<string, string> = {}
    let view = bracketView(bracket('swiss', EIGHT, 4, results))
    const seen = new Set<string>()
    for (let round = 1; round <= 4; round++) {
      view = bracketView(bracket('swiss', EIGHT, 4, results))
      const matches = view.matches.filter((m) => m.round === round)
      expect(matches).toHaveLength(4)
      for (const m of matches) {
        expect(m.ready).toBe(true)
        const pair = [m.a, m.b].sort().join('|')
        expect(seen.has(pair), `round ${round} repeats ${pair}`).toBe(false)
        seen.add(pair)
        results = { ...results, [m.id]: m.a! }
      }
    }
    const final = bracketView(bracket('swiss', EIGHT, 4, results))
    expect(final.standings[0].player_id).toBe('p0')
    expect(final.standings[0].wins).toBe(4)
    expect(final.champion).toBe('p0')
  })

  it('gives the odd player a bye and counts it as a win', () => {
    const view = bracketView(bracket('swiss', EIGHT.slice(0, 5), 1))
    const bye = view.matches.find((m) => m.bye)
    expect(bye).toBeDefined()
    expect(bye?.winner).toBe(bye?.a)
    expect(view.standings.find((row) => row.player_id === bye?.a)?.wins).toBe(1)
  })

  it('does not draw a round before the previous one is complete', () => {
    const view = bracketView(bracket('swiss', EIGHT, 4, { 'S1-0': 'p0' }))
    expect(view.matches.every((m) => m.round === 1)).toBe(true)
    expect(view.champion).toBeNull()
  })

  it('accepts a repeat only when everybody left has been met', () => {
    // Three players, three rounds: by round three every pair has met.
    let results: Record<string, string> = {}
    for (let round = 1; round <= 3; round++) {
      const view = bracketView(bracket('swiss', ['p0', 'p1', 'p2'], 3, results))
      const matches = view.matches.filter((m) => m.round === round && !m.bye)
      for (const m of matches) results = { ...results, [m.id]: m.a! }
    }
    const view = bracketView(bracket('swiss', ['p0', 'p1', 'p2'], 3, results))
    expect(view.matches.filter((m) => m.round === 3).length).toBeGreaterThan(0)
  })
})

describe('the canonical part', () => {
  it('records a declaration and results through the real reducer', () => {
    const state = newRoomState('K7M9')
    run(state, A.setBracket('single', EIGHT, 0))
    expect(state.bracket?.players).toEqual(EIGHT)
    run(state, A.recordMatchResult('W1-0', 'p0'))
    run(state, A.recordMatchResult('W1-1', 'p3'))
    expect(state.bracket?.results).toEqual({ 'W1-0': 'p0', 'W1-1': 'p3' })
    expect(bracketView(state.bracket!).champion).toBeNull()
  })

  it('a new draw clears the old results', () => {
    const state = newRoomState('K7M9')
    run(state, A.setBracket('single', EIGHT, 0))
    run(state, A.recordMatchResult('W1-0', 'p0'))
    run(state, A.setBracket('swiss', EIGHT.slice(0, 4), 3))
    expect(state.bracket?.results).toEqual({})
    expect(state.bracket?.format).toBe('swiss')
  })

  it('a result for a player outside the draw is refused', () => {
    const state = newRoomState('K7M9')
    run(state, A.setBracket('single', EIGHT, 0))
    expect(() => run(state, A.recordMatchResult('W1-0', 'p99'))).toThrow(/not in the draw/)
    expect(state.bracket?.results).toEqual({})
  })

  it('a result naming neither seat books no phantom loss', () => {
    const view = bracketView(bracket('swiss', ['p0', 'p1', 'p2', 'p3'], 1, { 'S1-0': 'p3' }))
    // S1-0 is p0 v p1; p3 is in the draw but not in this match, so the result
    // credits nobody and books no loss.
    expect(view.standings.every((row) => row.wins === 0 && row.losses === 0 && row.played === 0)).toBe(true)
  })

  it('a re-draw clears the old per-match claims, so a lower ULID still lands', () => {
    const state = newRoomState('K7M9')
    run(state, A.setBracket('single', EIGHT.slice(0, 4), 0))
    run(state, A.recordMatchResult('W1-0', 'p0'))
    run(state, A.setBracket('single', EIGHT.slice(0, 4), 0))
    expect(state.bracket?.results).toEqual({})
    expect(Object.keys(state.lww).some((k) => k.startsWith('bracketresult:'))).toBe(false)
  })

  it('the actions are structural, so they clear the undo stack', () => {
    expect(A.setBracket('single', EIGHT, 0).undo).toBeNull()
    expect(A.recordMatchResult('W1-0', 'p0').undo).toBeNull()
  })
})

describe('the setup guardrail', () => {
  it('says why a draw cannot start', () => {
    expect(bracketProblem('single', 1, 0)).toMatch(/at least two/)
    expect(bracketProblem('double', 3, 0)).toMatch(/4, 8, 16 or 32/)
    expect(bracketProblem('double', 6, 0)).toMatch(/4, 8, 16 or 32/)
    expect(bracketProblem('swiss', 8, 0)).toMatch(/between 1 and 16/)
    expect(bracketProblem('swiss', 8, 3.5)).toMatch(/whole rounds/)
    expect(bracketProblem('single', 33, 0)).toMatch(/at most 32/)
    expect(bracketProblem('single', 8, 0)).toBeNull()
    expect(bracketProblem('double', 8, 0)).toBeNull()
    expect(bracketProblem('swiss', 8, 4)).toBeNull()
  })
})

describe('a full tournament plays out', () => {
  it('eight players, single elimination, to a champion', () => {
    const state = newRoomState('K7M9')
    run(state, A.setBracket('single', EIGHT, 0))
    // Play every ready match in draw order, recording the first seat as winner.
    for (let pass = 0; pass < 4; pass++) {
      const view = bracketView(state.bracket!)
      for (const m of view.matches) {
        if (m.ready && m.winner === null && !m.bye) run(state, A.recordMatchResult(m.id, m.a!))
      }
    }
    const view = bracketView(state.bracket!)
    expect(view.champion).toBe('p0')
    expect(view.matches.filter((m) => m.winner !== null)).toHaveLength(7)
    expect(view.matches.some((m) => m.ready && m.winner === null && !m.bye)).toBe(false)
  })
})
