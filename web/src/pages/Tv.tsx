import { type ReactNode } from 'react'
import { ActiveGame, Engines, RoomState } from '../domain/types'
import { eveningStandings } from '../domain/derive'
import { useRoom } from '../state/useRoom'
import { useTheme } from '../state/useTheme'
import { useWakeLock } from '../lib/wakeLock'
import { CategoryTv } from '../components/elements/Categories'
import { LedgerTv } from '../components/elements/Rounds'
import { BankTv } from '../components/elements/Bank'
import { TimerTv } from '../components/elements/Timer'
import { CribbageTv } from '../components/elements/Cribbage'
import { hasElement } from '../elements'
import { elementsFor } from '../templates'
import { TracksTv } from '../components/elements/Tracks'
import { WageringTv } from '../components/elements/Wagering'
import { TvPlayer } from '../components/tv'
import { rosterColor } from '../components/roster'
import { navigate, roomPath } from '../lib/router'
import { Button, PlayerToken, Qr } from '../components/ui'
import { DOT, statusView } from '../components/StatusPill'
import { cx } from '../lib/cx'

/**
 * The 10-foot view: read-only, felt by default, and sized from the player count
 * rather than from a fixed stylesheet, because a two-player game and a
 * twelve-player game are different posters.
 *
 * The page is a shell -- header, the engine's television widget, the evening
 * ticker and the join QR. Every board below comes from the same element widgets
 * the phone uses, so the wall and the table cannot disagree.
 */
export function TvPage({ code }: { code: string }) {
  const room = useRoom(code, { mode: 'tv' })
  const { theme, toggle } = useTheme()
  useWakeLock(true)
  const state = room.state
  const game = state.active_game
  const view = statusView(room.status, room.pending, false)
  const count = game?.participants.length ?? state.player_order.length

  return (
    <div className="flex min-h-dvh flex-col gap-4 p-5 lg:p-8" data-tv={count}>
      <header className="flex flex-wrap items-center gap-4">
        <button type="button" className="text-left" onClick={() => navigate(roomPath(code))}>
          <h1 className="display text-4xl lg:text-5xl">{state.name || 'Game night'}</h1>
          <p className="num text-lg tracking-[0.3em] text-brass">{code}</p>
        </button>
        <div className="ml-auto flex items-center gap-3">
          <span className="pill">
            <span className={cx('h-2.5 w-2.5 rounded-full', DOT[view.tone])} aria-hidden="true" />
            {view.text}
          </span>
          <Button size="sm" variant="quiet" onClick={toggle}>
            {theme === 'felt' ? 'Scorepad' : 'Felt'}
          </Button>
        </div>
      </header>

      <main className="flex flex-1 flex-col gap-5">
        {!game ? (
          <Waiting state={state} />
        ) : (
          <>
            {hasElement(elementsFor(game), 'timer') ? <TimerTv state={state} game={game} /> : null}
            <TvBoard state={state} game={game} />
          </>
        )}
      </main>

      <footer className="flex flex-wrap items-end justify-between gap-4">
        <EveningTicker state={state} />
        <div className="card flex items-center gap-3 p-3">
          <Qr value={joinUrl(code)} className="h-24 w-24 lg:h-28 lg:w-28" />
          <div>
            <div className="text-xs uppercase tracking-wide text-muted">Join with a phone</div>
            <div className="num display text-4xl font-semibold tracking-[0.18em]">{code}</div>
          </div>
        </div>
      </footer>
    </div>
  )
}

function joinUrl(code: string): string {
  if (typeof location === 'undefined') return roomPath(code)
  return new URL(roomPath(code), location.href).href
}

/** One television widget per engine, the same split the phone board makes. */
function TvBoard({ state, game }: { state: RoomState; game: ActiveGame }): ReactNode {
  switch (game.engine) {
    case Engines.BidAndTrick:
      return <WageringTv state={state} game={game} />
    case Engines.LiveCounter:
      return hasElement(elementsFor(game), 'cribbage') ? (
        <CribbageTv state={state} game={game} />
      ) : (
        <TracksTv state={state} game={game} />
      )
    case Engines.CategoryTally:
      return <CategoryTv state={state} game={game} />
    case Engines.Bank:
      return <BankTv state={state} game={game} />
    case Engines.RoundLedger:
    case Engines.Freeform:
      return <LedgerTv state={state} game={game} />
    default: {
      // An engine outside the catalog must not render a plausible-looking
      // ledger: the numbers would be real and the meaning wrong, on the screen
      // the whole table is watching.
      return (
        <div className="card p-4 text-sm text-muted">
          This game uses an unknown scoring engine (<span className="num">{game.engine}</span>). The scores are
          safe on the phones; this television cannot interpret them.
        </div>
      )
    }
  }
}

function Waiting({ state }: { state: RoomState }) {
  const standings = eveningStandings(state)
  return (
    <div className="flex h-full flex-col justify-center gap-6">
      <p className="display text-5xl text-muted">Waiting for the next game&hellip;</p>
      {standings.length > 0 ? (
        <ul className="flex flex-wrap gap-3">
          {standings.map((row) => (
            <li key={row.player_id} className="card px-4 py-3">
              <TvPlayer state={state} id={row.player_id} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-2xl text-muted">Nobody has joined yet.</p>
      )}
    </div>
  )
}

function EveningTicker({ state }: { state: RoomState }) {
  const standings = eveningStandings(state).filter((row) => row.games_played > 0)
  if (standings.length === 0) return <div className="text-lg text-muted">No games finished yet tonight.</div>
  const best = Math.max(...standings.map((row) => row.wins))
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm uppercase tracking-wide text-muted">Tonight</span>
      <ul className="flex flex-wrap gap-2">
        {standings.map((row) => (
          <li key={row.player_id} className={cx('chip num px-3 py-1', row.wins === best && best > 0 && 'text-brass')}>
            <PlayerToken name={row.name} color={rosterColor(state, row.player_id)} />
            {row.name} {row.wins}&ndash;{row.losses}
            {row.draws > 0 ? `+${row.draws}` : ''}
          </li>
        ))}
      </ul>
    </div>
  )
}
