import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ActiveGame, RoomState } from '../domain/types'
import { useRoom } from '../state/useRoom'
import { useWakeLock } from '../lib/wakeLock'
import { finishGame, gameResult } from '../state/actions'
import { EngineView } from '../components/engines/EngineView'
import { TimerPanel } from '../components/elements/Timer'
import { BracketPanel } from '../components/Bracket'
import { TableSettings } from '../components/TableSettings'
import { hasElement } from '../elements'
import { elementsFor } from '../templates'
import { GameSetup } from '../components/GameSetup'
import { RosterPanel } from '../components/RosterPanel'
import { ShareModal } from '../components/ShareModal'
import { StatusPill } from '../components/StatusPill'
import { ThemeToggle } from '../components/ThemeToggle'
import { UndoBar } from '../components/UndoBar'
import { Button, Card, EmptyState, Modal, PlayerToken } from '../components/ui'
import { navigate, recapPath, roomPath, tvPath } from '../lib/router'
import { formatScore } from '../lib/format'
import { HEALTH_ENDPOINT } from '../lib/api'

type Sheet = 'none' | 'roster' | 'setup' | 'share' | 'finish' | 'table'

/** An unnamed table still needs a name for the go-live POST and the header. */
const DEFAULT_ROOM_NAME = 'Game night'
/**
 * Fallback for the retention copy until /api/health answers with the server's
 * actual window (room_retention_hours, mirroring internal/room/room.go).
 */
const ROOM_RETENTION_HOURS = 18

/**
 * The table itself. Everything below the header is driven by canonical state:
 * before a game the roster and the game picker share the screen, and once one is
 * running the engine's board takes it.
 */
