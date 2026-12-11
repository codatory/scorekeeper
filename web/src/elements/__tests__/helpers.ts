import { Phases, type ActiveGame } from '../../domain/types'

export { foldFixture, readFixture } from '../../domain/__tests__/helpers'

/** A minimal active game, overridable per case. Defaults to a round ledger. */
export function game(partial: Partial<ActiveGame> = {}): ActiveGame {
  return {
    game_id: 'g_test',
    template_id: 'generic_round_ledger',
    engine: 'round_ledger',
    title: 'Test',
    config: {},
    participants: ['p_ana', 'p_bram'],
    dealer_index: 0,
    current_round: 1,
    round_phase: Phases.Scoring,
    rounds: [],
    counters: {},
    categories: {},
    clocks: {},
    started_at: '',
    ...partial,
  }
}

/** The same, seated for a two-phase wagering round with nobody at the table yet. */
export function wageringGame(partial: Partial<ActiveGame> = {}): ActiveGame {
  return game({
    template_id: 'oh_hell',
    engine: 'bid_and_trick',
    title: 'Oh Hell!',
    participants: [],
    round_phase: Phases.Bidding,
    ...partial,
  })
}
