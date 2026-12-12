// The room as the UI sees it: a SyncClient plus the local undo stack.
//
// Two modes matter here. A normal room connects; a local room never does, which
// is what makes "play offline" work with no special-casing in the views -- the
// sync client already applies optimistically and persists to IndexedDB whether or
// not a socket exists. Going live is then just a replay of that outbox into a
// freshly created room, which is the same code path as a reload.

import { useCallback, useEffect, useRef, useState } from 'react'
import { RoomState, ScoreEvent, EventTypes, newRoomState } from '../domain/types'
import { SyncClient, SyncStatus } from '../sync/sync'
import { persistenceFor } from '../sync/idb'
import { Action, toEvent } from './actions'
import { deviceId, rememberRoom, setLocalRoom } from '../lib/device'
import { hapticConfirm, hapticTick } from '../lib/haptics'
import { CREATE_ROOM_ENDPOINT } from '../lib/api'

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
  /** False when the tap did not land (client not hydrated); the error says why. */
  dispatch(action: Action): boolean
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
  // The same stack read synchronously. React has not re-rendered between two
  // taps in one tick, so undo() works off this rather than off render state.
  const undoRef = useRef<Action[]>([])
  const clientRef = useRef<SyncClient | null>(null)
  const goLiveInFlight = useRef(false)

  const setStack = useCallback((next: Action[]) => {
    undoRef.current = next
    setUndoStack(next)
  }, [])

  useEffect(() => {
    let cancelled = false
    const persistence = persistenceFor()
    setState(newRoomState(code))
    setStack([])
    setReady(false)
    setError(null)
    // The previous room's pending count must not render in the new room while
    // its client hydrates: the old client is torn down and the new one has not
    // reported yet, so zero is the honest number until it speaks.
    setPending(0)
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
        if (!cancelled) setStatus(next)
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
      if (!local) client.start()
    }).catch((err: unknown) => {
      // Hydrate can reject (IndexedDB blocked or corrupted, quota): without a
      // handler the chain ends in an unhandled rejection, `ready` stays false
      // forever and the page sits on the loading state with no explanation.
      if (cancelled) return
      setError({
        code: 'hydrate_failed',
        message: err instanceof Error ? err.message : 'Could not open this room.',
      })
      setReady(true)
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
  }, [code, mode, local, setStack])

  const dispatch = useCallback(
    (act: Action): boolean => {
      const client = clientRef.current
      if (!client) {
        // Taps must not vanish silently while hydration is pending or after it
        // failed: say so, once per error state rather than once per tap. Room
        // auto-dismisses the banner, and the ?? only fills an empty slot, so a
        // hydrate failure keeps its own message.
        setError((prev) => prev ?? { code: 'not_ready', message: 'Still getting ready — try again in a moment.' })
        return false
      }
      client.append(toEvent(code, client.clientId, act))
      setPending(client.pendingCount)
      // One place for the whole table's feedback: every board dispatches through
      // here, so no widget has to remember to buzz. Gated per device inside.
      if (act.type === EventTypes.GameFinished) hapticConfirm()
      else hapticTick()
      // A structural action invalidates everything queued behind it, so the
      // stack is cleared rather than left describing a game that no longer runs.
      setStack(act.undo ? [...undoRef.current, act.undo].slice(-UNDO_DEPTH) : [])
      return true
    },
    [code, setStack],
  )

  const undo = useCallback(() => {
    const client = clientRef.current
    const last = undoRef.current[undoRef.current.length - 1]
    if (!client || !last) return
    setStack(undoRef.current.slice(0, -1))
    // Appended directly rather than dispatched: an inverse is not itself
    // undoable, and dispatch would have wiped the rest of the stack.
    client.append(toEvent(code, client.clientId, last))
    setPending(client.pendingCount)
    hapticTick()
  }, [code, setStack])

  const retry = useCallback(() => clientRef.current?.retryNow(), [])

  // Stable identity: Room.tsx lists it in an effect's deps to arm the
  // auto-dismiss timer, and a fresh closure every render would restart it.
  const dismissError = useCallback(() => setError(null), [])

  const goLive = useCallback(
    async (name: string): Promise<string> => {
      const client = clientRef.current
      // SyncClient uppercases the code it keys IndexedDB by, so reading the
      // outbox under the raw prop would find nothing and then clear nothing.
      const offline = (client?.roomCode ?? code).toUpperCase()
      // Two quick taps -- or the share sheet handing out the same callback --
      // must not fire two POST /api/rooms: the second opens a second room and
      // migrates the outbox twice, and the server's create-rate-limit can fail
      // the loser. Room.tsx latches its own button; this covers every caller.
      if (goLiveInFlight.current) throw new Error('already going live')
      goLiveInFlight.current = true
      try {
        const response = await fetch(CREATE_ROOM_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name }),
        })
        if (!response.ok) throw new Error(`could not open a room (HTTP ${response.status})`)
        const body = (await response.json()) as { room_code?: string }
        const live = body.room_code
        if (!live) throw new Error('the server did not name the room')

        if (client) {
          await client.settled()
          client.stop()
          // The ref must not keep pointing at a torn-down client: dispatch,
          // undo and retry would all append into a dead object with no
          // feedback. The caller navigates to the new room, whose effect
          // hydrates a fresh client.
          if (clientRef.current === client) clientRef.current = null
        }
        // The offline outbox is the whole game so far -- nothing was ever
        // confirmed -- so replaying it into the new room reproduces the table
        // exactly. Events are re-stamped because the server refuses another
        // room's events.
        const persistence = persistenceFor()
        const queued: ScoreEvent[] = await persistence.loadOutbox(offline)
        await persistence.replaceOutbox(
          live,
          queued.map((event) => ({ ...event, room_code: live })),
        )
        // The handover is two steps because IndexedDB cannot span the two room
        // keys in one transaction. The replacement is the load-bearing one; a
        // clearRoom failure leaves an orphaned offline copy, which the server
        // dedups by event_id on any replay -- so it must not fail a migration
        // that already succeeded.
        try {
          await persistence.clearRoom(offline)
        } catch {
          // Orphaned offline copy: harmless, and cleaned up whenever the store
          // is next touched for that code.
        }
        setLocalRoom(null)
        return live
      } catch (err) {
        // The caller gets the rejection; the handle keeps a copy so a view that
        // only reads `error` still says something. No restart is needed after a
        // late failure: a local table never had a socket to lose, and append()
        // persists whether or not the client is started.
        setError({
          code: 'go_live_failed',
          message: err instanceof Error ? err.message : 'Could not go live.',
        })
        throw err
      } finally {
        goLiveInFlight.current = false
      }
    },
    [code],
  )

  return {
    code,
    ready,
    state,
    // The single place a local table is reported as idle; the client underneath
    // keeps whatever status it happened to emit.
    status: local ? 'idle' : status,
    pending,
    local,
    error,
    undoLabel: undoStack.length > 0 ? undoStack[undoStack.length - 1].label : null,
    dispatch,
    undo,
    retry,
    dismissError,
    goLive,
  }
}
