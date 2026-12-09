// The room as the UI sees it: a SyncClient plus the local undo stack.
//
// Two modes matter here. A normal room connects; a local room never does, which
// is what makes "play offline" work with no special-casing in the views -- the
// sync client already applies optimistically and persists to IndexedDB whether or
// not a socket exists. Going live is then just a replay of that outbox into a
// freshly created room, which is the same code path as a reload.

import { useCallback, useEffect, useRef, useState } from 'react'
import { RoomState, ScoreEvent, newRoomState } from '../domain/types'
import { SyncClient, SyncStatus } from '../sync/sync'
import { persistenceFor } from '../sync/idb'
import { Action, toEvent } from './actions'
import { deviceId, rememberRoom, setLocalRoom } from '../lib/device'

export interface RoomError {
  code: string
  message: string
}

export interface RoomHandle {
  code: string
  /** False until IndexedDB has been read, so views can avoid a flash of empty. */
  ready: boolean
  state: RoomState
  status: SyncStatus
  /** Local events the server has not confirmed yet. */
  pending: number
  local: boolean
  error: RoomError | null
  undoLabel: string | null
  dispatch(action: Action): void
  undo(): void
  retry(): void
  dismissError(): void
  /** Turns an offline table into a live one; resolves to the new room code. */
  goLive(name: string): Promise<string>
}

/** Deep enough for a mis-tap or two, shallow enough to never be a time machine. */
const UNDO_DEPTH = 25

export function useRoom(code: string, options: { mode?: 'player' | 'tv'; local?: boolean } = {}): RoomHandle {
  const mode = options.mode ?? 'player'
  const local = options.local ?? false

  const [state, setState] = useState<RoomState>(() => newRoomState(code))
  const [status, setStatus] = useState<SyncStatus>('idle')
  const [pending, setPending] = useState(0)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<RoomError | null>(null)
  const [undoStack, setUndoStack] = useState<Action[]>([])
  const clientRef = useRef<SyncClient | null>(null)

  useEffect(() => {
    let cancelled = false
    const persistence = persistenceFor()
    setState(newRoomState(code))
    setUndoStack([])
    setReady(false)
    setError(null)
    rememberRoom(code)

    void SyncClient.hydrate({
      roomCode: code,
      clientId: deviceId(),
      mode,
      persistence,
      onState: (next) => {
        if (cancelled) return
        setState(next)
        const client = clientRef.current
        if (client) setPending(client.pendingCount)
      },
      onStatus: (next) => {
        if (!cancelled) setStatus(local ? 'idle' : next)
      },
      onError: (code2, message) => {
        if (!cancelled) setError({ code: code2, message })
      },
    }).then((client) => {
      if (cancelled) {
        client.stop()
        return
      }
      clientRef.current = client
      setPending(client.pendingCount)
      setReady(true)
      // A local table has no socket to open; the outbox simply keeps growing
      // until someone goes live.
      if (local) setStatus('idle')
      else client.start()
    })

    const retry = () => clientRef.current?.retryNow()
    const onVisible = () => {
      if (document.visibilityState === 'visible') retry()
    }
    if (!local) {
      window.addEventListener('online', retry)
      document.addEventListener('visibilitychange', onVisible)
    }
    return () => {
      cancelled = true
      clientRef.current?.stop()
      clientRef.current = null
      window.removeEventListener('online', retry)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [code, mode, local])

  const dispatch = useCallback(
    (act: Action) => {
      const client = clientRef.current
      if (!client) return
      client.append(toEvent(code, client.clientId, act))
      setPending(client.pendingCount)
      // A structural action invalidates everything queued behind it, so the
      // stack is cleared rather than left describing a game that no longer runs.
      setUndoStack((stack) => (act.undo ? [...stack, act.undo].slice(-UNDO_DEPTH) : []))
    },
    [code],
  )

  const undo = useCallback(() => {
    const client = clientRef.current
    const last = undoStack[undoStack.length - 1]
    if (!client || !last) return
    // Appended directly rather than dispatched: an inverse is not itself
    // undoable, and dispatch would have wiped the rest of the stack.
    client.append(toEvent(code, client.clientId, last))
    setPending(client.pendingCount)
    setUndoStack((stack) => stack.slice(0, -1))
  }, [code, undoStack])

  const retry = useCallback(() => clientRef.current?.retryNow(), [])

  const goLive = useCallback(
    async (name: string): Promise<string> => {
      const response = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      if (!response.ok) throw new Error(`could not open a room (HTTP ${response.status})`)
      const body = (await response.json()) as { room_code?: string }
      const live = body.room_code
      if (!live) throw new Error('the server did not name the room')

      const client = clientRef.current
      if (client) {
        await client.settled()
        client.stop()
      }
      // The offline outbox is the whole game so far -- nothing was ever
      // confirmed -- so replaying it into the new room reproduces the table
      // exactly. Events are re-stamped because the server refuses another
      // room's events.
      const persistence = persistenceFor()
      const queued: ScoreEvent[] = await persistence.loadOutbox(code)
      await persistence.replaceOutbox(
        live,
        queued.map((event) => ({ ...event, room_code: live })),
      )
      await persistence.clearRoom(code)
      setLocalRoom(null)
      return live
    },
    [code],
  )

  return {
    code,
    ready,
    state,
    status: local ? 'idle' : status,
    pending,
    local,
    error,
    undoLabel: undoStack.length > 0 ? undoStack[undoStack.length - 1].label : null,
    dispatch,
    undo,
    retry,
    dismissError: () => setError(null),
    goLive,
  }
}
