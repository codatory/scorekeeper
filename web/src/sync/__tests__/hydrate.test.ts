// Restoring a room the server already considers current. The UI only ever sees
// state through onState, so a client that hydrates and is then told "nothing
// new" still has to report what it restored.

import { describe, expect, it, vi } from 'vitest'
import { RoomState, newRoomState } from '../../domain/types'
import { fold } from '../../domain/fold'
import { MemoryPersistence } from '../persistence'
import { SyncClient } from '../sync'
import { FakeSocket, gameStart, tap } from './harness'

async function restored(persistence: MemoryPersistence): Promise<RoomState> {
  const state = fold(newRoomState('K7M9'), [{ ...gameStart(1), seq: 1 }, { ...tap(2, 3), seq: 2 }])
  await persistence.saveRoom('K7M9', { last_seq: 2, snap_seq: 1, state })
  return state
}

describe('hydrate', () => {
  it('reports the restored state when the server has nothing new to send', async () => {
    vi.useFakeTimers()
    const persistence = new MemoryPersistence()
    const expected = await restored(persistence)

    const seen: RoomState[] = []
    const sockets: FakeSocket[] = []
    const client = await SyncClient.hydrate({
      roomCode: 'K7M9',
      clientId: 'cli_me',
      url: 'ws://test/ws?room=K7M9',
      persistence,
      random: () => 1,
      socketFactory: (url) => {
        const socket = new FakeSocket(url)
        sockets.push(socket)
        return socket
      },
      onState: (next) => seen.push(next),
    })
    client.start()
    sockets[0].open()
    // The watermark matches the room, so the server answers with a WELCOME and
    // nothing else -- exactly what a second tab of the same browser gets.
    sockets[0].welcome(2)

    expect(client.state.active_game?.game_id).toBe(expected.active_game?.game_id)
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[seen.length - 1].active_game?.game_id).toBe('g_live')
    vi.useRealTimers()
  })
})
