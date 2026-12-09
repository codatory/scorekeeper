// IndexedDB binding for the offline cache: `snapshot`, `last_seq` and `outbox`.
//
// Written against the raw IndexedDB API rather than a helper library -- the three
// stores and their handful of queries do not justify a dependency, and the
// transaction semantics are exactly the ones the outbox needs (an append and its
// index update commit together or not at all).

import { RoomState, ScoreEvent } from '../domain/types'
import { MemoryPersistence, Persistence, RoomRecord } from './persistence'

const DB_NAME = 'scorekeeper'
const DB_VERSION = 1
const SNAPSHOT = 'snapshot'
const LAST_SEQ = 'last_seq'
const OUTBOX = 'outbox'

interface SnapshotRow {
  room_code: string
  snap_seq: number
  last_seq: number
  state: RoomState | null
}

interface LastSeqRow {
  room_code: string
  last_seq: number
  snap_seq: number
}

interface OutboxRow {
  n?: number
  room_code: string
  event_id: string
  event: ScoreEvent
}

export class IDBPersistence implements Persistence {
  private factory: IDBFactory
  private opening: Promise<IDBDatabase> | null = null

  constructor(factory: IDBFactory) {
    this.factory = factory
  }

  private open(): Promise<IDBDatabase> {
    if (!this.opening) {
      this.opening = new Promise<IDBDatabase>((resolve, reject) => {
        const request = this.factory.open(DB_NAME, DB_VERSION)
        request.onupgradeneeded = () => {
          const db = request.result
          if (!db.objectStoreNames.contains(SNAPSHOT)) db.createObjectStore(SNAPSHOT, { keyPath: 'room_code' })
          if (!db.objectStoreNames.contains(LAST_SEQ)) db.createObjectStore(LAST_SEQ, { keyPath: 'room_code' })
          if (!db.objectStoreNames.contains(OUTBOX)) {
            const outbox = db.createObjectStore(OUTBOX, { keyPath: 'n', autoIncrement: true })
            // Auto-increment keys preserve insertion order, which is what the
            // outbox has to hand back after a reload mid-burst.
            outbox.createIndex('room', 'room_code')
          }
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    }
    return this.opening
  }

  async loadRoom(roomCode: string): Promise<RoomRecord | null> {
    const db = await this.open()
    const row = await get<SnapshotRow>(db, SNAPSHOT, roomCode)
    if (!row) return null
    return {
      room_code: roomCode,
      last_seq: row.last_seq ?? 0,
      snap_seq: row.snap_seq ?? 0,
      state: row.state ?? null,
    }
  }

  async saveRoom(
    roomCode: string,
    record: { last_seq: number; snap_seq: number; state: RoomState },
  ): Promise<void> {
    const db = await this.open()
    const tx = db.transaction([SNAPSHOT, LAST_SEQ], 'readwrite')
    tx.objectStore(SNAPSHOT).put({
      room_code: roomCode,
      snap_seq: record.snap_seq,
      last_seq: record.last_seq,
      state: record.state,
    } satisfies SnapshotRow)
    tx.objectStore(LAST_SEQ).put({
      room_code: roomCode,
      last_seq: record.last_seq,
      snap_seq: record.snap_seq,
    } satisfies LastSeqRow)
    await completed(tx)
  }

  async loadOutbox(roomCode: string): Promise<ScoreEvent[]> {
    const db = await this.open()
    const rows = await getAll<OutboxRow>(db, OUTBOX, roomCode)
    return rows.map((row) => row.event)
  }

  async appendOutbox(roomCode: string, events: ScoreEvent[]): Promise<void> {
    if (events.length === 0) return
    const db = await this.open()
    const tx = db.transaction(OUTBOX, 'readwrite')
    const store = tx.objectStore(OUTBOX)
    for (const event of events) store.add({ room_code: roomCode, event_id: event.event_id, event })
    await completed(tx)
  }

  async removeOutbox(roomCode: string, eventIds: string[]): Promise<void> {
    if (eventIds.length === 0) return
    const db = await this.open()
    const tx = db.transaction(OUTBOX, 'readwrite')
    const store = tx.objectStore(OUTBOX)
    const gone = new Set(eventIds)
    const rows = await indexAll<OutboxRow>(tx.objectStore(OUTBOX), roomCode)
    for (const row of rows) if (gone.has(row.event_id)) store.delete(row.n!)
    await completed(tx)
  }

  async replaceOutbox(roomCode: string, events: ScoreEvent[]): Promise<void> {
    const db = await this.open()
    const tx = db.transaction(OUTBOX, 'readwrite')
    const store = tx.objectStore(OUTBOX)
    const rows = await indexAll<OutboxRow>(tx.objectStore(OUTBOX), roomCode)
    for (const row of rows) store.delete(row.n!)
    for (const event of events) store.add({ room_code: roomCode, event_id: event.event_id, event })
    await completed(tx)
  }

  async clearRoom(roomCode: string): Promise<void> {
    const db = await this.open()
    const tx = db.transaction([SNAPSHOT, LAST_SEQ, OUTBOX], 'readwrite')
    tx.objectStore(SNAPSHOT).delete(roomCode)
    tx.objectStore(LAST_SEQ).delete(roomCode)
    const rows = await indexAll<OutboxRow>(tx.objectStore(OUTBOX), roomCode)
    for (const row of rows) tx.objectStore(OUTBOX).delete(row.n!)
    await completed(tx)
  }
}

/** IndexedDB when the platform offers it, memory when it does not. */
export function persistenceFor(factory?: IDBFactory | null): Persistence {
  const idb = factory !== undefined ? factory : globalThis.indexedDB
  return idb ? new IDBPersistence(idb) : new MemoryPersistence()
}

function get<T>(db: IDBDatabase, store: string, key: IDBValidKey): Promise<T | undefined> {
  return wrap(db.transaction(store, 'readonly').objectStore(store).get(key))
}

async function getAll<T>(db: IDBDatabase, store: string, roomCode: string): Promise<T[]> {
  return indexAll<T>(db.transaction(store, 'readonly').objectStore(store), roomCode)
}

function indexAll<T>(store: IDBObjectStore, roomCode: string): Promise<T[]> {
  return wrap<T[]>(store.index('room').getAll(roomCode))
}

function wrap<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function completed(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}
