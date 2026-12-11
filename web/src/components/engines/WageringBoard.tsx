import { Phases } from '../../domain/types'
import { remainingTricks } from '../../elements/wagering'
import { goToRound, setPhase } from '../../state/actions'
import {
  BidTrickRound,
  ChecksumBadge,
  DealerBadge,
  HookNotice,
  PhaseTabs,
  RoundHistory,
  RoundNav,
  StandingsPanel,
  useWageringView,
} from '../elements/Wagering'
import type { BoardProps } from './types'

/**
 * The two-phase wagering round: bids first, tricks after, with the checksums
 * that catch a mis-count before a round is scored and the Hook enforced at the
 * moment it matters -- the dealer's bid.
 *
 * A thin shell. Every widget below is shared with the television, so the table
 * and the wall read the same round view.
 */
export function WageringBoard({ state, game, dispatch, readOnly }: BoardProps) {
  const { config, view, standings, leader, totalRounds } = useWageringView(game)
  const round = game.current_round
  const bidding = game.round_phase === Phases.Bidding
  const remaining = remainingTricks(view)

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
            <DealerBadge state={state} dealerId={view.dealer_id} />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <PhaseTabs
            game={game}
            readOnly={!!readOnly}
            lockScoring={!view.bids.complete}
            onPick={(phase) => dispatch(setPhase(game, phase))}
          />
          <ChecksumBadge view={view} bidding={bidding} remaining={remaining} />
        </div>

        <HookNotice state={state} view={view} />
      </div>

      <BidTrickRound
        state={state}
        game={game}
        view={view}
        config={config}
        leader={leader}
        dispatch={dispatch}
        readOnly={readOnly}
      />

      <RoundNav game={game} view={view} totalRounds={totalRounds} dispatch={dispatch} readOnly={readOnly} />

      <StandingsPanel state={state} config={game.config} standings={standings} leader={leader} />
      <RoundHistory
        state={state}
        game={game}
        config={config}
        onJump={(n) => dispatch(goToRound(game, n))}
        readOnly={!!readOnly}
      />
    </div>
  )
}
