import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventTypes, ScoreEvent } from '../../domain/types'
import { MemoryPersistence } from '../persistence'
import { SyncClient } from '../sync'
import {
  FakeSocket,
  acknowledged,
  gameStart,
  life,
  makeClient,
  online,
  remote,
  serverState,
  tap,
  tick,
  uid,
} from './harness'

beforeEach(() => {
  vi.useFakeTimers()
})

// --- handshake ------------------------------------------------------------

describe('handshake', () => {
  it('greets the room with its watermark', () => {
    const h = makeClient()
    h.client.start()
    h.sock().open()

    expect(h.sock().hello()).toMatchObject({
      op: 'HELLO',
      room_code: 'K7M9',
      client_id: 'cli_me',
      mode: 'player',
      last_seq: 0,
    })
    expect(h.statuses).toEqual(['connecting', 'online'])
  })

  it('derives the socket URL from the page when none is given', () => {
    vi.stubGlobal('location', { protocol: 'https:', host: 'scores.test' })
    const h = makeClient({ url: undefined })
    expect(h.sockets).toEqual([])
    h.client.start()
    expect(h.sock().url).toBe('wss://scores.test/ws?room=K7M9')
    vi.unstubAllGlobals()
  })

  it('announces a tv connection and refuses to append from it', () => {
    const h = makeClient({ mode: 'tv' })
    h.client.start()
    h.sock().open()
    expect(h.sock().hello()).toMatchObject({ mode: 'tv' })

    expect(() => h.client.append(tap(1, 1))).toThrow(/read-only/)
    expect(h.client.pendingCount).toBe(0)
  })

  it('stops retrying when the room is gone', () => {
    const h = makeClient()
    h.client.start()
    h.sock().open()
    h.sock().receive({ op: 'ERROR', code: 'ROOM_NOT_FOUND', message: 'Room does not exist.' })

    expect(h.errors.map((e) => e[0])).toContain('ROOM_NOT_FOUND')
    expect(h.sockets).toHaveLength(1)
  })
})

// --- optimistic local application -----------------------------------------

describe('optimistic apply', () => {
  it('shows a tap before the network has seen it', async () => {
    const h = await online()
    h.client.append(tap(10, -3))
    expect(life(h.client)).toBe(-3)
    // the game start is still unconfirmed too
    expect(h.client.pendingCount).toBe(2)
  })

  it('applies with no connection at all', () => {
    const h = makeClient()
    h.client.append(gameStart(1))
    h.client.append(tap(10, -5))
    expect(life(h.client)).toBe(-5)
    expect(h.sockets).toHaveLength(0)
  })

  it('restores the same view after a reload, without double-counting', async () => {
    const persistence = new MemoryPersistence()
    const first = makeClient({ persistence })
    first.client.append(gameStart(1))
    first.client.append(tap(10, -4))
    await first.client.settled()

    const second = await SyncClient.hydrate({
      roomCode: 'K7M9',
      clientId: 'cli_me',
      url: 'ws://test/ws?room=K7M9',
      persistence,
      socketFactory: () => new FakeSocket('ws://test/ws?room=K7M9'),
    })
    expect(life(second)).toBe(-4)
    expect(second.pendingCount).toBe(2)
  })
})

// --- server acknowledgement of deduped resends -----------------------------

describe('ack', () => {
  it('retires resent events when the server acknowledges them', async () => {
    const h = await acknowledged(await online())
    h.client.append(tap(2, 5))
    await h.client.flush()
    expect(h.client.pendingCount).toBe(1)

    // Another tab sharing this outbox already sent the same event; the server
    // deduped this resend, so no echo will ever come back for it.
    h.sock().receive({ op: 'ACK', acknowledged: [uid(2)] })

    expect(h.client.pendingCount).toBe(0)
  })

  it('keeps events the server did not acknowledge', async () => {
    const h = await acknowledged(await online())
    h.client.append(tap(2, 5))
    await h.client.flush()

    // The ACK names a different event: this client's pending tap stays.
    h.sock().receive({ op: 'ACK', acknowledged: [uid(99)] })

    expect(h.client.pendingCount).toBe(1)
  })
})

// --- debounce, max-wait and coalescing on the wire -------------------------