export function RoomPage({ code, local }: { code: string; local: boolean }) {
  const room = useRoom(code, { local })
  const [sheet, setSheet] = useState<Sheet>('none')
  const [busy, setBusy] = useState(false)
  // React state is not a synchronous latch: two clicks in the same tick both
  // see busy === false. The ref is the guard; the state only drives the render.
  const busyRef = useRef(false)
  // The server owns the retention window; the constant is only the fallback
  // for a health probe that has not answered yet.
  const [retentionHours, setRetentionHours] = useState<number | null>(null)
  useEffect(() => {
    let cancelled = false
    fetch(HEALTH_ENDPOINT)
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { room_retention_hours?: number } | null) => {
        const hours = body?.room_retention_hours
        if (!cancelled && typeof hours === 'number' && hours > 0) setRetentionHours(hours)
      })
      .catch(() => {
        // Offline or unreachable: the fallback constant stays.
      })
    return () => {
      cancelled = true
    }
  }, [])
  useWakeLock(true)

  const state = room.state
  const game = state.active_game
  const seated = state.player_order.filter((id) => state.roster[id]?.active !== false)
  const error = room.error
  const gone = error?.code === 'ROOM_NOT_FOUND'

  useEffect(() => {
    // A fatal error drives the whole page layout (see `gone`), so it must not
    // quietly dismiss itself and flash the empty state away. dismissError is
    // stable (useCallback in useRoom), so listing it does not restart the timer.
    if (!error || gone) return
    const timer = setTimeout(() => room.dismissError(), 8000)
    return () => clearTimeout(timer)
  }, [error, gone, room.dismissError])

  const goLive = async () => {
    // The button is disabled while busy, but the share sheet hands out the same
    // callback and a second call would open a second room.
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      navigate(roomPath(await room.goLive(state.name || DEFAULT_ROOM_NAME)))
    } catch {
      // useRoom.goLive already records the failure as the page error, which is
      // the banner below; a second copy here would show the same message twice.
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  if (gone) {
    return (
      <main className="mx-auto flex w-full max-w-lg flex-col gap-3 p-4">
        <EmptyState title={`Room ${code} is not open`}>
          <p>
            Rooms live for {retentionHours ?? ROOM_RETENTION_HOURS} hours after their last tap, then the server
            forgets them. Start a new table, or ask for the code again.
          </p>
          <Button className="mt-3" onClick={() => navigate('/')}>
            Back to the start
          </Button>
        </EmptyState>
      </main>
    )
  }

  let body: ReactNode
  if (!room.ready) {
    body = <Card className="p-6 text-center text-muted">Setting the table&hellip;</Card>
  } else if (!game) {
    body = (
      <>
        <Card className="flex flex-col gap-2 p-4">
          <h2 className="display text-xl">{seated.length === 0 ? 'Who is playing?' : 'The roster'}</h2>
          <p className="text-sm text-muted">
            {seated.length === 0
              ? 'Add everyone at the table. Names and colours carry across every game you play tonight.'
              : 'Add anyone who arrives late. Names and colours carry across every game you play tonight.'}
          </p>
          <RosterPanel state={state} dispatch={room.dispatch} autoFocus={seated.length === 0} />
        </Card>
        {seated.length > 0 ? (
          <GameSetup
            state={state}
            dispatch={room.dispatch}
            onStarted={() => {
              setSheet('none')
              window.scrollTo(0, 0)
            }}
          />
        ) : null}
        <BracketPanel state={state} dispatch={room.dispatch} />
      </>
    )
  } else {
    body = (
      <>
        {hasElement(elementsFor(game), 'timer') ? (
          <TimerPanel state={state} game={game} dispatch={room.dispatch} />
        ) : null}
        <EngineView state={state} game={game} dispatch={room.dispatch} />
        <div className="flex flex-wrap gap-2">
          <Button variant="danger" onClick={() => setSheet('finish')}>
            Finish game
          </Button>
          <Button onClick={() => setSheet('setup')}>New game</Button>
        </div>
      </>
    )
  }

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 border-b border-rule bg-paper">
        <div className="mx-auto flex max-w-3xl items-center gap-2 px-3 pt-2">
          <div className="min-w-0 flex-1">
            <h1 className="display truncate text-xl">{state.name || DEFAULT_ROOM_NAME}</h1>
            <div className="flex items-center gap-2 text-xs text-muted">
              <span className="num tracking-[0.2em]">{code}</span>
              {game ? <span className="truncate">&middot; {game.title}</span> : null}
            </div>
          </div>
          <StatusPill status={room.status} pending={room.pending} local={local} />
        </div>
        <nav className="mx-auto flex max-w-3xl gap-2 overflow-x-auto px-3 py-2" aria-label="Table actions">
          <Button size="sm" onClick={() => setSheet('roster')}>
            Roster
          </Button>
          <Button size="sm" onClick={() => setSheet('setup')}>
            New game
          </Button>
          <Button size="sm" onClick={() => setSheet('share')}>
            Share
          </Button>
          <Button size="sm" onClick={() => navigate(recapPath(code))}>
            Recap
          </Button>
          <Button size="sm" onClick={() => window.open(tvPath(code), '_blank', 'noopener')}>
            TV
          </Button>
          <Button size="sm" onClick={() => setSheet('table')}>
            Table
          </Button>
          <ThemeToggle />
        </nav>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-3 pb-28">
        {local ? (
          <Card className="flex flex-wrap items-center gap-3 p-3">
            <span className="text-sm text-muted">
              This table lives on this phone. Going live opens a room and uploads the game so far.
            </span>
            <Button variant="primary" className="ml-auto" disabled={busy} onClick={goLive}>
              {busy ? 'Going live\u2026' : 'Share / Go live'}
            </Button>
          </Card>
        ) : null}

        {body}
      </main>

      <UndoBar label={room.undoLabel} onUndo={room.undo} />

      {sheet === 'roster' ? (
        <Modal title="The roster" onClose={() => setSheet('none')}>
          <RosterPanel state={state} dispatch={room.dispatch} />
        </Modal>
      ) : null}

      {sheet === 'table' ? (
        <Modal title="This phone" onClose={() => setSheet('none')}>
          <TableSettings />
        </Modal>
      ) : null}

      {sheet === 'setup' ? (
        <Modal title="Start a game" onClose={() => setSheet('none')}>
          {seated.length === 0 ? (
            <p className="text-sm text-muted">Add players first.</p>
          ) : (
            <>
              {game ? (
                <p className="mb-3 text-sm text-crimson">
                  Starting a new game abandons {game.title} in progress. It will not count toward the evening.
                </p>
              ) : null}
              <GameSetup state={state} dispatch={room.dispatch} onStarted={() => setSheet('none')} />
            </>
          )}
        </Modal>
      ) : null}

      {sheet === 'share' ? (
        <ShareModal
          code={code}
          local={local}
          onClose={() => setSheet('none')}
          onGoLive={local && !busy ? goLive : undefined}
        />
      ) : null}

      {sheet === 'finish' && game ? (
        <FinishSheet
          state={state}
          game={game}
          onClose={() => setSheet('none')}
          onConfirm={() => {
            // The dispatch reports whether it landed; when it did not (client
            // not hydrated), the hook surfaces an error and the sheet stays
            // open instead of pretending the game finished.
            if (room.dispatch(finishGame(game))) setSheet('none')
          }}
        />
      ) : null}

      {error ? (
        <div className="pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center p-3">
          <div role="alert" className="card pointer-events-auto flex max-w-md items-center gap-3 border-crimson px-3 py-2 text-sm">
            <span>{error.message}</span>
            <Button size="sm" variant="quiet" onClick={room.dismissError}>
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/**
 * Finishing a game is the one action that touches the evening ledger, so it shows
 * what will be credited before it is committed.
 */
function FinishSheet({
  state,
  game,
  onClose,
  onConfirm,
}: {
  state: RoomState
  game: ActiveGame
  onClose: () => void
  onConfirm: () => void
}) {
  const result = gameResult(game)
  const winners = new Set(result.winners)
  // A participant whose roster row went away is still credited, but the sheet
  // must not show a raw id where a name belongs -- this writes to the ledger.
  const playerName = (id: string) => state.roster[id]?.name || 'Player removed'
  // A missing score stays missing: coercing it to 0 would put a number on the
  // sheet the engine never stated, and the sheet decides what gets credited.
  const rows = game.participants
    .map((id) => ({ id, score: result.final_scores[id] ?? null }))
    .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity))

  return (
    <Modal
      title={`Finish ${game.title || 'the game'}`}
      onClose={onClose}
      footer={
        <>
          <Button className="flex-1" onClick={onClose}>
            Not yet
          </Button>
          <Button variant="primary" className="flex-1" onClick={onConfirm}>
            Finish &amp; credit
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted">
        {result.winners.length > 0
          ? `A win goes to ${[...winners].map(playerName).join(' and ')}, and everyone who played is credited with a game.`
          : 'Nobody won outright, so the evening ledger records a draw.'}
      </p>
      <ul>
        {rows.map((row) => (
          <li key={row.id} className="ruled flex items-center gap-3 py-2 last:border-b-0">
            <PlayerToken name={playerName(row.id)} color={state.roster[row.id]?.color} ring={winners.has(row.id)} />
            <span className="min-w-0 flex-1 truncate">{playerName(row.id)}</span>
            {winners.has(row.id) ? <span className="chip text-brass">winner</span> : null}
            <span className="num text-xl font-semibold">{row.score === null ? '\u2014' : formatScore(row.score)}</span>
          </li>
        ))}
      </ul>
    </Modal>
  )
}
