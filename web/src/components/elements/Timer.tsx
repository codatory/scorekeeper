// The timer element's widgets: a chess clock, a shared round timer, and the
// first-player picker. The countdown is derived from the canonical snapshot and
// the local wall-clock, so every peer renders the same number without a ticking
// event on the wire.
//
// At zero the seat flashes (the .flash animation the reduced-motion preference
// already switches off) and buzzes once, unless this phone is muted.

import { useEffect, useRef, useState } from 'react'
import type { ActiveGame, RoomState } from '../../domain/types'
import { formatClockMS, parseTimer, timerView } from '../../elements/timer'
import { armClocks, pauseClock, pickFirstPlayer, pressClock, resetTableTimer, startClock, startTableTimer, type Action } from '../../state/actions'
import { soundEnabled, setSoundEnabled } from '../../lib/device'
import { buzz } from '../../lib/sound'
import { cx } from '../../lib/cx'
import { entityColor, entityName } from '../roster'
import { Button, PlayerToken } from '../ui'

/** Re-render while a clock is running; a stopped clock's remainder is frozen. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const id = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(id)
  }, [active])
  return now
}

function useBuzzer(expired: boolean): void {
  const was = useRef(false)
  useEffect(() => {
    if (expired && !was.current) buzz()
    was.current = expired
  }, [expired])
}

export function TimerPanel({
  state,
  game,
  dispatch,
  readOnly,
}: {
  state: RoomState
  game: ActiveGame
  dispatch: (action: Action) => void
  readOnly?: boolean
}) {
  const config = parseTimer(game.config)
  const running = Object.values(game.clocks).some((clock) => clock.started_at > 0)
  const now = useNow(running)
  const view = timerView(game, now)
  const expired = view.seats.some((seat) => seat.expired) || (view.table?.expired ?? false)
  useBuzzer(expired)
  const [muted, setMuted] = useState(() => !soundEnabled())

  const send = (actions: Action[]) => {
    for (const action of actions) dispatch(action)
  }

  if (!config.chess_clock && !view.table) return null

  return (
    <div className="card flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="display text-lg">Clocks</h3>
        {!readOnly ? (
          <>
            <Button size="sm" onClick={() => send(armClocks(game))}>
              Arm
            </Button>
            <Button size="sm" variant="quiet" onClick={() => dispatch(pickFirstPlayer(game))}>
              Pick first player
            </Button>
            <Button
              size="sm"
              variant="quiet"
              aria-pressed={!muted}
              onClick={() => {
                setSoundEnabled(muted)
                setMuted(!muted)
              }}
            >
              {muted ? 'Unmute' : 'Mute'}
            </Button>
          </>
        ) : null}
      </div>

      {view.chess ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {view.seats.map((seat) => (
            <button
              key={seat.player_id}
              type="button"
              disabled={!!readOnly}
              onClick={() => send(pressClock(game, seat.player_id, Date.now()))}
              className={cx(
                'card tap flex flex-col items-center gap-1 p-4',
                seat.running && 'leader-ring',
                seat.expired && 'flash text-crimson',
              )}
            >
              <span className="flex items-center gap-2 text-sm">
                <PlayerToken
                  name={entityName(state, game.config, seat.player_id)}
                  color={entityColor(state, game.config, seat.player_id)}
                />
                {entityName(state, game.config, seat.player_id)}
              </span>
              <span className="num text-5xl font-semibold">{formatClockMS(seat.remaining_ms)}</span>
              <span className="text-xs text-muted">{seat.running ? 'running — tap to pass' : 'tap to start'}</span>
            </button>
          ))}
        </div>
      ) : null}

      {view.table ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className={cx('num text-4xl font-semibold', view.table.expired && 'flash text-crimson')}>
            {formatClockMS(view.table.remaining_ms)}
          </span>
          <span className="text-sm text-muted">round timer</span>
          {!readOnly ? (
            <span className="ml-auto flex gap-2">
              {view.table.running ? (
                <Button size="sm" onClick={() => dispatch(pauseClock(game, 'table', Date.now()))}>
                  Pause
                </Button>
              ) : (
                <Button size="sm" onClick={() => dispatch(startTableTimer(game, Date.now()))}>
                  Start
                </Button>
              )}
              <Button size="sm" variant="quiet" onClick={() => dispatch(resetTableTimer(game))}>
                Reset
              </Button>
            </span>
          ) : null}
        </div>
      ) : null}

      {view.chess && !readOnly ? (
        <div className="flex flex-wrap gap-2">
          {view.seats.map((seat) => (
            <span key={seat.player_id} className="flex gap-1">
              <Button size="sm" variant="quiet" onClick={() => dispatch(startClock(game, seat.player_id, Date.now()))}>
                Start {entityName(state, game.config, seat.player_id)}
              </Button>
              <Button size="sm" variant="quiet" onClick={() => dispatch(pauseClock(game, seat.player_id, Date.now()))}>
                Pause
              </Button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function TimerTv({ state, game }: { state: RoomState; game: ActiveGame }) {
  const running = Object.values(game.clocks).some((clock) => clock.started_at > 0)
  const now = useNow(running)
  const view = timerView(game, now)
  if (!view.chess && !view.table) return null

  return (
    <div className="card flex flex-col gap-4 p-5">
      {view.chess ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {view.seats.map((seat) => (
            <div key={seat.player_id} className="flex flex-col items-center gap-2">
              <span className="flex items-center gap-3 text-2xl">
                <PlayerToken
                  name={entityName(state, game.config, seat.player_id)}
                  color={entityColor(state, game.config, seat.player_id)}
                  large
                />
                {entityName(state, game.config, seat.player_id)}
              </span>
              <span
                className={cx(
                  'num text-8xl font-semibold',
                  seat.running && 'text-brass',
                  seat.expired && 'flash text-crimson',
                )}
              >
                {formatClockMS(seat.remaining_ms)}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {view.table ? (
        <div className="flex items-baseline justify-center gap-4">
          <span className="text-xl text-muted">Round</span>
          <span className={cx('num text-7xl font-semibold', view.table.expired && 'flash text-crimson')}>
            {formatClockMS(view.table.remaining_ms)}
          </span>
        </div>
      ) : null}
    </div>
  )
}