describe('batching', () => {
  it('sends five taps as one +5 frame once the taps stop', async () => {
    const h = await acknowledged(await online())
    for (const n of [10, 11, 12, 13, 14]) h.client.append(tap(n, 1))

    // Nothing on the wire yet: the debounce window is still open.
    expect(h.sock().frames).toEqual([])

    await tick(199)
    expect(h.sock().frames).toEqual([])

    await tick(1)
    const frames = h.sock().frames
    expect(frames).toHaveLength(1)
    expect(frames[0].op).toBe('EVENTS')
    const events = h.sock().eventsSent()
    expect(events).toHaveLength(1)
    expect(events[0].payload).toMatchObject({ delta: 5, player_id: 'p_ana' })
    expect(life(h.client)).toBe(5)
  })

  it('streams at the max-wait cap while tapping never stops', async () => {
    const h = await acknowledged(await online())
    // A tap every 100ms keeps resetting the 200ms debounce, so without the cap
    // the TV would never see a score until the player paused.
    for (let i = 0; i < 4; i++) {
      h.client.append(tap(10 + i, 1))
      await tick(100)
      expect(h.sock().eventsSent()).toEqual([]) // still inside the debounce window
    }
    // The fourth tap lands at 300ms and the cap was armed by the first at 0ms,
    // so the batch goes out at 500ms, not 200ms after the last tap.
    await tick(99)
    expect(h.sock().eventsSent()).toEqual([])
    await tick(1)
    const sent = h.sock().eventsSent()
    expect(sent).toHaveLength(1)
    expect(
      sent.reduce((sum, e) => sum + Number((e.payload as Record<string, unknown>).delta), 0),
    ).toBe(4)
  })

  it('flushes a structural event without waiting for the debounce', async () => {
    const h = makeClient()
    h.client.start()
    h.sock().open()
    h.sock().welcome(0)
    h.sock().forget()

    h.client.append(tap(10, 2))
    expect(h.sock().frames).toEqual([])

    const game = gameStart(1)
    h.client.append(game)
    await tick(0) // the flush is immediate, not synchronous

    const frames = h.sock().frames
    expect(frames).toHaveLength(1)
    // The tap that was still in the debounce window travels with the barrier and
    // ahead of it, so the server folds them in the order they happened.
    expect((frames[0].events ?? []).map((e) => e.event_id)).toEqual([tap(10, 2).event_id, game.event_id])

    await tick(2000)
    expect(h.sock().frames).toHaveLength(1)
  })

  it('holds events while offline and sends them the moment the link returns', async () => {
    const h = await online()
    h.sock().die()

    h.client.append(tap(10, 1))
    h.client.append(tap(11, 2))
    await tick(5000)
    expect(h.sockets.length).toBeGreaterThan(1)
    expect(h.sock().eventsSent()).toEqual([]) // nothing left this device yet

    h.sock().open()
    h.sock().welcome(0)
    await tick(0)
    // The unconfirmed game start is resent verbatim, then the merged taps.
    expect(h.sock().eventsSent().map((e) => e.type)).toEqual([
      EventTypes.GameStarted,
      EventTypes.ScoreDelta,
    ])
    expect(h.sock().eventsSent()[1].payload).toMatchObject({ delta: 3 })
  })

  it('splits a backlog larger than the per-frame cap', async () => {
    const h = await acknowledged(await online())
    // Distinct cells, so nothing coalesces and the count is what is tested.
    for (let i = 0; i < 300; i++) {
      h.client.append(tap(1000 + i, 1, { player_id: `p_${i}` }))
    }
    await h.client.flush()
    expect(h.sock().frames.map((f) => f.events?.length)).toEqual([256, 44])
  })
})

// --- deduplication and the watermark --------------------------------------

