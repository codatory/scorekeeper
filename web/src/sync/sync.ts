// SyncClient: the offline-first bridge between the local reducer and the room.
//
// The model is one invariant, and everything else follows from it:
//
//     base == the state after folding every server event with seq <= lastSeq
//
// `base` is what gets persisted. Anything the user did that the server has not
// confirmed yet has seq 0 and lives in the overlay, never in base, so a reload
// can never count a tap twice: it restores base + watermark and re-applies the
// outbox on top.
//
// Two queues, not one, because coalescing is only safe for events the server
// cannot have seen:
//   buffer    -- never sent. Safe to merge (sums, latest-wins).
//   inFlight  -- sent, awaiting its echo. Must be resent verbatim; merging one
//                into a fresh id would let the server's dedup ring swallow the
//                difference. After a reload the whole outbox is treated as
//                inFlight for exactly this reason.

import { applyEvent } from '../domain/reduce'
import { cloneState, fold, normalizeState } from '../domain/fold'
import { RoomState, ScoreEvent, newRoomState } from '../domain/types'
import { Persistence } from './persistence'
import { chunkForSend, coalesce, isBarrier } from './coalesce'
import { solveProof } from './pow'
import { WS_ENDPOINT } from '../lib/api'

export type SyncStatus = 'idle' | 'connecting' | 'online' | 'offline'

/** The subset of WebSocket the client uses, so tests can drive it directly. */
export interface SocketLike {
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: (() => void) | null
  onmessage: ((data: string) => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
}

/** A hashcash challenge the server issues to a suspect address. */
export interface ProofChallenge {
  challenge: string
  difficulty: number
}

// maxProofAttempts caps how many challenges one wrong-code episode answers
// before the client stops: a wrong code draws a fresh challenge forever, and
// a room that does not exist cannot be solved into existence.
const maxProofAttempts = 3

/** Mirror of protocol.ServerFrame. */
export interface ServerFrame {
  op: string
  current_seq?: number
  snap_seq?: number
  state?: RoomState
  events?: ScoreEvent[]
  code?: string
  message?: string
  rejected?: string[]
  acknowledged?: string[]
  proof?: ProofChallenge
}

export interface SyncClientOptions {
  roomCode: string
  clientId: string
  /** `tv` connections are read-only: they render and never append. */
  mode?: 'player' | 'tv'
  url?: string
  persistence?: Persistence
  socketFactory?: (url: string) => SocketLike
  debounceMs?: number
  maxWaitMs?: number
  backoffMinMs?: number
  backoffMaxMs?: number
  /** Injected so backoff jitter is reproducible in tests. */
  random?: () => number
  now?: () => number
  onState?: (state: RoomState) => void
  onStatus?: (status: SyncStatus, detail?: string) => void
  onError?: (code: string, message: string) => void
}

const defaultUrl = (roomCode: string): string => {
  if (typeof location === 'undefined') {
    throw new Error('sync: no url configured and no browser location to derive one from')
  }
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
  // Encoded even though a validated room code is alphanumeric: a code that ever
  // carries '&', '#' or whitespace must not alter the query of the connection
  // target.
  return `${scheme}//${location.host}${WS_ENDPOINT}?room=${encodeURIComponent(roomCode)}`
}

export class SyncClient {
  readonly roomCode: string
  readonly clientId: string
  readonly mode: 'player' | 'tv'

  private readonly opts: SyncClientOptions
  private readonly url: string
  private readonly persistence: Persistence | null
  private readonly socketFactory: (url: string) => SocketLike
  private readonly debounceMs: number
  private readonly maxWaitMs: number
  private readonly backoffMinMs: number
  private readonly backoffMaxMs: number
  private readonly random: () => number
  private readonly now: () => number

  private base: RoomState
  private lastSeq = 0
  private snapSeq = 0

  private buffer: ScoreEvent[] = []
  private inFlight: ScoreEvent[] = []

  private socket: SocketLike | null = null
  private open = false
  private stopped = true
  private attempt = 0
  // pendingProof is the solved answer the next HELLO carries. proofAttempts
  // caps how many challenges one wrong-code episode draws before the client
  // gives up: a wrong code is unanswerable, and solving forever helps no one.
  private pendingProof: { challenge: string; nonce: string } | null = null
  private proofAttempts = 0
  // proofSolving defers the reconnect until a solve is stored: a HELLO that
  // goes out before the answer does draws a fresh challenge and burns the
  // attempt cap without ever presenting the proof.
  private proofSolving = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private flushDeadline: number | null = null
  private ops: Promise<void> = Promise.resolve()

