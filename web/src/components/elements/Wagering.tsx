// The wagering element's widgets: the two-phase round in both skins.
//
// The phone lists seats and opens a bid/trick sheet; the television prints the
// same round as a table. Both read one derived round view, so the checksums, the
// Hook and the running totals cannot disagree between the table and the wall.

import { useEffect, useMemo, useState } from 'react'
import { Phases, type ActiveGame, type RoomState, type RoundPhase } from '../../domain/types'
import { roundCount } from '../../elements/progression'
import {
  MAX_SHEET_BUTTONS,
  parseWageringConfig,
  remainingTricks,
  seatRoundPoints,
  sheetChoices,
  teamRoundResults,
  wageringRoundView,
  wageringStandings,
  type Checksum,
  type WageringConfig,
  type WageringRoundView,
  type WageringStanding,
} from '../../elements/wagering'
import { entityIds, teamOfPlayer, teamsOf } from '../../elements/teams'
import { leaderFor, type Leader } from '../../elements/win'
import { formatScore } from '../../lib/format'
import { cx } from '../../lib/cx'
import { entityColor, entityName, rosterColor, rosterName } from '../roster'
import { Flash, TvPlayer, sizeFor } from '../tv'
import { Button, DealerChip, Modal, PlayerToken } from '../ui'
import type { Action } from '../../state/actions'
import { goToRound, nextRound, previousRound, setBid, setPhase, setTricks } from '../../state/actions'

/**
 * The config and the derived views are memoised on their inputs: a render caused
 * by anything else (an unrelated tap, a status change) must not rebuild the
 * progression and the round view from scratch each time.
 */
export function useWageringView(game: ActiveGame) {
  const config = useMemo(() => parseWageringConfig(game.config), [game.config])
  const round = game.current_round
  const view = useMemo(() => wageringRoundView(game, round, config), [game, round, config])
  const standings = useMemo(() => wageringStandings(game, config), [game, config])
  // The same condition-aware selector the finish path uses, so the ring on the
  // board and the winners written to the ledger read one rule.
  const leader = useMemo(
    () => leaderFor(standings.map((row) => ({ player_id: row.player_id, value: row.total })), game.config),
    [standings, game.config],
  )
  return { config, view, standings, leader, totalRounds: roundCount(config) }
}

export function DealerBadge({
  state,
  dealerId,
  variant = 'phone',
}: {
  state: RoomState
  dealerId: string | null
  variant?: 'phone' | 'tv'
}) {
  const label = dealerId ? rosterName(state, dealerId) : '\u2014'
  if (variant === 'tv') {
    return (
      <span className="pill">
        <DealerChip />
        {label}
      </span>
    )
  }
  return (
    <span className="chip">
      <DealerChip title={`Dealer: ${dealerId ? label : 'nobody'}`} />
      {label}
    </span>
  )
}

export function PhaseTabs({
  game,
  onPick,
  readOnly,
  lockScoring,
}: {
  game: ActiveGame
  onPick: (phase: RoundPhase) => void
  readOnly: boolean
  /** Tricks stay out of reach until every bid is in, same gate as the main button. */
  lockScoring: boolean
}) {
  return (
    <div className="inline-flex rounded-xl border border-rule bg-surface p-1" role="group" aria-label="Round phase">
      {([Phases.Bidding, Phases.Scoring] as const).map((phase) => (
        <button
          key={phase}
          type="button"
          disabled={readOnly || (phase === Phases.Scoring && lockScoring)}
          aria-pressed={game.round_phase === phase}
          onClick={() => onPick(phase)}
          className={cx(
            'min-h-11 rounded-lg px-3 text-sm font-medium',
            game.round_phase === phase ? 'bg-accent text-accent-ink' : 'text-muted',
          )}
        >
          {phase === Phases.Bidding ? 'Bidding' : 'Tricks'}
        </button>
      ))}
    </div>
  )
}

