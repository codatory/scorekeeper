// Shared test doubles: a WebSocket the test drives by hand and a client wired to
// it. Everything time-related runs on vitest fake timers, which the caller owns.

import { vi } from 'vitest'
import { EventTypes, RoomState, ScoreEvent, newRoomState } from '../../domain/types'
import { fold } from '../../domain/fold'
import { MemoryPersistence } from '../persistence'
import { SocketLike, SyncClient, SyncClientOptions } from '../sync'

export interface Frame {
  op: string
  room_code?: string
  client_id?: string
  mode?: string
  last_seq?: number
  events?: ScoreEvent[]
  [key: string]: unknown
}

export class FakeSocket implements SocketLike {
  sent: string[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((data: string) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.closed = true
    this.onclose?.()
  }

  /** Every frame the client tried to send, decoded. */
  get frames(): Frame[] {
    return this.sent.map((raw) => JSON.parse(raw) as Frame)
  }

  hello(): Frame {
    const frame = this.frames[0]
    if (frame?.op !== 'HELLO') throw new Error(`first frame was not HELLO: ${JSON.stringify(frame)}`)
    return frame
  }

  /** All events the client has put on the wire, in order, across frames. */
  eventsSent(): ScoreEvent[] {
    return this.frames.flatMap((f) => (f.op === 'EVENTS' ? (f.events ?? []) : []))
  }

  /** Forgets what has been sent, so a test can assert on what comes next. */
  forget(): void {
    this.sent.length = 0
  }

  // --- driven by the test ---

  open(): void {
    this.onopen?.()
  }

  receive(frame: Record<string, unknown>): void {
    this.onmessage?.(JSON.stringify(frame))
  }

  welcome(currentSeq: number): void {
    this.receive({ op: 'WELCOME', current_seq: currentSeq })
  }

  snapshot(snapSeq: number, state: RoomState): void {
    this.receive({ op: 'SNAPSHOT', snap_seq: snapSeq, state })
  }

  echo(events: ScoreEvent[]): void {
    this.receive({ op: 'EVENTS', events })
  }

  /** The network dying: an error followed by the close that always follows it. */
  die(): void {
    this.closed = true
    this.onerror?.()
    this.onclose?.()
  }
}

export interface Harness {
  client: SyncClient
  sockets: FakeSocket[]
  /** The most recently created socket. */
  sock: () => FakeSocket
  statuses: string[]
  errors: Array<[string, string]>
  persistence: MemoryPersistence
}

export function makeClient(overrides: Partial<SyncClientOptions> = {}): Harness {
  const sockets: FakeSocket[] = []
  const statuses: string[] = []
  const errors: Array<[string, string]> = []
  const persistence =
    overrides.persistence instanceof MemoryPersistence
      ? overrides.persistence
      : new MemoryPersistence()

  const client = new SyncClient({
    roomCode: 'K7M9',
    clientId: 'cli_me',
    url: 'ws://test/ws?room=K7M9',
    persistence,
    // random() === 1 pins the jitter at the ceiling, so backoff delays are exact.
    random: () => 1,
    socketFactory: (url: string) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket
    },
    onStatus: (status) => statuses.push(status),
    onError: (code, message) => errors.push([code, message]),
    ...overrides,
  })
  return {
    client,
    sockets,
    sock: () => sockets[sockets.length - 1],
    statuses,
    errors,
    persistence,
  }
}

export function uid(n: number): string {
  return `01JTEST${String(n).padStart(19, '0')}`
}

export function gameStart(n: number): ScoreEvent {
  return {
    event_id: uid(n),
    room_code: 'K7M9',
    seq: 0,
    actor_id: 'cli_me',
    type: EventTypes.GameStarted,
    payload: {
      game_id: 'g_live',
      template_id: 'mtg_commander',
      engine: 'live_counter',
      title: 'Commander',
      participants: ['p_ana', 'p_bram'],
      config: { initial: { life: 40 } },
    },
  }
}

export function tap(n: number, value: number, extra: Record<string, unknown> = {}): ScoreEvent {
  return {
    event_id: uid(n),
    room_code: 'K7M9',
    seq: 0,
    actor_id: 'cli_me',
    type: EventTypes.ScoreDelta,
    payload: { player_id: 'p_ana', track: 'life', delta: value, ...extra },
  }
}

export function remote(n: number, player: string, value: number, seq: number): ScoreEvent {
  return {
    event_id: uid(n),
    room_code: 'K7M9',
    seq,
    actor_id: player === 'p_bram' ? 'cli_bram' : 'cli_other',
    type: EventTypes.ScoreDelta,
    payload: { player_id: player, track: 'life', delta: value },
  }
}

export function life(client: SyncClient | RoomState, player = 'p_ana'): number | undefined {
  const state = client instanceof SyncClient ? client.state : client
  return state.active_game?.counters[player]?.life
}

/** Folds events through the real reducer to build a state to hand back. */
export function serverState(events: ScoreEvent[]): RoomState {
  return fold(newRoomState('K7M9'), events)
}

/** Advances fake timers and lets the promise chain each flush() awaits run. */
export async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
}

/**
 * A connected client with a live-counter game started, the barrier frame sent,
 * and the wire forgotten -- so later assertions only see what happens next.
 */
export async function online(overrides: Partial<SyncClientOptions> = {}): Promise<Harness> {
  const h = makeClient(overrides)
  h.client.start()
  h.sock().open()
  h.sock().welcome(0)
  h.client.append(gameStart(1))
  await tick(0) // the barrier flush resolves a microtask later
  h.sock().forget()
  return h
}

/**
 * Also echoes the game start back, so the game is part of the client's
 * server-consistent base and not just its optimistic overlay -- which is the
 * state a real room reaches, since the server echoes to the originator.
 */
export async function acknowledged(h: Harness): Promise<Harness> {
  await h.client.flush()
  const game = h.sock().eventsSent().find((e) => e.type === EventTypes.GameStarted)
  if (!game) throw new Error('the game start never reached the wire')
  h.sock().echo([{ ...game, seq: 1 }])
  h.sock().forget()
  return h
}