describe('deduplication', () => {
  it('does not apply its own echo twice', async () => {
    const h = await online()
    h.client.append(tap(10, 4))
    await h.client.flush()
    const sent = h.sock().eventsSent().find((e) => e.event_id === tap(10, 4).event_id)!

    // The room echoes the game start first, exactly as it broadcast them.
    const game = gameStart(1)
    h.sock().echo([{ ...game, seq: 1 }, { ...sent, seq: 2 }])
    expect(life(h.client)).toBe(4)
    expect(h.client.watermark).toBe(2)
    expect(h.client.pendingCount).toBe(0)
  })

  it('treats a duplicate echo as harmless', async () => {
    const h = await online()
    h.client.append(tap(10, 4))
    await h.client.flush()
    const sent = h.sock().eventsSent().find((e) => e.event_id === tap(10, 4).event_id)!
    const game = gameStart(1)

    h.sock().echo([{ ...game, seq: 1 }, { ...sent, seq: 2 }])
    h.sock().echo([{ ...game, seq: 1 }, { ...sent, seq: 2 }])
    expect(life(h.client)).toBe(4)
  })

  it('folds another player event exactly once', async () => {
    const h = await acknowledged(await online())
    h.sock().echo([remote(500, 'p_bram', -7, 2)])
    h.sock().echo([remote(500, 'p_bram', -7, 2)])
    expect(life(h.client, 'p_bram')).toBe(-7)
    expect(h.client.watermark).toBe(2)
  })

  it('drops an event the server refuses to fold', async () => {
    const h = await acknowledged(await online())
    const broken: ScoreEvent = {
      event_id: uid(501),
      room_code: 'K7M9',
      seq: 2,
      actor_id: 'cli_bram',
      type: EventTypes.RoundFieldSet,
      payload: { player_id: 'p_bram', field: 'nonsense', value: 1 },
    }
    h.sock().echo([broken])
    expect(h.errors.map((e) => e[0])).toContain('EVENT_REJECTED')
    expect(h.client.state.active_game?.rounds ?? []).toHaveLength(0)
    // The watermark stays behind the event that failed to fold. Carrying it past
    // an event base does not contain would break base == fold(seq <= lastSeq):
    // the duplicate-echo skip and the snapshot path would both assume the fold
    // happened, and a reload would lose that event for good.
    expect(h.client.watermark).toBe(1)
  })

  it('forgets event_ids the server names as permanently rejected', async () => {
    const h = await acknowledged(await online())
    h.client.append(tap(10, 1))
    await h.client.flush()
    expect(h.sock().eventsSent()).toHaveLength(1)
    h.sock().forget()

    h.sock().receive({
      op: 'ERROR',
      code: 'BAD_REQUEST',
      message: 'event rejected',
      rejected: [tap(10, 1).event_id],
    })
    expect(h.client.pendingCount).toBe(0)

    // A later tap must not drag the poisoned event back onto the wire.
    h.client.append(tap(11, 2))
    await h.client.flush()
    const ids = h.sock().eventsSent().map((e) => e.event_id)
    expect(ids).not.toContain(tap(10, 1).event_id)
    expect(ids).toContain(tap(11, 2).event_id)
  })
})

// --- reconnect and backoff -------------------------------------------------

describe('reconnect', () => {
  it('backs off exponentially from 500ms and caps at 15s', async () => {
    const h = makeClient()
    h.client.start()
    expect(h.sockets).toHaveLength(1)

    const waits = [500, 1000, 2000, 4000, 8000, 15000]
    for (const [index, wait] of waits.entries()) {
      h.sock().die()
      await tick(wait - 1)
      expect(h.sockets).toHaveLength(index + 1)
      await tick(1)
      expect(h.sockets).toHaveLength(index + 2)
    }

    // Past the cap the delay stops growing.
    h.sock().die()
    await tick(14999)
    expect(h.sockets).toHaveLength(7)
    await tick(1)
    expect(h.sockets).toHaveLength(8)
  })

  it('resets the backoff after a successful welcome', async () => {
    const h = makeClient()
    h.client.start()
    h.sock().die()
    await tick(500)
    h.sock().open()
    h.sock().welcome(0)

    h.sock().die()
    await tick(499)
    expect(h.sockets).toHaveLength(2)
    await tick(1)
    expect(h.sockets).toHaveLength(3)
  })

  it('retries immediately when connectivity returns', async () => {
    const h = makeClient()
    h.client.start()
    h.sock().die()
    await tick(100) // well inside the first backoff window
    h.client.retryNow()
    expect(h.sockets).toHaveLength(2)
  })

  it('resends in-flight events verbatim instead of coalescing them again', async () => {
    const h = await acknowledged(await online())
    // Two cells that cannot merge, so any coalescing would be visible.
    h.client.append(tap(10, 1))
    h.client.append(tap(11, 1, { player_id: 'p_bram' }))
    await h.client.flush()
    const inFlight = h.sock().eventsSent()
    expect(inFlight.map((e) => (e.payload as Record<string, unknown>).delta)).toEqual([1, 1])
    h.sock().die()

    await tick(500)
    h.sock().open()
    h.sock().welcome(1)
    await tick(0)

    // Same ids, same deltas: merging one that the server may already hold would
    // let its dedup ring swallow a real tap.
    const resent = h.sock().eventsSent()
    expect(resent.map((e) => e.event_id)).toEqual(inFlight.map((e) => e.event_id))
    expect(resent.map((e) => (e.payload as Record<string, unknown>).delta)).toEqual([1, 1])
  })

  it('coalesces what never left the device before resending it', async () => {
    const h = await acknowledged(await online())
    h.client.append(tap(10, 1))
    h.client.append(tap(11, 1))
    h.sock().die()

    await tick(500)
    h.sock().open()
    h.sock().welcome(1)
    await tick(0)
    const sent = h.sock().eventsSent()
    expect(sent).toHaveLength(1)
    expect(sent[0].payload).toMatchObject({ delta: 2 })
  })
})

// --- snapshot handling -----------------------------------------------------

