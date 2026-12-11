import { describe, expect, it } from 'vitest'

import { closestToTarget, pickLeader } from '../win'

describe('pickLeader', () => {
  it('treats a tie as a tie', () => {
    expect(pickLeader([{ player_id: 'a', value: 5 }, { player_id: 'b', value: 5 }])).toEqual({
      player_ids: ['a', 'b'],
      tied: true,
      value: 5,
    })
    expect(pickLeader([])).toBeNull()
  })

  it('ignores a non-finite total instead of crowning nobody', () => {
    expect(pickLeader([{ player_id: 'a', value: NaN }, { player_id: 'b', value: 5 }])).toEqual({
      player_ids: ['b'],
      tied: false,
      value: 5,
    })
    expect(pickLeader([{ player_id: 'a', value: NaN }])).toBeNull()
  })

  it('crowns the lowest total when the game is a penalty game', () => {
    expect(
      pickLeader(
        [
          { player_id: 'a', value: 40 },
          { player_id: 'b', value: 12 },
        ],
        'lowest',
      ),
    ).toEqual({ player_ids: ['b'], tied: false, value: 12 })
  })
})

describe('closestToTarget', () => {
  it('ranks by distance and keeps the leader own score as the value', () => {
    expect(
      closestToTarget(
        [
          { player_id: 'a', total: 48 },
          { player_id: 'b', total: 55 },
        ],
        50,
      ),
    ).toEqual({ player_ids: ['a'], tied: false, value: 48 })
  })

  it('ignores a non-finite total instead of throwing on the winner lookup', () => {
    expect(closestToTarget([{ player_id: 'a', total: NaN }], 50)).toBeNull()
    expect(
      closestToTarget(
        [
          { player_id: 'a', total: Infinity },
          { player_id: 'b', total: 55 },
        ],
        50,
      ),
    ).toEqual({ player_ids: ['b'], tied: false, value: 55 })
  })

  it('reports a tie rather than inventing a winner', () => {
    expect(
      closestToTarget(
        [
          { player_id: 'a', total: 45 },
          { player_id: 'b', total: 55 },
        ],
        50,
      ),
    ).toEqual({ player_ids: ['a', 'b'], tied: true, value: 45 })
  })
})
