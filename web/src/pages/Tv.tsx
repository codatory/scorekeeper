import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ActiveGame, Engines, LIFE_TRACK, Phases, RoomState } from '../domain/types'
import { useRoom } from '../state/useRoom'
import { useTheme } from '../state/useTheme'
import { useWakeLock } from '../lib/wakeLock'
import { cardsForRound, ohHellRoundView, ohHellStandings, parseOhHellConfig, roundPoints } from '../domain/ohhell'
import { categoryTallyView, eveningStandings, liveCounterView, roundLedgerView } from '../domain/derive'
import { formatScore } from '../lib/format'
import { navigate, roomPath } from '../lib/router'
import { Button, DealerChip, PlayerToken, Qr } from '../components/ui'
import { DOT, statusView } from '../components/StatusPill'
import { cx } from '../lib/cx'

/**
 * The 10-foot view: read-only, felt by default, and sized from the player count
 * rather than from a fixed stylesheet, because a two-player game and a
 * twelve-player game are different posters.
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

      <main className="flex-1">
        {!game ? <Waiting state={state} /> : <TvBoard state={state} game={game} />}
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

/** One television view per engine, the same split the phone board makes. */
function TvBoard({ state, game }: { state: RoomState; game: ActiveGame }) {
  switch (game.engine) {
    case Engines.BidAndTrick:
      return <OhHellTv state={state} game={game} />
    case Engines.LiveCounter:
      return <CounterTv state={state} game={game} />
    case Engines.CategoryTally:
      return <CategoryTv state={state} game={game} />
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

/**
 * Token and name, the one way, so a roster row that went missing cannot show a
 * raw id on one view and a name on the next. Anything extra (the dealer chip)
 * rides along inside the same row.
 */
function TvPlayer({ state, id, size = 'text-2xl', children }: { state: RoomState; id: string; size?: string; children?: ReactNode }) {
  const player = state.roster[id]
  return (
    <span className="flex items-center gap-3">
      <PlayerToken name={player?.name || id} color={player?.color} large />
      <span className={cx('truncate', size)}>{player?.name || id}</span>
      {children}
    </span>
  )
}

/** Re-mounts its span when the value changes so the highlight animation replays. */
function Flash({ value, children, className }: { value: number | string | null; children: ReactNode; className?: string }) {
  const previous = useRef(value)
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    if (previous.current === value) return
    previous.current = value
    setNonce((n) => n + 1)
    const timer = setTimeout(() => setNonce(0), 900)
    return () => clearTimeout(timer)
  }, [value])
  return (
    <span key={nonce} className={cx(nonce > 0 && 'flash', className)}>
      {children}
    </span>
  )
}

/** Font size follows the crowd: 2 players get a poster, 12 get a table. */
function sizeFor(count: number): string {
  if (count <= 3) return 'text-6xl'
  if (count <= 5) return 'text-5xl'
  if (count <= 8) return 'text-4xl'
  return 'text-3xl'
}