describe('snapshot', () => {
  it('replaces local state and keeps taps that never left the device', async () => {
    const h = await online()
    h.sock().die()
    await tick(500)
    h.sock().open()
    h.sock().welcome(3)
    // The server's truth: the game exists and nobody has tapped yet.
    h.sock().snapshot(3, serverState([{ ...gameStart(1), seq: 1 }]))
    expect(h.client.watermark).toBe(3)
    expect(life(h.client)).toBeUndefined()

    // A tap that is still inside the debounce window has provably never left
    // this device, so it rides on top of the snapshot instead of blinking out of
    // the UI until the next flush.
    h.client.append(tap(10, -2))
    expect(life(h.client)).toBe(-2)
    // Two, not one: `online()` left the game start unacked, and a snapshot does
    // not name the events it folded, so that one stays queued and resent too.
    expect(h.client.pendingCount).toBe(2)
  })

  it('keeps an in-flight tap whose echo was lost when a snapshot arrives', async () => {
    const h = await acknowledged(await online())
    const lost = tap(10, -2)
    h.client.append(lost)
    await h.client.flush() // in flight, echo lost
    h.sock().die()

    await tick(500)
    h.sock().open()
    h.sock().welcome(4)
    // This snapshot does already carry the tap -- but the frame says nothing of
    // the kind, and the case where the tap never reached the server at all looks
    // identical from here. Dropping it on the chance would delete a real tap from
    // every device forever, so it stays queued and gets resent. The resend is
    // deduped silently, and that silence is the known price (see the shortcut
    // note in applySnapshot).
    h.sock().snapshot(4, serverState([{ ...gameStart(1), seq: 1 }, { ...lost, seq: 2 }]))

    expect(h.client.pendingCount).toBe(1)
  })

  it('keeps the unacked outbox across a snapshot that may not cover it', async () => {
    const h = await acknowledged(await online())
    const lost = tap(10, -2)
    h.client.append(lost)
    await h.client.flush() // in flight, echo lost
    h.sock().die()

    await tick(500)
    h.sock().open()
    h.sock().welcome(4)
    h.sock().snapshot(4, serverState([{ ...gameStart(1), seq: 1 }]))
    await h.client.settled()

    // Rewriting the outbox from an overlay that had the tap removed would drop it
    // from IndexedDB as well, so a reload could not bring it back and the server
    // would never be told about it.
    const outbox = await h.persistence.loadOutbox('K7M9')
    expect(outbox.map((e) => e.event_id)).toContain(lost.event_id)
  })

  it('ignores a snapshot older than the watermark', async () => {
    const h = await acknowledged(await online())
    h.sock().echo([remote(600, 'p_bram', -3, 9)])
    const before = structuredClone(h.client.state)
    h.sock().snapshot(2, before)
    expect(h.client.state).toEqual(before)
    expect(h.client.watermark).toBe(9)
  })
})

// --- persistence -----------------------------------------------------------

describe('persistence', () => {
  it('writes the server-consistent state and the watermark together', async () => {
    const h = await online()
    h.client.append(tap(10, -2))
    await h.client.flush()
    h.sock().echo([{ ...gameStart(1), seq: 1 }, { ...tap(10, -2), seq: 2 }])
    await h.client.settled()

    const record = await h.persistence.loadRoom('K7M9')
    expect(record?.last_seq).toBe(2)
    // The persisted state is server truth: the confirmed tap is in it and the
    // outbox is empty, so a reload cannot apply it twice.
    expect(life(record!.state!)).toBe(-2)
    expect(await h.persistence.loadOutbox('K7M9')).toEqual([])
  })

  it('keeps unconfirmed taps in the outbox across a reload', async () => {
    const persistence = new MemoryPersistence()
    const h = makeClient({ persistence })
    h.client.start()
    h.client.append(gameStart(1))
    h.client.append(tap(10, -2))
    await h.client.settled()

    const outbox = await persistence.loadOutbox('K7M9')
    expect(outbox.map((e) => e.event_id)).toEqual([gameStart(1).event_id, tap(10, -2).event_id])

    const revived = await SyncClient.hydrate({
      roomCode: 'K7M9',
      clientId: 'cli_me',
      url: 'ws://test/ws?room=K7M9',
      persistence,
      socketFactory: () => new FakeSocket('ws://test/ws?room=K7M9'),
    })
    expect(life(revived)).toBe(-2)
    expect(revived.pendingCount).toBe(2)
  })

  it('survives a persistence backend that rejects', async () => {
    const broken = new MemoryPersistence()
    broken.saveRoom = async () => {
      throw new Error('quota exceeded')
    }
    const h = await acknowledged(await online({ persistence: broken }))
    h.sock().echo([remote(700, 'p_bram', -1, 2)])
    await h.client.settled()

    expect(h.errors.map((e) => e[0])).toContain('PERSISTENCE_FAILED')
    // Losing the cache must not stop the game.
    expect(life(h.client, 'p_bram')).toBe(-1)
  })
})
