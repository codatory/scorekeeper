// What the client remembers between page loads, and the in-memory stand-in for
// browsers (and tests) that have no IndexedDB.
//
// The persisted state is always the *server-consistent* state: the snapshot plus
// every remote event folded on top. Local optimistic events live only in the
// outbox, so hydrating is "load the state, then re-apply the outbox" and an
// optimistic tap can never be counted twice by a reload.

import { RoomState, ScoreEvent } from '../domain/types'

export interface RoomRecord {
  room_code: string
  /** Server sequence the persisted state was folded to. */
  last_seq: number
  /** Server sequence the last SNAPSHOT arrived at, for diagnostics. */
  snap_seq: number
  state: RoomState | null
}

export interface Persistence {
  loadRoom(roomCode: string): Promise<RoomRecord | null>
  saveRoom(roomCode: string, record: { last_seq: number; snap_seq: number; state: RoomState }): Promise<void>
  loadOutbox(roomCode: string): Promise<ScoreEvent[]>
  appendOutbox(roomCode: string, events: ScoreEvent[]): Promise<void>
  removeOutbox(roomCode: string, eventIds: string[]): Promise<void>
  /** Rewrites the whole outbox for a room, used after coalescing rewrites it. */
  replaceOutbox(roomCode: string, events: ScoreEvent[]): Promise<void>
  clearRoom(roomCode: string): Promise<void>
}

export class MemoryPersistence implements Persistence {
  private rooms = new Map<string, RoomRecord>()
  private outbox = new Map<string, ScoreEvent[]>()

  async loadRoom(roomCode: string): Promise<RoomRecord | null> {
    const rec = this.rooms.get(roomCode)
    // Deep copy, like saveRoom's: a shallow spread shares every nested object, so
    // a caller that touches the hydrated state in place would be editing the
    // stored record itself.
    return rec ? structuredClone(rec) : null
  }

  async saveRoom(
    roomCode: string,
    record: { last_seq: number; snap_seq: number; state: RoomState },
  ): Promise<void> {
    this.rooms.set(roomCode, { room_code: roomCode, ...structuredClone(record) })
  }

  async loadOutbox(roomCode: string): Promise<ScoreEvent[]> {
    return structuredClone(this.outbox.get(roomCode) ?? [])
  }

  async appendOutbox(roomCode: string, events: ScoreEvent[]): Promise<void> {
    const list = this.outbox.get(roomCode) ?? []
    list.push(...structuredClone(events))
    this.outbox.set(roomCode, list)
  }

  async removeOutbox(roomCode: string, eventIds: string[]): Promise<void> {
    const list = this.outbox.get(roomCode)
    if (!list) return
    const gone = new Set(eventIds)
    this.outbox.set(
      roomCode,
      list.filter((e) => !gone.has(e.event_id)),
    )
  }

  async replaceOutbox(roomCode: string, events: ScoreEvent[]): Promise<void> {
    this.outbox.set(roomCode, structuredClone(events))
  }

  async clearRoom(roomCode: string): Promise<void> {
    this.rooms.delete(roomCode)
    this.outbox.delete(roomCode)
  }
}