  constructor(options: SyncClientOptions) {
    this.opts = options
    this.roomCode = options.roomCode.toUpperCase()
    this.clientId = options.clientId
    this.mode = options.mode ?? 'player'
    this.url = options.url ?? defaultUrl(this.roomCode)
    this.persistence = options.persistence ?? null
    this.socketFactory = options.socketFactory ?? browserSocket
    this.debounceMs = options.debounceMs ?? 200
    this.maxWaitMs = options.maxWaitMs ?? 500
    this.backoffMinMs = options.backoffMinMs ?? 500
    this.backoffMaxMs = options.backoffMaxMs ?? 15000
    this.random = options.random ?? Math.random
    this.now = options.now ?? Date.now
    this.base = newRoomState(this.roomCode)
  }

  /**
   * Restores whatever the last session left behind. The persisted outbox is
   * loaded as in-flight rather than unsent: after a reload there is no way to
   * prove an event never reached the server, and coalescing one that did would
   * lose the difference.
   *
   * The restored state is reported through onState on the way out. A joiner
   * whose watermark already matches the room is told so with a bare WELCOME --
   * no snapshot, no tail -- so nothing else would ever emit, and the caller
   * would render a table it has already loaded.
   */
  static async hydrate(options: SyncClientOptions): Promise<SyncClient> {
    const client = new SyncClient(options)
    if (client.persistence) {
      try {
        const record = await client.persistence.loadRoom(client.roomCode)
        if (record?.state) {
          client.base = normalizeState(cloneState(record.state))
          client.lastSeq = record.last_seq
          client.snapSeq = record.snap_seq
        }
      } catch (err) {
        // Private mode, a quota hit, a corrupt record: a storage outage degrades
        // to an online-only session rather than bricking it. Starting from
        // watermark 0 makes the server send a full snapshot, which is the truth.
        client.base = newRoomState(client.roomCode)
        client.lastSeq = 0
        client.snapSeq = 0
        client.fail('PERSISTENCE_FAILED', String(err))
      }
      try {
        client.inFlight = await client.persistence.loadOutbox(client.roomCode)
      } catch (err) {
        // Only the outbox read failed. Keep whatever snapshot was restored --
        // discarding it too would let one transient quota error throw away a
        // game the device already had. The outbox starts empty; rows that were
        // merely unreadable this once come back on the next hydrate.
        client.inFlight = []
        client.fail('PERSISTENCE_FAILED', String(err))
      }
    }
    client.emit()
    return client
  }

  get status(): SyncStatus {
    return this.stopped ? 'idle' : this.open ? 'online' : 'offline'
  }

  /** What the UI renders: server truth plus the unconfirmed local overlay. */
  get state(): RoomState {
    return fold(cloneState(this.base), this.overlay())
  }

  get watermark(): number {
    return this.lastSeq
  }

  /** Local events that have not been confirmed by the server yet. */
  get pendingCount(): number {
    return this.inFlight.length + this.buffer.length
  }

  /** Awaits every queued IndexedDB write. Tests and shutdown use this. */
  async settled(): Promise<void> {
    await this.ops
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.connect()
  }

  stop(): void {
    this.stopped = true
    this.clearReconnectTimer()
    this.clearFlushTimer()
    const socket = this.socket
    this.socket = null
    this.open = false
    socket?.close()
  }

  /**
   * Records a user action: applied to the local state immediately, queued for the
   * wire, and persisted so a dead network or a closed tab cannot lose it.
   */
  append(event: ScoreEvent): ScoreEvent {
    if (this.mode === 'tv') throw new Error('sync: tv connections are read-only')
    const local: ScoreEvent = {
      ...event,
      room_code: this.roomCode,
      actor_id: this.clientId,
      seq: 0,
    }
    this.buffer.push(local)
    this.emit()

    const persistence = this.persistence
    if (persistence) this.persist(() => persistence.appendOutbox(this.roomCode, [local]))

    // A structural event fixes the order of everything before it, so the batch
    // goes now rather than after the debounce window.
    if (isBarrier(local)) void this.flush()
    else this.armFlush()
    return local
  }