/** The tail of the checksum chip: how the entered numbers relate to the deal. */
function checksumDetail(checksum: Checksum, bidding: boolean, cards: number | null, remaining: number | null): string {
  if (cards === null) return ''
  if (bidding) return ` \u00b7 ${checksum.sum} of ${cards}`
  if (remaining === null) return ` \u00b7 ${checksum.sum} taken`
  return ` \u00b7 ${checksum.sum} taken, ${remaining} left`
}

export function ChecksumBadge({
  view,
  bidding,
  remaining,
}: {
  view: WageringRoundView
  bidding: boolean
  remaining: number | null
}) {
  const checksum = bidding ? view.bids : view.tricks
  return (
    <span className={cx('chip num', checksum.matches ? 'text-green' : checksum.complete && 'text-crimson')}>
      {bidding ? 'Bids' : 'Tricks'} {checksum.entered}/{checksum.expected}
      {checksumDetail(checksum, bidding, view.cards, remaining)}
    </span>
  )
}

export function HookNotice({ state, view }: { state: RoomState; view: WageringRoundView }) {
  return (
    <>
      {view.hook.enabled && view.hook.forbidden_bid != null && !view.hook.violated ? (
        <p className="mt-2 text-sm text-brass">
          The Hook: {view.dealer_id ? rosterName(state, view.dealer_id) : 'the dealer'} may not bid{' '}
          <strong className="num">{view.hook.forbidden_bid}</strong> &mdash; it would tie the table exactly.
        </p>
      ) : null}
      {view.hook.violated ? (
        <p className="mt-2 text-sm text-crimson">
          The Hook is broken: every bid is in and they sum to the {view.cards} cards dealt.
        </p>
      ) : null}
    </>
  )
}

/** A flagged bid that was also made shows the warning colour, never both. */
function valueClass(flagged: boolean, made: boolean): string | undefined {
  if (flagged) return 'text-crimson'
  if (made) return 'text-green'
  return undefined
}

type Sheet = { player: string; field: 'bid' | 'tricks'; round: number; phase: RoundPhase }

/**
 * The seat list and its entry sheet. A Hook-illegal bid is allowed by house
 * rule, so the first tap warns and the second commits; nothing is stored, the
 * table either overrides or it does not.
 */
