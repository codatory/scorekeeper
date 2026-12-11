import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { EventTypes, ScoreEvent, newRoomState } from '../../domain/types'
import { IDBPersistence, persistenceFor } from '../idb'
import { SyncClient } from '../sync'
import { FakeSocket, life, tap, uid } from './harness'

function event(n: number, value: number): ScoreEvent {
  return {
    event_id: uid(n),
    room_code: 'K7M9',
    seq: 0,
    actor_id: 'cli_me',
    type: EventTypes.ScoreDelta,
    payload: { player_id: 'p_ana', track: 'life', delta: value },
  }
}

describe('IDBPersistence', () => {
  let store: IDBPersistence

  beforeEach(async () => {
    // fake-indexeddb gives the whole file one factory, so each test wipes the
    // rooms it is about to use rather than inheriting the last test's rows.
    store = new IDBPersistence(globalThis.indexedDB)
    await store.clearRoom('K7M9')
    await store.clearRoom('Q4T2')
  })

  it('reports nothing remembered for an unknown room', async () => {
    expect(await store.loadRoom('ZZZZ')).toBeNull()
    expect(await store.loadOutbox('ZZZZ')).toEqual([])
  })

  it('round-trips the state and its watermark together', async () => {
    const state = newRoomState('K7M9')
    state.name = 'Cabin'
    state.active_game = {
      game_id: 'g_1',
      template_id: 'mtg_commander',
      engine: 'live_counter',
      title: 'Commander',
      config: {},
      participants: ['p_ana'],
      dealer_index: 0,
      current_round: 1,
      round_phase: 'scoring',
      rounds: [],
      counters: { p_ana: { life: 33 } },
      categories: {},
      clocks: {},
      started_at: '2026-12-09T19:00:00Z',
    }
    await store.saveRoom('K7M9', { last_seq: 41, snap_seq: 40, state })

    const record = await store.loadRoom('K7M9')
    expect(record).toMatchObject({ room_code: 'K7M9', last_seq: 41, snap_seq: 40 })
    expect(record?.state?.name).toBe('Cabin')
    expect(record?.state?.active_game?.counters.p_ana.life).toBe(33)
  })

  it('overwrites the stored state rather than appending to it', async () => {
    const state = newRoomState('K7M9')
    state.name = 'first'
    await store.saveRoom('K7M9', { last_seq: 1, snap_seq: 0, state })
    state.name = 'second'
    await store.saveRoom('K7M9', { last_seq: 2, snap_seq: 0, state })

    const record = await store.loadRoom('K7M9')
    expect(record?.state?.name).toBe('second')
    expect(record?.last_seq).toBe(2)
  })

  it('keeps outbox insertion order across reloads', async () => {
    await store.appendOutbox('K7M9', [event(1, 1), event(2, 2)])
    await store.appendOutbox('K7M9', [event(3, 3)])

    const outbox = await store.loadOutbox('K7M9')
    expect(outbox.map((e) => e.event_id)).toEqual([uid(1), uid(2), uid(3)])
  })

  it('removes confirmed events by id and leaves the rest in order', async () => {
    await store.appendOutbox('K7M9', [event(1, 1), event(2, 2), event(3, 3)])
    await store.removeOutbox('K7M9', [uid(2)])
    expect((await store.loadOutbox('K7M9')).map((e) => e.event_id)).toEqual([uid(1), uid(3)])
  })

  it('rewrites the whole outbox after coalescing', async () => {
    await store.appendOutbox('K7M9', [event(1, 1), event(2, 1), event(3, 1)])
    await store.replaceOutbox('K7M9', [event(1, 3)])
    const outbox = await store.loadOutbox('K7M9')
    expect(outbox).toHaveLength(1)
    expect(outbox[0].payload).toMatchObject({ delta: 3 })
  })

  it('keeps rooms apart', async () => {
    await store.appendOutbox('K7M9', [event(1, 1)])
    await store.appendOutbox('Q4T2', [event(2, 2)])
    expect((await store.loadOutbox('K7M9')).map((e) => e.event_id)).toEqual([uid(1)])
    expect((await store.loadOutbox('Q4T2')).map((e) => e.event_id)).toEqual([uid(2)])
  })

  it('clears everything a room owns', async () => {
    const state = newRoomState('K7M9')
    await store.saveRoom('K7M9', { last_seq: 5, snap_seq: 5, state })
    await store.appendOutbox('K7M9', [event(1, 1)])
    await store.clearRoom('K7M9')

    expect(await store.loadRoom('K7M9')).toBeNull()
    expect(await store.loadOutbox('K7M9')).toEqual([])
  })

  it('is what persistenceFor hands out when IndexedDB exists', () => {
    expect(persistenceFor()).toBeInstanceOf(IDBPersistence)
  })

  it('tries again after an open fails instead of caching the failure', async () => {
    // A transient open failure -- private mode, a quota blip, an upgrade blocked
    // by another tab -- must not be remembered. Caching the rejected promise would
    // fail every later call with the stale error after the database is fine again,
    // which strands the outbox for the rest of the page session.
    let attempts = 0
    const factory = {
      open(name: string, version?: number) {
        attempts++
        if (attempts === 1) {
          const request: Record<string, unknown> = {}
          queueMicrotask(() => (request.onerror as (() => void) | undefined)?.())
          return request as unknown as IDBOpenDBRequest
        }
        return globalThis.indexedDB.open(name, version)
      },
    } as unknown as IDBFactory

    const flaky = new IDBPersistence(factory)
    await expect(flaky.loadOutbox('K7M9')).rejects.toBeInstanceOf(Error)
    expect(attempts).toBe(1)

    await flaky.appendOutbox('K7M9', [event(1, 1)])
    expect(attempts).toBe(2)
    expect((await flaky.loadOutbox('K7M9')).map((e) => e.event_id)).toEqual([uid(1)])
  })
})

describe('SyncClient over real IndexedDB', () => {
  it('carries an offline burst through a reload and up on reconnect', async () => {
    const persistence = new IDBPersistence(globalThis.indexedDB)
    await persistence.clearRoom('K7M9')
    const sockets: FakeSocket[] = []
    const factory = (url: string) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket
    }

    const first = await SyncClient.hydrate({
      roomCode: 'K7M9',
      clientId: 'cli_me',
      url: 'ws://test/ws?room=K7M9',
      persistence,
      socketFactory: factory,
    })
    first.append({
      event_id: uid(0),
      room_code: 'K7M9',
      seq: 0,
      actor_id: 'cli_me',
      type: EventTypes.GameStarted,
      payload: {
        game_id: 'g_live',
        template_id: 'mtg_commander',
        engine: 'live_counter',
        title: 'Commander',
        participants: ['p_ana'],
      },
    })
    first.append(tap(10, -1))
    first.append(tap(11, -2))
    await first.settled()
    expect(life(first)).toBe(-3)

    const revived = await SyncClient.hydrate({
      roomCode: 'K7M9',
      clientId: 'cli_me',
      url: 'ws://test/ws?room=K7M9',
      persistence,
      socketFactory: factory,
    })
    expect(life(revived)).toBe(-3)
    expect(revived.pendingCount).toBe(3)

    revived.start()
    sockets[sockets.length - 1].open()
    expect(sockets[sockets.length - 1].hello()).toMatchObject({ op: 'HELLO', last_seq: 0 })
  })
})
