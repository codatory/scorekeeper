import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { applyEvent } from '../../domain/reduce'
import { RoomState, newRoomState } from '../../domain/types'
import { GENERIC_ROUND_LEDGER } from '../../templates'
import * as A from '../../state/actions'
import type { RoomHandle } from '../../state/useRoom'
import { RoomPage } from '../Room'

// A static render must not open a socket or read IndexedDB, so the page is fed a
// handle over a hand-folded state instead of the live one.
const handleFor = vi.hoisted(() => vi.fn())
vi.mock('../../state/useRoom', () => ({ useRoom: () => handleFor() }))

function fold(state: RoomState, action: A.Action): void {
  applyEvent(state, A.toEvent('K7M9', 'cli_me', action))
}

function seated(...names: string[]): RoomState {
  const state = newRoomState('K7M9')
  for (const name of names) fold(state, A.addPlayer(state, name))
  return state
}

function render(state: RoomState): string {
  const handle: RoomHandle = {
    code: 'K7M9',
    ready: true,
    state,
    status: 'online',
    pending: 0,
    local: false,
    error: null,
    undoLabel: null,
    dispatch: () => undefined,
    undo: () => undefined,
    retry: () => undefined,
    dismissError: () => undefined,
    goLive: async () => 'K7M9',
  }
  handleFor.mockReturnValue(handle)
  return renderToStaticMarkup(<RoomPage code="K7M9" local={false} />)
}

describe('the room page before a game runs', () => {
  it('asks who is playing when nobody is seated', () => {
    const html = render(newRoomState('K7M9'))
    expect(html).toContain('Who is playing?')
    expect(html).toContain('New player name')
    expect(html).not.toContain('Oh Hell!')
  })

  it('keeps the roster open after the first name so the table can be filled in', () => {
    const html = render(seated('Ana'))
    expect(html).toContain('New player name')
    expect(html).toContain('Ana')
    // The picker joins the screen instead of replacing the roster on it.
    expect(html).toContain('Oh Hell!')
  })

  it('gives the screen to the board once a game is running', () => {
    const state = seated('Ana', 'Bram')
    fold(state, A.startGame(state, GENERIC_ROUND_LEDGER, state.player_order))
    const html = render(state)
    expect(html).not.toContain('New player name')
    expect(html).toContain('Add round')
  })
})