  /**
   * Sends everything that is waiting. In-flight events go out verbatim first (a
   * resend is harmless: the server dedups by event_id), then the coalesced
   * buffer. Offline this is a no-op and the events simply stay in the outbox.
   */
  async flush(): Promise<void> {
    if (this.mode === 'tv' || !this.open) {
      // Offline (or a TV): nothing can be sent, but the buffered events must
      // keep their deadline armed -- clearing the timer here and returning
      // strands them until the next append or WELCOME happens to flush.
      if (this.buffer.length > 0) this.armFlush()
      return
    }
    this.clearFlushTimer()
    const wire = [...this.inFlight, ...coalesce(this.buffer)]
    if (wire.length === 0) return
    this.inFlight = wire
    this.buffer = []
    await this.syncOutbox()
    for (const chunk of chunkForSend(wire)) {
      this.send({ op: 'EVENTS', events: chunk })
    }
  }

  /**
   * Hook for the browser `online` event: skip the remaining backoff and try
   * immediately, which is what makes walking back into Wi-Fi feel instant.
   */
  retryNow(): void {
    if (this.stopped || this.open) return
    this.clearReconnectTimer()
    this.attempt = 0
    this.connect()
  }

  // --- connection ---------------------------------------------------------

  private connect(): void {
    this.setStatus('connecting')
    // A socket left over from a previous attempt has to go: retryNow() can fire
    // while one is still CONNECTING, and an orphaned socket would keep talking to
    // the server until it times the peer out, with nothing on this side attached.
    const prior = this.socket
    if (prior) {
      this.socket = null
      prior.onopen = null
      prior.onmessage = null
      prior.onclose = null
      prior.onerror = null
      prior.close()
    }
    let socket: SocketLike
    try {
      socket = this.socketFactory(this.url)
    } catch (err) {
      this.fail('SOCKET_FAILED', String(err))
      this.setStatus('offline', String(err))
      this.scheduleReconnect()
      return
    }
    this.socket = socket
    this.open = false
    socket.onopen = () => {
      if (this.socket !== socket) return
      this.open = true
      // "online" means the link is up, which is what a connection dot means to a
      // player; the HELLO/WELCOME exchange is what makes the state current.
      this.setStatus('online')
      this.send({
        op: 'HELLO',
        room_code: this.roomCode,
        client_id: this.clientId,
        mode: this.mode,
        last_seq: this.lastSeq,
        // Advertise proof capability: only clients that can answer a challenge
        // are challenged, so an older peer never locks itself out.
        proofs: true,
        // A solved answer rides the next HELLO after a PROOF_REQUIRED.
        ...(this.pendingProof ? { proof: this.pendingProof } : {}),
      })
    }
    socket.onmessage = (data) => {
      if (this.socket !== socket) return
      this.handleFrame(data)
    }
    socket.onclose = () => {
      if (this.socket !== socket) return
      this.socket = null
      this.open = false
      if (this.stopped) return
      this.setStatus('offline')
      this.scheduleReconnect()
    }
    socket.onerror = () => {
      // coder/websocket closes after an error, so onclose owns the retry.
    }
  }

  /**
   * Solves a PROOF_REQUIRED challenge and stores the answer for the next
   * HELLO. The server closes the challenged socket, so the reconnect carries
   * the answer -- the reconnect waits for the solve, then this reconnects.
   */
  private async answerProof(challenge: ProofChallenge): Promise<void> {
    this.proofSolving = true
    const solution = await solveProof(challenge.challenge, challenge.difficulty)
    this.proofSolving = false
    if (!solution || this.stopped) return
    this.pendingProof = { challenge: challenge.challenge, nonce: solution.nonce }
    this.retryNow()
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return
    // A solve in flight owns the retry: answerProof reconnects when the answer
    // is ready, and a HELLO that races ahead of it would draw a fresh
    // challenge without ever presenting the proof.
    if (this.proofSolving) return
    const capped = Math.min(this.attempt, 16)
    const ceiling = Math.min(this.backoffMaxMs, this.backoffMinMs * 2 ** capped)
    this.attempt += 1
    // Full-ish jitter: a room where twelve phones all lose the ship's Wi-Fi at
    // once must not have all twelve reconnect on the same tick.
    const delay = Math.round(ceiling * (0.5 + 0.5 * this.random()))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }

