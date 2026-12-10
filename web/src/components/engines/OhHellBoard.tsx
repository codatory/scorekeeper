import { useEffect, useMemo, useState } from 'react'
import { Phases, RoundPhase } from '../../domain/types'
import {
  ohHellRoundView,
  ohHellStandings,
  parseOhHellConfig,
  pickLeader,
  roundCount,
  roundPoints,
  type Checksum,
  type OhHellConfig,
} from '../../domain/ohhell'
import { goToRound, nextRound, previousRound, setBid, setPhase, setTricks } from '../../state/actions'
import { formatScore } from '../../lib/format'
import { Button, DealerChip, Modal, PlayerToken } from '../ui'
import { cx } from '../../lib/cx'
import { rosterColor, rosterName, type BoardProps } from './types'
import { upTo } from './types'

type Sheet = { player: string; field: 'bid' | 'tricks'; round: number; phase: RoundPhase }

/**
 * *Oh Hell!* gets the two-phase treatment the spec asks for: bids first, tricks
 * after, with the checksums that catch a mis-count before a round is scored, and
 * the Hook enforced at the moment it matters -- the dealer's bid.
 */
export function OhHellBoard({ state, game, dispatch, readOnly }: BoardProps) {
  // The config and the derived views are memoised on their inputs: a render
  // caused by anything else (an unrelated tap, a status change) must not
  // rebuild the progression and the round view from scratch each time.
  const config = useMemo(() => parseOhHellConfig(game.config), [game.config])
  const round = game.current_round
  const view = useMemo(() => ohHellRoundView(game, round, config), [game, round, config])
  const standings = ohHellStandings(game, config)
  const leader = pickLeader(standings.map((row) => ({ player_id: row.player_id, value: row.total })))
  const bidding = game.round_phase === Phases.Bidding
  const checksum = bidding ? view.bids : view.tricks
  const totalRounds = roundCount(config)
  const remaining = view.cards != null ? view.cards - view.tricks.sum : null
  const [sheet, setSheet] = useState<Sheet | null>(null)
  // A Hook-illegal bid is allowed by house rule, so the first tap warns and the
  // second commits. Nothing is stored: the table either overrides or it does not.
  const [armed, setArmed] = useState<number | null>(null)
  // The sheet targets one cell of one round; a round or phase change underneath
  // it makes the capture stale, and the commit would write into a cell the
  // player was not looking at. Drop it -- and any armed Hook warning -- instead.
  useEffect(() => {
    setSheet(null)
    setArmed(null)
  }, [round, game.round_phase])

  const name = (id: string) => rosterName(state, id)
  const color = (id: string) => rosterColor(state, id)

  const sheetEntry = sheet ? view.entries.find((entry) => entry.player_id === sheet.player) : undefined
  const sheetValue = sheet ? (sheet.field === 'bid' ? sheetEntry?.bid : sheetEntry?.tricks) : null

  const isForbidden = (target: Sheet, value: number) =>
    target.field === 'bid' &&
    // The Hook binds the dealer alone, so a non-dealer bidding the same number
    // as the table's remainder is just a normal bid.
    target.player === view.dealer_id &&
    view.hook.forbidden_bid === value &&
    armed !== value

  const commit = (player: string, field: 'bid' | 'tricks', value: number | null) => {
    dispatch(field === 'bid' ? setBid(state, game, player, value) : setTricks(state, game, player, value))
    setSheet(null)
    setArmed(null)
  }

  const pick = (value: number) => {
    if (!sheet) return
    if (sheet.round !== round || sheet.phase !== game.round_phase) {
      // The board moved underneath the sheet (the effect clears it a tick
      // later): do not commit into a capture that no longer matches what the
      // player is looking at.
      setSheet(null)
      setArmed(null)
      return
    }
    if (isForbidden(sheet, value)) {
      setArmed(value)
      return
    }
    commit(sheet.player, sheet.field, value)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <span className="display text-2xl">
              <span className="mr-1 text-crimson" aria-hidden="true">
                &#9824;
              </span>
              Round {round}
            </span>
            <span className="text-sm text-muted">of {totalRounds}</span>
          </div>
          <div className="flex items-center gap-2">
            {view.cards != null ? <span className="chip num">{view.cards} cards</span> : null}
            <span className="chip">
              <DealerChip title={`Dealer: ${view.dealer_id ? name(view.dealer_id) : 'nobody'}`} />
              {view.dealer_id ? name(view.dealer_id) : '\u2014'}
            </span>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <PhaseTabs
            game={game}
            readOnly={!!readOnly}
            lockScoring={!view.bids.complete}
            onPick={(phase) => dispatch(setPhase(game, phase))}
          />
          <span className={cx('chip num', checksum.matches ? 'text-green' : checksum.complete && 'text-crimson')}>
            {bidding ? 'Bids' : 'Tricks'} {checksum.entered}/{checksum.expected}
            {checksumDetail(checksum, bidding, view.cards, remaining)}
          </span>
        </div>

        {view.hook.enabled && view.hook.forbidden_bid != null && !view.hook.violated ? (
          <p className="mt-2 text-sm text-brass">
            The Hook: {view.dealer_id ? name(view.dealer_id) : 'the dealer'} may not bid{' '}
            <strong className="num">{view.hook.forbidden_bid}</strong> &mdash; it would tie the table exactly.
          </p>
        ) : null}
        {view.hook.violated ? (
          <p className="mt-2 text-sm text-crimson">
            The Hook is broken: every bid is in and they sum to the {view.cards} cards dealt.
          </p>
        ) : null}
      </div>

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
                name={name(entry.player_id)}
                color={color(entry.player_id)}
                ring={leader?.player_ids.includes(entry.player_id)}
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate font-medium">{name(entry.player_id)}</span>
                  {isDealer ? <DealerChip /> : null}
                </span>
                <span className="block text-xs text-muted">
                  {entry.points == null
                    ? 'awaiting'
                    : `${formatScore(entry.points)} pts \u00b7 ${entry.made ? 'made it' : 'missed'}`}
                </span>
              </span>
              <span
                className={cx('num text-3xl font-semibold', valueClass(flagged, entry.made))}
              >
                {value == null ? '\u2014' : value}
              </span>
            </button>
          )
        })}
      </div>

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
      {!checksum.complete ? (
        <p className="text-xs text-muted">
          {bidding ? 'Every bid must be in before tricks can be entered.' : 'Tricks must be entered before the round scores.'}
        </p>
      ) : null}

      <Standings state={state} standings={standings} leader={leader} />
      <History state={state} game={game} config={config} onJump={(n) => dispatch(goToRound(game, n))} readOnly={!!readOnly} />

      {sheet && sheet.round === round && sheet.phase === game.round_phase ? (
        <Modal
          title={`${name(sheet.player)} \u2014 ${sheet.field === 'bid' ? 'bid' : 'tricks'}`}
          onClose={() => {
            setSheet(null)
            setArmed(null)
          }}
        >
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted">
              {view.cards != null ? `${view.cards} cards dealt` : 'No card count recorded for this round.'}
              {sheet.field === 'tricks' && remaining != null ? ` \u00b7 ${remaining} still unaccounted for` : ''}
            </p>
            <div className="grid grid-cols-7 gap-1.5">
              {/* A round past the configured progression has no card count of its
                  own; the largest hand the table agreed to is the next best ceiling,
                  and parseOhHellConfig already caps it at what a deck can deal. */}
              {upTo(view.cards ?? config.max_cards).map((n) => {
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
                      isForbidden(sheet, n) && 'border-crimson text-crimson',
                    )}
                  >
                    {n}
                  </button>
                )
              })}
            </div>
            {armed != null ? <p className="text-sm text-crimson">The Hook forbids {armed}. Tap it again to play it anyway.</p> : null}
            {sheetValue != null ? (
              <Button variant="danger" onClick={() => commit(sheet.player, sheet.field, null)}>
                Clear
              </Button>
            ) : null}
          </div>
        </Modal>
      ) : null}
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

