import { useEffect, useRef, useState } from 'react'
import { useRoom } from '../state/useRoom'
import { Engines } from '../domain/types'
import { nightRecap } from '../domain/derive'
import { settleNets } from '../elements/bank'
import { formatDate, formatClock } from '../lib/format'
import { copyText } from '../lib/clipboard'
import { navigate, roomPath } from '../lib/router'
import { Button, Card, PlayerToken } from '../components/ui'
import { cx } from '../lib/cx'

/**
 * The end-of-night card, drawn to be screenshotted: one column, one card, no
 * scrolling required, and a text version for whoever wants the numbers.
 */
export function RecapPage({ code }: { code: string }) {
  const room = useRoom(code, { mode: 'player' })
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const fade = useRef<ReturnType<typeof setTimeout> | null>(null)
  const recap = nightRecap(room.state)
  const ranked = [...recap.standings].sort((a, b) => b.wins - a.wins || b.games_played - a.games_played)
  const played = ranked.filter((row) => row.games_played > 0)
  const date = recap.finished_at || new Date().toISOString()

  // The night's chip position: every bank game archived each player's net, and
  // adding them up is the whole night's position. A game finished mid-hand leaves
  // an unawarded pot, so the nets need not sum to zero; the list below zeroes the
  // balanced part and the residual stays in the middle until the hand is awarded.
  const bankNets = new Map<string, number>()
  for (const game of room.state.completed_games) {
    if (game.engine !== Engines.Bank) continue
    for (const [id, net] of Object.entries(game.final_scores)) bankNets.set(id, (bankNets.get(id) ?? 0) + net)
  }
  const settle = settleNets([...bankNets].map(([player_id, net]) => ({ player_id, net })))
  const nameOf = (id: string) => room.state.roster[id]?.name || id

  // Leaving the recap mid-flash must not leave a timer behind to fire into a
  // tree that is gone, and a second copy restarts rather than shortens the first.
  useEffect(
    () => () => {
      if (fade.current) clearTimeout(fade.current)
    },
    [],
  )

  const summary = [
    `${recap.name || 'Game night'} (${recap.room_code}) \u2014 ${formatDate(date)}`,
    ...played.map((row) => `${row.name}: ${row.wins}W\u2013${row.losses}L${row.draws ? `, ${row.draws}D` : ''} in ${row.games_played} games`),
    ...recap.games.map((game) => `${game.title}: ${game.winners.join(', ') || 'draw'}`),
    ...settle.map((transfer) => `${nameOf(transfer.from)} pays ${nameOf(transfer.to)} ${transfer.amount}`),
  ].join('\n')

  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div className="flex items-center justify-between gap-2">
        <Button size="sm" variant="quiet" onClick={() => navigate(roomPath(code))}>
          &#8249; Back to the table
        </Button>
        <Button
          size="sm"
          onClick={async () => {
            if (fade.current) clearTimeout(fade.current)
            if (await copyText(summary)) {
              setCopied(true)
              fade.current = setTimeout(() => setCopied(false), 2000)
            } else {
              // A refused programmatic copy must not look like success.
              setCopyFailed(true)
              fade.current = setTimeout(() => setCopyFailed(false), 3000)
            }
          }}
        >
          {copied ? 'Copied' : copyFailed ? 'Copy failed' : 'Copy summary'}
        </Button>
      </div>

      <article className="card overflow-hidden">
        <header className="border-b border-rule px-5 py-4 text-center">
          <div className="text-xs uppercase tracking-[0.3em] text-muted">Game night</div>
          <h1 className="display mt-1 text-3xl">{recap.name || 'The usual table'}</h1>
          <p className="mt-1 text-sm text-muted">
            {formatDate(date)}
            {recap.finished_at ? ` \u00b7 last game ${formatClock(recap.finished_at)}` : ''}
          </p>
          <p className="num mt-2 tracking-[0.3em] text-brass">{recap.room_code}</p>
        </header>

        <section className="px-5 py-4">
          <h2 className="display mb-2 text-lg">Evening standings</h2>
          {played.length === 0 ? (
            <p className="text-sm text-muted">No games finished yet. The night is young.</p>
          ) : (
            <ol>
              {ranked.map((row, index) => (
                <li key={row.player_id} className="ruled flex items-center gap-3 py-2 last:border-b-0">
                  <span className={cx('num w-6 text-lg text-muted', index === 0 && 'text-brass')}>
                    {index + 1}
                  </span>
                  <PlayerToken name={row.name} color={room.state.roster[row.player_id]?.color} ring={index === 0 && row.wins > 0} />
                  <span className="min-w-0 flex-1 truncate">
                    {row.name}
                    {index === 0 && row.wins > 0 ? (
                      <span className="ml-2 text-xs uppercase tracking-wide text-brass">night&rsquo;s champion</span>
                    ) : null}
                  </span>
                  <span className="num text-right">
                    <span className="text-xl font-semibold">
                      {row.wins}&ndash;{row.losses}
                      {row.draws > 0 ? `+${row.draws}` : ''}
                    </span>
                    <span className="block text-xs text-muted">
                      {row.games_played} played &middot; {Math.round(row.win_rate * 100)}%
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>

        {settle.length > 0 ? (
          <section className="border-t border-rule px-5 py-4">
            <h2 className="display mb-1 text-lg">Settle up</h2>
            <p className="mb-2 text-xs text-muted">Who pays whom to zero the night out.</p>
            <ol className="flex flex-col gap-1">
              {settle.map((transfer, index) => (
                <li key={`${transfer.from}-${transfer.to}-${index}`} className="ruled flex items-baseline gap-2 py-1.5 text-sm">
                  <span className="min-w-0 flex-1 truncate">
                    {nameOf(transfer.from)}
                    <span className="text-muted"> pays </span>
                    {nameOf(transfer.to)}
                  </span>
                  <span className="num text-lg font-semibold">{transfer.amount}</span>
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        {recap.teams.length > 0 ? (
          <section className="border-t border-rule px-5 py-4">
            <h2 className="display mb-2 text-lg">Partnerships</h2>
            <p className="mb-2 text-xs text-muted">
              By who sat together, so a night that rotated partners still reads honestly.
            </p>
            <ol className="flex flex-col gap-1">
              {[...recap.teams]
                .sort((a, b) => b.wins - a.wins || b.games_played - a.games_played)
                .map((row) => (
                  <li key={row.key} className="ruled flex items-baseline gap-3 py-1.5 text-sm last:border-b-0">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-medium">{row.name}</span>
                      <span className="block text-xs text-muted">
                        {row.members.map((id) => room.state.roster[id]?.name || id).join(' & ')}
                      </span>
                    </span>
                    <span className="num text-right">
                      {row.wins}&ndash;{row.losses}
                      {row.draws > 0 ? `+${row.draws}` : ''}
                      <span className="block text-xs text-muted">{row.games_played} played</span>
                    </span>
                  </li>
                ))}
            </ol>
          </section>
        ) : null}

        {recap.games.length > 0 ? (
          <section className="border-t border-rule px-5 py-4">
            <h2 className="display mb-2 text-lg">The games</h2>
            <ol className="flex flex-col gap-2">
              {recap.games.map((game, index) => (
                <li key={game.game_id} className="flex items-baseline gap-3 text-sm">
                  <span className="num w-5 text-muted">{index + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="display text-base">{game.title}</span>
                    <span className="block text-muted">
                      {game.winners.length > 0 ? game.winners.join(' & ') : 'drawn'}
                      {game.top_score != null ? ` \u00b7 top score ${game.top_score}` : ''}
                    </span>
                  </span>
                  <span className="num text-xs text-muted">{formatClock(game.finished_at)}</span>
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        <footer className="border-t border-rule px-5 py-3 text-center text-xs text-muted">
          <span aria-hidden="true">&#9824; &#9829; &#9830; &#9827;</span> Scorekeeper
        </footer>
      </article>

      <Card className="p-3 text-center text-xs text-muted">
        Screenshot this card for the group chat. It fits a phone screen in one shot.
      </Card>
    </main>
  )
}