  private handleFrame(raw: string): void {
    let frame: ServerFrame
    try {
      frame = JSON.parse(raw) as ServerFrame
    } catch {
      this.fail('BAD_FRAME', 'server sent a frame that is not JSON')
      return
    }

    switch (frame.op) {
      case 'WELCOME':
        this.attempt = 0
        // A join that landed is not a guess: the proof episode is over.
        this.proofAttempts = 0
        this.pendingProof = null
        this.setStatus('online')
        // Anything left in the outbox is exactly what a blip swallowed.
        void this.flush()
        return

      case 'SNAPSHOT':
        if (frame.state) this.applySnapshot(frame.snap_seq ?? 0, frame.state)
        return

      case 'EVENTS':
        if (frame.events) this.applyRemote(frame.events)
        return

      case 'ACK':
        // The server already had these ids when they arrived. A deduped resend
        // earns no broadcast echo, so the outbox has to retire them here: this
        // is what clears the pending dot and retires events a snapshot absorbed.
        if (frame.acknowledged?.length) this.dropEventIds(frame.acknowledged)
        return

      case 'ERROR': {
        const code = frame.code ?? 'ERROR'
        if (frame.rejected?.length) this.dropEventIds(frame.rejected)
        if (code === 'PROOF_REQUIRED' && frame.proof) {
          // The server wants work before it answers another join from this
          // address. The challenged socket closes, so the answer rides the
          // reconnect's HELLO.
          this.proofAttempts++
          if (this.proofAttempts > maxProofAttempts) {
            this.stop()
            this.fail('PROOF_REQUIRED', 'the room could not be verified; check the code')
            return
          }
          void this.answerProof(frame.proof)
          return
        }
        this.fail(code, frame.message ?? code)
        if (code === 'ROOM_NOT_FOUND' || code === 'ROOM_FULL') {
          // Retrying cannot fix either of these, so stop hammering the door.
          this.stop()
        }
        return
      }

      default:
        this.fail('UNKNOWN_OP', `unknown op ${JSON.stringify(frame.op)}`)
    }
  }

  private applySnapshot(snapSeq: number, state: RoomState): void {
    if (snapSeq < this.lastSeq) return // a stale snapshot tells us nothing new
    this.base = normalizeState(cloneState(state))
    this.lastSeq = snapSeq
    this.snapSeq = snapSeq
    // Unacked events stay queued. A snapshot does not name the events it folded,
    // so one whose echo was lost cannot be told apart from one the server never
    // received, and dropping it would leave the whole room permanently short of a
    // real tap. The price is the mirror-image case: an event the snapshot did
    // absorb lingers in this device's overlay, because resending a duplicate is
    // deduped silently and nothing echoes it away.
    // shortcut: needs the server to ack deduped event_ids to clear the overlay,
    // which is a protocol change; the outbox is bounded by the echo either way.
    this.emit()
    this.persistState()
  }

  private applyRemote(events: ScoreEvent[]): void {
    // Remote events fold into base, not into the view. That is safe because the
    // server broadcasts in canonical seq order and echoes to the originator, so
    // whatever an event depends on -- the GAME_STARTED it scores against, say --
    // has already been folded, whether it arrived from another phone or from our
    // own outbox.
    let maxSeq = this.lastSeq
    let folded = false
    let confirmed = false
    for (const event of events) {
      const seq = typeof event.seq === 'number' ? event.seq : 0
      // base already covers everything at or below the watermark, which is what
      // makes a duplicate echo -- or a resend after a reload -- a no-op.
      if (seq > 0 && seq <= this.lastSeq) {
        confirmed = confirmed || this.drop(event.event_id)
        continue
      }
      try {
        applyEvent(this.base, event)
      } catch (err) {
        // One malformed event from another client must not wedge this one. An
        // event that throws here is unappliable on this client even though the
        // server applied it -- the two reducers disagree, which is a parity
        // violation -- so "ask for it again" can only produce the same throw.
        // The watermark moves on, the failure is reported, and the divergence
        // self-heals: the next snapshot past this seq replaces base wholesale.
        this.fail('EVENT_REJECTED', `${event.event_id}: ${String(err)}`)
        continue
      }
      // The watermark only moves to a seq that is provably folded into base.
      if (seq > maxSeq) maxSeq = seq
      confirmed = this.drop(event.event_id) || confirmed
      folded = true
    }
    const moved = maxSeq !== this.lastSeq
    this.lastSeq = maxSeq
    if (!folded && !moved && !confirmed) return
    this.emit()
    this.persistState()
    if (confirmed) void this.syncOutbox()
  }