export function BidTrickRound({
  state,
  game,
  view,
  config,
  leader,
  dispatch,
  readOnly,
}: {
  state: RoomState
  game: ActiveGame
  view: WageringRoundView
  config: WageringConfig
  leader: Leader | null
  dispatch: (action: Action) => void
  readOnly?: boolean
}) {
  const round = game.current_round
  const bidding = game.round_phase === Phases.Bidding
  const remaining = remainingTricks(view)
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [armed, setArmed] = useState<number | null>(null)
  const [exact, setExact] = useState('')
  // A recorded deal larger than a deck still has to be enterable, but never as
  // one button per value: the count comes from a peer event.
  const needsExact = view.cards != null && view.cards > MAX_SHEET_BUTTONS
  const exactValue = /^\d+$/.test(exact.trim()) ? Number(exact.trim()) : null
  const exactValid = exactValue !== null && view.cards != null && exactValue <= view.cards

  // The sheet targets one cell of one round; a round or phase change underneath
  // it makes the capture stale, and the commit would write into a cell the
  // player was not looking at. Drop it -- and any armed Hook warning -- instead.
  useEffect(() => {
    setSheet(null)
    setArmed(null)
    setExact('')
  }, [round, game.round_phase])

  const sheetEntry = sheet ? view.entries.find((entry) => entry.player_id === sheet.player) : undefined
  const sheetValue = sheet ? (sheet.field === 'bid' ? sheetEntry?.bid : sheetEntry?.tricks) : null

  const isForbidden = (target: Sheet, value: number) =>
    target.field === 'bid' &&
    // The Hook binds the dealer alone, so a non-dealer bidding the same number
    // as the table's remainder is just a normal bid.
    target.player === view.dealer_id &&
    view.hook.forbidden_bid === value &&
    armed !== value

  /**
   * The paint predicate, separate from the commit gate: the armed button keeps
   * its crimson mark while the warning below still names the forbidden number.
   */
  const isFlagged = (target: Sheet, value: number) =>
    target.field === 'bid' && target.player === view.dealer_id && view.hook.forbidden_bid === value

  const commit = (player: string, field: 'bid' | 'tricks', value: number | null) => {
    dispatch(field === 'bid' ? setBid(state, game, player, value) : setTricks(state, game, player, value))
    setSheet(null)
    setArmed(null)
    setExact('')
  }

  const pick = (value: number) => {
    if (!sheet) return
    if (sheet.round !== round || sheet.phase !== game.round_phase) {
      // The board moved underneath the sheet (the effect clears it a tick
      // later): do not commit into a capture that no longer matches what the
      // player is looking at.
      setSheet(null)
      setArmed(null)
      setExact('')
      return
    }
    if (isForbidden(sheet, value)) {
      setArmed(value)
      return
    }
    commit(sheet.player, sheet.field, value)
  }

  return (
    <>
      <div className="card divide-y divide-rule">
        {view.entries.map((entry) => {
          const value = bidding ? entry.bid : entry.tricks
          const isDealer = entry.player_id === view.dealer_id
          const flagged = isDealer && view.hook.forbidden_bid != null && entry.bid === view.hook.forbidden_bid
          return (
            <button
              key={entry.player_id}
              type="button"
              disabled={readOnly}
              onClick={() => {
                setArmed(null)
                setSheet({
                  player: entry.player_id,
                  field: bidding ? 'bid' : 'tricks',
                  round,
                  phase: game.round_phase,
                })
              }}
              className="flex w-full items-center gap-3 p-3 text-left"
            >
              <PlayerToken
                name={rosterName(state, entry.player_id)}
                color={rosterColor(state, entry.player_id)}
                ring={leader?.player_ids.includes(entry.player_id)}
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate font-medium">{rosterName(state, entry.player_id)}</span>
                  {isDealer ? <DealerChip /> : null}
                </span>
                <span className="block text-xs text-muted">
                  {entry.points == null
                    ? 'awaiting'
                    : `${formatScore(entry.points)} pts \u00b7 ${entry.made ? 'made it' : 'missed'}`}
                </span>
              </span>
              <span className={cx('num text-3xl font-semibold', valueClass(flagged, entry.made))}>
                {value == null ? '\u2014' : value}
              </span>
            </button>
          )
        })}
      </div>

      {sheet && sheet.round === round && sheet.phase === game.round_phase ? (
        <Modal
          title={`${rosterName(state, sheet.player)} \u2014 ${sheet.field === 'bid' ? 'bid' : 'tricks'}`}
          onClose={() => {
            setSheet(null)
            setArmed(null)
            setExact('')
          }}
        >
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted">
              {view.cards != null ? `${view.cards} cards dealt` : 'No card count recorded for this round.'}
              {sheet.field === 'tricks' && remaining != null ? ` \u00b7 ${remaining} still unaccounted for` : ''}
            </p>
            {needsExact ? (
              <div className="flex items-center gap-2">
                <input
                  className="field num min-w-0 flex-1 text-center text-2xl font-semibold"
                  inputMode="numeric"
                  value={exact}
                  onChange={(event) => setExact(event.target.value)}
                  aria-label={`${sheet.field} for ${rosterName(state, sheet.player)}`}
                />
                <Button
                  variant="primary"
                  disabled={!exactValid}
                  onClick={() => exactValue !== null && commit(sheet.player, sheet.field, exactValue)}
                >
                  Set
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-7 gap-1.5">
                {/* A round past the configured progression has no card count of its
                    own; the largest hand the table agreed to is the next best ceiling.
                    sheetChoices bounds the grid whatever a peer recorded. */}
                {sheetChoices(view.cards, config.max_cards).map((n) => {
                  const selected = sheetValue === n
                  return (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => pick(n)}
                      className={cx(
                        'num tap rounded-lg border text-lg font-semibold',
                        selected ? 'border-transparent bg-accent text-accent-ink' : 'border-rule bg-surface',
                        isFlagged(sheet, n) && 'border-crimson text-crimson',
                      )}
                    >
                      {n}
                    </button>
                  )
                })}
              </div>
            )}
            {armed != null ? <p className="text-sm text-crimson">The Hook forbids {armed}. Tap it again to play it anyway.</p> : null}
            {sheetValue != null ? (
              <Button variant="danger" onClick={() => commit(sheet.player, sheet.field, null)}>
                Clear
              </Button>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </>
  )
}

export function RoundNav({
  game,
  view,
  totalRounds,
  dispatch,
  readOnly,
}: {
  game: ActiveGame
  view: WageringRoundView
  totalRounds: number
  dispatch: (action: Action) => void
  readOnly?: boolean
}) {
  const round = game.current_round
  const bidding = game.round_phase === Phases.Bidding
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={round <= 1 || !!readOnly} onClick={() => dispatch(previousRound(game))} aria-label="Previous round">
          &#8249;
        </Button>
        {bidding ? (
          <Button
            variant="primary"
            className="flex-1"
            disabled={!view.bids.complete || !!readOnly}
            onClick={() => dispatch(setPhase(game, Phases.Scoring))}
          >
            Enter tricks
          </Button>
        ) : (
          <Button
            variant="primary"
            className="flex-1"
            disabled={!view.tricks.complete || !!readOnly}
            onClick={() => dispatch(nextRound(game))}
          >
            Score &amp; next round
          </Button>
        )}
        <Button
          size="sm"
          disabled={round >= totalRounds || !!readOnly}
          onClick={() => dispatch(goToRound(game, Math.min(totalRounds, round + 1)))}
          aria-label="Next round"
        >
          &#8250;
        </Button>
      </div>
      {!(bidding ? view.bids : view.tricks).complete ? (
        <p className="text-xs text-muted">
          {bidding ? 'Every bid must be in before tricks can be entered.' : 'Tricks must be entered before the round scores.'}
        </p>
      ) : null}
    </>
  )
}

export function StandingsPanel({
  state,
  config = {},
  standings,
  leader,
}: {
  state: RoomState
  config?: Record<string, unknown>
  standings: WageringStanding[]
  leader: Leader | null
}) {
  return (
    <div className="card p-3">
      <h3 className="display mb-1 text-lg">Running totals</h3>
      <ul>
        {standings.map((row) => (
          <li key={row.player_id} className="ruled flex items-center gap-3 py-2 last:border-b-0">
            <PlayerToken
              name={entityName(state, config, row.player_id)}
              color={entityColor(state, config, row.player_id)}
              ring={leader?.player_ids.includes(row.player_id)}
            />
            <span className="min-w-0 flex-1 truncate">{entityName(state, config, row.player_id)}</span>
            <span className="text-xs text-muted">
              {row.made} made{row.missed > 0 ? ` \u00b7 ${row.missed} missed` : ''}
              {row.bags !== undefined && row.bags > 0 ? ` \u00b7 ${row.bags} ${row.bags === 1 ? 'bag' : 'bags'}` : ''}
            </span>
            <span className="num w-14 text-right text-2xl font-semibold">{formatScore(row.total)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * Round history, in both skins. Points come from the derived formula, never a
 * copy of it, so the history cannot disagree with the running totals.
 */
export function RoundHistory({
  state,
  game,
  config,
  variant = 'phone',
  onJump,
  readOnly,
}: {
  state: RoomState
  game: ActiveGame
  config: WageringConfig
  variant?: 'phone' | 'tv'
  onJump?: (round: number) => void
  readOnly?: boolean
}) {
  const tv = variant === 'tv'
  const rounds = tv ? game.rounds.slice(-6) : game.rounds
  if (rounds.length === 0) return null

  // A partnership game's columns are the teams, and a team's round points come
  // from the one fold that also carries the bag penalties -- not a recomputation
  // of the round in isolation, which would miss the penalty it triggered.
  const seats = entityIds(game)
  const teamResults = new Map(
    teamRoundResults(game, config).map((result) => [`${result.round}|${result.team_id}`, result.points]),
  )
  const teamSeats = new Set(teamsOf(game.config).map((team) => team.id))

  const table = (
    <div className={tv ? 'overflow-x-auto' : 'mt-2 overflow-x-auto'}>
      <table className={cx('w-full border-collapse', tv ? 'text-xl' : 'text-sm')}>
        <thead>
          <tr className={tv ? 'text-muted' : undefined}>
            <th className={tv ? 'py-1 pr-3 text-left font-medium' : 'ruled pr-2 text-left font-medium'}>Rd</th>
            {seats.map((id) => (
              <th key={id} className={tv ? 'px-3 text-right font-medium' : 'ruled px-2 text-right font-medium'}>
                {entityName(state, game.config, id)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rounds.map((entry) => (
            <tr key={entry.round} className={tv ? 'border-t border-rule' : undefined}>
              <td className={tv ? 'num py-1 pr-3' : 'ruled py-1 pr-2 whitespace-nowrap'}>
                {tv ? (
                  entry.round
                ) : (
                  <button
                    type="button"
                    className={cx('num underline decoration-dotted', entry.round === game.current_round && 'font-bold')}
                    disabled={readOnly}
                    onClick={() => onJump?.(entry.round)}
                  >
                    {entry.round}
                  </button>
                )}
                {!tv && entry.cards != null ? <span className="text-xs text-muted"> &middot; {entry.cards}</span> : null}
              </td>
              {seats.map((id) => {
                const teamPoints = teamResults.get(`${entry.round}|${id}`)
                // A team cell with no result is an incomplete round: the fold
                // already said so, and re-running it per cell would be quadratic
                // in the unscored rounds. Only a player seat needs the fallback.
                const points = teamPoints ?? (teamSeats.has(id) ? null : seatRoundPoints(game, entry, id, config))
                const blank = tv ? '\u00b7' : '\u2014'
                return (
                  <td key={id} className={tv ? 'num px-3 text-right' : 'ruled num px-2 text-right'}>
                    {points == null ? blank : formatScore(points)}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  if (tv) return table
  return (
    <details className="card p-3">
      <summary className="cursor-pointer text-sm font-medium">Round history</summary>
      {table}
    </details>
  )
}

/** The television's round table: Player | Bid | Tricks | Round | Total. */
export function BidTrickTable({
  state,
  game,
  view,
  standings,
}: {
  state: RoomState
  game: ActiveGame
  view: WageringRoundView
  standings: WageringStanding[]
}) {
  const totals = new Map(standings.map((row) => [row.player_id, row]))
  // In a partnership game the standings are keyed by team, so a player's Total
  // column reads their team's -- the bid and tricks beside it stay their own.
  const totalFor = (id: string) => totals.get(id) ?? totals.get(teamOfPlayer(game.config, id)?.id ?? '')
  const size = sizeFor(game.participants.length)
  return (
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
          const standing = totalFor(entry.player_id)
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
  )
}

/** The whole television round: header pills, the table, and recent history. */
export function WageringTv({ state, game }: { state: RoomState; game: ActiveGame }) {
  const { config, view, standings } = useWageringView(game)
  const cards = view.cards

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
        <DealerBadge state={state} dealerId={view.dealer_id} variant="tv" />
        <span className="pill">
          {game.round_phase === Phases.Bidding
            ? `Bidding \u00b7 ${view.bids.sum}/${cards ?? '?'}`
            : `Tricks \u00b7 ${view.tricks.sum}/${cards ?? '?'}`}
        </span>
        {view.hook.forbidden_bid !== null ? (
          <span className="pill text-crimson">The Hook: no bid of {view.hook.forbidden_bid}</span>
        ) : null}
      </div>

      <BidTrickTable state={state} game={game} view={view} standings={standings} />
      <RoundHistory state={state} game={game} config={config} variant="tv" />
    </div>
  )
}