/** A flagged bid that was also made shows the warning colour, never both. */
function valueClass(flagged: boolean, made: boolean): string | undefined {
  if (flagged) return 'text-crimson'
  if (made) return 'text-green'
  return undefined
}

function PhaseTabs({
  game,
  onPick,
  readOnly,
  lockScoring,
}: {
  game: BoardProps['game']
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

function Standings({
  state,
  standings,
  leader,
}: {
  state: BoardProps['state']
  standings: ReturnType<typeof ohHellStandings>
  leader: ReturnType<typeof pickLeader>
}) {
  return (
    <div className="card p-3">
      <h3 className="display mb-1 text-lg">Running totals</h3>
      <ul>
        {standings.map((row) => (
          <li key={row.player_id} className="ruled flex items-center gap-3 py-2 last:border-b-0">
            <PlayerToken
              name={state.roster[row.player_id]?.name || row.player_id}
              color={state.roster[row.player_id]?.color}
              ring={leader?.player_ids.includes(row.player_id)}
            />
            <span className="min-w-0 flex-1 truncate">{state.roster[row.player_id]?.name || row.player_id}</span>
            <span className="text-xs text-muted">
              {row.made} made{row.missed > 0 ? ` \u00b7 ${row.missed} missed` : ''}
            </span>
            <span className="num w-14 text-right text-2xl font-semibold">{formatScore(row.total)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function History({
  state,
  game,
  config,
  onJump,
  readOnly,
}: {
  state: BoardProps['state']
  game: BoardProps['game']
  config: OhHellConfig
  onJump: (round: number) => void
  readOnly: boolean
}) {
  if (game.rounds.length === 0) return null
  return (
    <details className="card p-3">
      <summary className="cursor-pointer text-sm font-medium">Round history</summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              <th className="ruled pr-2 text-left font-medium">Rd</th>
              {game.participants.map((id) => (
                <th key={id} className="ruled px-2 text-right font-medium">
                  {state.roster[id]?.name || id}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {game.rounds.map((entry) => (
              <tr key={entry.round}>
                <td className="ruled py-1 pr-2 whitespace-nowrap">
                  <button
                    type="button"
                    className={cx('num underline decoration-dotted', entry.round === game.current_round && 'font-bold')}
                    disabled={readOnly}
                    onClick={() => onJump(entry.round)}
                  >
                    {entry.round}
                  </button>
                  {entry.cards != null ? <span className="text-xs text-muted"> &middot; {entry.cards}</span> : null}
                </td>
                {game.participants.map((id) => {
                  // Points come from the derived formula, never a copy of it, so
                  // the history cannot disagree with the running totals above.
                  const points = roundPoints(entry.bids[id] ?? null, entry.tricks[id] ?? null, config)
                  return (
                    <td key={id} className="ruled num px-2 text-right">
                      {points == null ? '\u2014' : formatScore(points)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