  /** Drops a confirmed event from the queues; true when it was actually there. */
  private drop(eventId: string): boolean {
    const before = this.inFlight.length + this.buffer.length
    this.inFlight = this.inFlight.filter((e) => e.event_id !== eventId)
    this.buffer = this.buffer.filter((e) => e.event_id !== eventId)
    return this.inFlight.length + this.buffer.length !== before
  }

  private dropEventIds(eventIds: string[]): void {
    const gone = new Set(eventIds)
    this.inFlight = this.inFlight.filter((e) => !gone.has(e.event_id))
    this.buffer = this.buffer.filter((e) => !gone.has(e.event_id))
    this.emit()
    void this.syncOutbox()
  }

  // --- batching -----------------------------------------------------------

  private armFlush(): void {
    const now = this.now()
    if (this.flushDeadline === null) this.flushDeadline = now + this.maxWaitMs
    const wait = Math.max(0, Math.min(this.debounceMs, this.flushDeadline - now))
    // Only the timer is re-armed here. Clearing the deadline as well would reset
    // the cap on every tap, and sustained tapping would never flush at all.
    if (this.flushTimer !== null) clearTimeout(this.flushTimer)
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flushDeadline = null
      void this.flush()
    }, wait)
  }

  private clearFlushTimer(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    this.flushDeadline = null
  }

  // --- state and persistence ---------------------------------------------

  private overlay(): ScoreEvent[] {
    return [...this.inFlight, ...this.buffer]
  }

  private emit(): void {
    this.opts.onState?.(this.state)
  }

  private persistState(): void {
    const persistence = this.persistence
    if (!persistence) return
    // Cloned now, so the persisted state and the watermark written with it
    // describe the same instant even if the write lands after the next event.
    const record = {
      last_seq: this.lastSeq,
      snap_seq: this.snapSeq,
      state: cloneState(this.base),
    }
    this.persist(() => persistence.saveRoom(this.roomCode, record))
  }

  private syncOutbox(): Promise<void> {
    const persistence = this.persistence
    if (!persistence) return Promise.resolve()
    const events = this.overlay()
    this.persist(() => persistence.replaceOutbox(this.roomCode, events))
    return this.ops
  }

  private persist(op: () => Promise<void>): void {
    this.ops = this.ops.then(op, op).catch((err) => {
      this.fail('PERSISTENCE_FAILED', String(err))
    })
  }

  private send(frame: Record<string, unknown>): void {
    if (!this.socket || !this.open) return
    try {
      this.socket.send(JSON.stringify(frame))
    } catch (err) {
      // `open` is this client's own flag and can lag the close frame, so send()
      // throws right up until onclose lands. The events are still in the outbox,
      // so treat the link as down and let the reconnect resend them.
      this.socket = null
      this.open = false
      this.setStatus('offline')
      this.scheduleReconnect()
      this.fail('SEND_FAILED', String(err))
    }
  }

  private setStatus(status: SyncStatus, detail?: string): void {
    this.opts.onStatus?.(status, detail)
  }

  private fail(code: string, message: string): void {
    this.opts.onError?.(code, message)
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }
}

/** The real browser WebSocket, narrowed to SocketLike. */
export function browserSocket(url: string): SocketLike {
  const ws = new WebSocket(url)
  const socket: SocketLike = {
    send: (data) => void ws.send(data),
    close: (code, reason) => (code === undefined ? ws.close() : ws.close(code, reason)),
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  }
  ws.onopen = () => socket.onopen?.()
  ws.onmessage = (event) => {
    if (typeof event.data === 'string') socket.onmessage?.(event.data)
  }
  ws.onclose = () => socket.onclose?.()
  ws.onerror = () => socket.onerror?.()
  return socket
}
