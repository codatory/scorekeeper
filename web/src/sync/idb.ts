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
      const opening = new Promise<IDBDatabase>((resolve, reject) => {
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
        // Another tab holding an older version blocks the upgrade forever. Left
        // unhandled the promise never settles, and every persistence call -- and
        // with it every tap -- waits on it indefinitely.
        request.onblocked = () =>
          reject(new Error('IndexedDB is blocked by another tab holding an older version of this database.'))
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('IndexedDB failed to open'))
      })
      // A failed open must not be cached: a transient error (private mode, a
      // quota blip, a blocked upgrade) would otherwise reject every later call
      // with the stale failure even once the problem is gone.
      this.opening = opening
      opening.catch(() => {
        if (this.opening === opening) this.opening = null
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
    // LAST_SEQ is a second copy of the watermark the SNAPSHOT row already
    // carries, and nothing reads it today (loadRoom reads SNAPSHOT only). It
    // stays because dropping a store means a schema migration, and both rows
    // are written in one transaction here and deleted together in clearRoom,
    // so the copy cannot drift from the snapshot row.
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
    // A retried append (or a crash between append and ACK) must not persist the
    // same event twice: a duplicate outbox row folds twice on the next hydrate.
    // The existence check runs inside the getAll callback rather than a promise
    // continuation -- a write issued after the read settles can land on a
    // transaction that has already auto-committed (the rule replaceOutbox
    // follows too).
    const request = store.index('room').getAll(roomCode)
    request.onsuccess = () => {
      const known = new Set((request.result as OutboxRow[]).map((row) => row.event_id))
      for (const event of events) {
        if (known.has(event.event_id)) continue
        known.add(event.event_id)
        store.add({ room_code: roomCode, event_id: event.event_id, event })
      }
    }
    await completed(tx)
  }

  async removeOutbox(roomCode: string, eventIds: string[]): Promise<void> {
    if (eventIds.length === 0) return
    const db = await this.open()
    const tx = db.transaction(OUTBOX, 'readwrite')
    const gone = new Set(eventIds)
    deleteOutboxWhere(tx.objectStore(OUTBOX), roomCode, (row) => gone.has(row.event_id))
    await completed(tx)
  }

  async replaceOutbox(roomCode: string, events: ScoreEvent[]): Promise<void> {
    const db = await this.open()
    const tx = db.transaction(OUTBOX, 'readwrite')
    const store = tx.objectStore(OUTBOX)
    // The replacements are queued from inside the cursor callback rather than
    // after an await: once the read settles the transaction has no pending
    // request left, and a write issued from a promise continuation can land on an
    // inactive transaction and throw.
    deleteOutboxWhere(store, roomCode, () => true, () => {
      for (const event of events) store.add({ room_code: roomCode, event_id: event.event_id, event })
    })
    await completed(tx)
  }

  async clearRoom(roomCode: string): Promise<void> {
    const db = await this.open()
    const tx = db.transaction([SNAPSHOT, LAST_SEQ, OUTBOX], 'readwrite')
    tx.objectStore(SNAPSHOT).delete(roomCode)
    tx.objectStore(LAST_SEQ).delete(roomCode)
    deleteOutboxWhere(tx.objectStore(OUTBOX), roomCode, () => true)
    await completed(tx)
  }
}

/** IndexedDB when the platform offers it, memory when it does not. */
export function persistenceFor(factory?: IDBFactory | null): Persistence {
  let idb: IDBFactory | null
  try {
    // Reading the global can throw rather than return null: a sandboxed iframe
    // or a restrictive privacy mode raises SecurityError, which would otherwise
    // crash app startup instead of degrading to memory.
    idb = factory !== undefined ? factory : globalThis.indexedDB
  } catch {
    idb = null
  }
  if (!idb) {
    // Silent degradation would quietly lose the offline outbox on reload; make
    // it at least visible.
    console.warn('IndexedDB unavailable; the offline outbox will not survive a reload')
  }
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

/**
 * Delete the room's outbox rows from inside a cursor walk, so every delete is
 * issued while the transaction still has a pending request of its own. Awaiting a
 * read and deleting from the continuation only works while the microtask happens
 * to land before the automatic commit, which the specification does not promise.
 *
 * `then` runs from the same callback, once the walk is done, for callers that
 * need to queue more writes before the transaction may go idle. Errors abort the
 * transaction, and completed(tx) is what surfaces them.
 */
function deleteOutboxWhere(
  store: IDBObjectStore,
  roomCode: string,
  shouldDelete: (row: OutboxRow) => boolean,
  then?: () => void,
): void {
  const request = store.index('room').openCursor(IDBKeyRange.only(roomCode))
  request.onsuccess = () => {
    const cursor = request.result
    if (!cursor) {
      try {
        then?.()
      } catch {
        // A throw here would otherwise escape the event handler as an uncaught
        // error while the deletes already issued commit: the caller would see
        // success with the replacements silently lost. Abort instead, so
        // completed(tx) surfaces the failure.
        abortQuietly(store)
      }
      return
    }
    try {
      if (shouldDelete(cursor.value as OutboxRow)) cursor.delete()
      cursor.continue()
    } catch {
      abortQuietly(store)
    }
  }
}

// abortQuietly aborts the store's transaction when it is still active; a
// transaction that already finished has nothing left to abort, and the error
// from trying is not the one worth reporting.
function abortQuietly(store: IDBObjectStore): void {
  try {
    store.transaction.abort()
  } catch {
    // Already committed or aborted.
  }
}

function wrap<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    // A failed read can carry a null error; rejecting with it leaves the caller
    // with no diagnostic at all (the same rule completed() follows).
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

function completed(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    // tx.error is routinely null when a transaction is aborted rather than
    // refused by the store, and rejecting with null leaves the caller with no
    // diagnostic at all.
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}