/** ...and so do the counter tiles. */
function columnsFor(count: number): string {
  if (count <= 4) return 'grid-cols-2'
  if (count <= 9) return 'grid-cols-3'
  return 'grid-cols-4'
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

export function OhHellTv({ state, game }: { state: RoomState; game: ActiveGame }) {
  const config = parseOhHellConfig(game.config)
  const view = ohHellRoundView(game, game.current_round, config)
  const standings = ohHellStandings(game, config)
  const totals = new Map(standings.map((row) => [row.player_id, row]))
  const size = sizeFor(game.participants.length)
  const cards = cardsForRound(game, game.current_round, config)
  const history = game.rounds.slice(-6)

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline gap-4">
        <h2 className="display text-5xl">
          <span className="mr-2 text-crimson" aria-hidden="true">
            &#9824;
          </span>
          Round {game.current_round}
          {cards !== null ? <span className="ml-3 text-2xl text-muted">{cards} cards</span> : null}
        </h2>
        <span className="pill">
          <DealerChip />
          {view.dealer_id ? state.roster[view.dealer_id]?.name : '\u2014'}
        </span>
        <span className="pill">{game.round_phase === Phases.Bidding ? `Bidding \u00b7 ${view.bids.sum}/${view.cards ?? '?'}` : `Tricks \u00b7 ${view.tricks.sum}/${view.cards ?? '?'}`}</span>
        {view.hook.forbidden_bid !== null ? (
          <span className="pill text-crimson">The Hook: no bid of {view.hook.forbidden_bid}</span>
        ) : null}
      </div>

      <table className="w-full border-collapse">
        <thead>
          <tr className="text-left text-xl uppercase tracking-wide text-muted">
            <th className="py-2 pr-4 font-medium">Player</th>
            <th className="px-4 text-right font-medium">Bid</th>
            <th className="px-4 text-right font-medium">Tricks</th>
            <th className="px-4 text-right font-medium">Round</th>
            <th className="pl-4 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {view.entries.map((entry) => {
            const standing = totals.get(entry.player_id)
            return (
              <tr key={entry.player_id} className="border-t border-rule">
                <td className="py-3 pr-4">
                  <TvPlayer state={state} id={entry.player_id} size={size}>
                    {entry.player_id === view.dealer_id ? <DealerChip /> : null}
                  </TvPlayer>
                </td>
                <td className={cx('num px-4 text-right', size)}>
                  <Flash value={entry.bid}>{entry.bid ?? '\u00b7'}</Flash>
                </td>
                <td className={cx('num px-4 text-right', size)}>
                  <Flash value={entry.tricks}>{entry.tricks ?? '\u00b7'}</Flash>
                </td>
                <td className={cx('num px-4 text-right', entry.made ? 'text-green' : entry.points !== null && 'text-crimson', size)}>
                  <Flash value={entry.points}>{entry.points === null ? '\u00b7' : formatScore(entry.points)}</Flash>
                </td>
                <td className={cx('num pl-4 text-right font-semibold', size)}>
                  <Flash value={standing?.total ?? null}>{formatScore(standing?.total ?? 0)}</Flash>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>

      {history.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xl">
            <thead>
              <tr className="text-muted">
                <th className="py-1 pr-3 text-left font-medium">Rd</th>
                {game.participants.map((id) => (
                  <th key={id} className="px-3 text-right font-medium">
                    {state.roster[id]?.name || id}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {history.map((round) => (
                <tr key={round.round} className="border-t border-rule">
                  <td className="num py-1 pr-3">{round.round}</td>
                  {game.participants.map((id) => {
                    // Same derived formula as the phone board, so the television
                    // and the table can never disagree about a round.
                    const points = roundPoints(round.bids[id] ?? null, round.tricks[id] ?? null, config)
                    return (
                      <td key={id} className="num px-3 text-right">
                        {points === null ? '\u00b7' : formatScore(points)}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  )
}

export function LedgerTv({ state, game }: { state: RoomState; game: ActiveGame }) {
  const view = roundLedgerView(game)
  const rounds = view.rounds.slice(-9)
  const visible = new Set(rounds)
  return (
    <TvScoreTable
      state={state}
      size={sizeFor(game.participants.length)}
      headers={rounds.map((round) => ({ key: String(round), label: String(round) }))}
      rows={view.rows.map((row) => ({
        player_id: row.player_id,
        cells: row.cells.filter((cell) => visible.has(cell.round)).map((cell) => cell.value),
        total: row.total,
      }))}
      leaderIds={view.leader?.player_ids}
    />
  )
}

export function CounterTv({ state, game }: { state: RoomState; game: ActiveGame }) {
  const view = liveCounterView(game)
  return (
    <div className={cx('grid gap-4', columnsFor(view.rows.length))}>
      {view.rows.map((row) => {
        const life = row.tracks.find((cell) => cell.name === LIFE_TRACK)
        const others = row.tracks.filter((cell) => cell.name !== LIFE_TRACK)
        return (
          <div key={row.player_id} className="card flex flex-col items-center gap-2 p-5">
            <TvPlayer state={state} id={row.player_id} />
            {/* Crimson only when a life track exists and is at zero: a game
                without one shows a plain dash, never a dead-red "at zero". */}
            <Flash
              value={life?.value ?? null}
              className={cx('num text-8xl font-semibold', life != null && life.value <= 0 && 'text-crimson')}
            >
              {life ? formatScore(life.value) : '\u2014'}
            </Flash>
            {others.length > 0 ? (
              <div className="flex flex-wrap justify-center gap-3 text-lg">
                {others.map((cell) => (
                  <span key={cell.name} className="chip num">
                    {cell.name} <Flash value={cell.value}>{formatScore(cell.value)}</Flash>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

export function CategoryTv({ state, game }: { state: RoomState; game: ActiveGame }) {
  const view = categoryTallyView(game)
  return (
    <TvScoreTable
      state={state}
      size={sizeFor(game.participants.length)}
      headers={view.categories.map((category) => ({
        key: category,
        label: category.replace(/_/g, ' '),
        capitalize: true,
      }))}
      rows={view.rows.map((row) => ({
        player_id: row.player_id,
        cells: view.categories.map((category) => row.values[category] ?? 0),
        total: row.total,
      }))}
      leaderIds={view.leader?.player_ids}
    />
  )
}

/**
 * The players x columns x total table the ledger and category television views
 * share: one skeleton, so the two boards cannot drift apart in class names or
 * column handling. Cells may be null (a ledger round nobody scored) and print
 * as a middot; category tables always carry a number.
 */
function TvScoreTable({
  state,
  size,
  headers,
  rows,
  leaderIds,
}: {
  state: RoomState
  size: string
  headers: { key: string; label: string; capitalize?: boolean }[]
  rows: { player_id: string; cells: (number | null)[]; total: number }[]
  leaderIds: string[] | undefined
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-left text-xl uppercase tracking-wide text-muted">
            <th className="py-2 pr-4 font-medium">Player</th>
            {headers.map((header) => (
              <th key={header.key} className={cx('px-3 text-right font-medium', header.capitalize && 'capitalize')}>
                {header.label}
              </th>
            ))}
            <th className="pl-4 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.player_id} className="border-t border-rule">
              <td className="py-3 pr-4">
                <TvPlayer state={state} id={row.player_id} size={size} />
              </td>
              {row.cells.map((value, index) => (
                <td key={headers[index]?.key ?? index} className={cx('num px-3 text-right', size)}>
                  <Flash value={value}>{value === null ? '\u00b7' : formatScore(value)}</Flash>
                </td>
              ))}
              <td
                className={cx(
                  'num pl-4 text-right font-semibold',
                  leaderIds?.includes(row.player_id) && 'text-brass',
                  size,
                )}
              >
                <Flash value={row.total}>{formatScore(row.total)}</Flash>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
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
            <PlayerToken name={row.name} color={state.roster[row.player_id]?.color} />
            {row.name} {row.wins}&ndash;{row.losses}
            {row.draws > 0 ? `+${row.draws}` : ''}
          </li>
        ))}
      </ul>
    </div>
  )
}
